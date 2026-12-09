// SystemAudioLoopback.cs: the Windows system-audio capture behind screen share.
//
// Chromium's own loopback (`audio: 'loopback'` from setDisplayMediaRequestHandler)
// asks WASAPI for 2-channel float on the default render endpoint without
// AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM. An endpoint mixing in surround (a 7.1
// headset: 8 channels, mask 0x63F) refuses that with 0x88890008
// AUDCLNT_E_UNSUPPORTED_FORMAT, and getDisplayMedia rejects with NotReadableError.
// The same request with AUTOCONVERTPCM | SRC_DEFAULT_QUALITY succeeds: the audio
// engine downmixes to stereo and resamples to 48 kHz itself.
//
// This helper does exactly that and nothing else:
//   stdout  raw PCM, interleaved stereo, 32-bit IEEE float, 48000 Hz, no header.
//   stderr  one status line per event: "ready mixChannels=N mixRate=R",
//           "reopened mixChannels=N mixRate=R", "error <what> hr=0x........".
//   stdin   held open by the parent; end-of-file (the parent closed it or died)
//           stops the capture.
// It follows the Windows default output: a changed default or an invalidated
// device reopens the capture on whatever is the default now.
//
// Exit codes: 0 stopped by the parent, 3 could not start, 4 lost the device for good.
//
// Built by scripts/buildWinLoopback.js with the .NET Framework compiler that ships
// with Windows, so the desktop app needs no native Node module for this.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class SystemAudioLoopback
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        [PreserveSig] int OpenPropertyStore(int access, out IntPtr props);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, int streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint frames);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr closest);
        [PreserveSig] int GetMixFormat(out IntPtr ppFormat);
        [PreserveSig] int GetDevicePeriod(out long defPeriod, out long minPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr h);
        [PreserveSig] int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint frames);
        [PreserveSig] int GetNextPacketSize(out uint frames);
    }

    [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr p);

    const int eRender = 0, eConsole = 0;
    const int CLSCTX_ALL = 0x17;
    const int AUDCLNT_SHAREMODE_SHARED = 0;
    const int AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    const int AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = unchecked((int)0x80000000);
    const int AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
    const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
    const long BUFFER_100NS = 2000000L; // 200 ms of engine-side buffer
    const int POLL_MS = 10;
    const int DEFAULT_CHECK_EVERY = 50; // polls, so about twice a second
    const int SAMPLE_RATE = 48000;
    const int CHANNELS = 2;
    const int BYTES_PER_FRAME = CHANNELS * 4;
    const int MAX_REOPEN_ATTEMPTS = 50; // 200 ms apart: about ten seconds without a device

    static volatile bool stopping;

    static void Status(string line)
    {
        try { Console.Error.WriteLine(line); Console.Error.Flush(); }
        catch (IOException) { stopping = true; }
    }

    static string Hex(int hr)
    {
        return "0x" + ((uint)hr).ToString("X8");
    }

    static void Check(int hr, string what)
    {
        if (hr < 0) throw new COMException(what, hr);
    }

    // WAVEFORMATEXTENSIBLE, 40 bytes: 2ch / 48000 / 32-bit IEEE float / mask 0x3 (front left, front right)
    static IntPtr BuildStereoFloat()
    {
        IntPtr p = Marshal.AllocHGlobal(40);
        Marshal.WriteInt16(p, 0, unchecked((short)0xFFFE));
        Marshal.WriteInt16(p, 2, CHANNELS);
        Marshal.WriteInt32(p, 4, SAMPLE_RATE);
        Marshal.WriteInt32(p, 8, SAMPLE_RATE * BYTES_PER_FRAME);
        Marshal.WriteInt16(p, 12, BYTES_PER_FRAME);
        Marshal.WriteInt16(p, 14, 32);
        Marshal.WriteInt16(p, 16, 22);
        Marshal.WriteInt16(p, 18, 32);
        Marshal.WriteInt32(p, 20, 0x3);
        // KSDATAFORMAT_SUBTYPE_IEEE_FLOAT {00000003-0000-0010-8000-00AA00389B71}
        Marshal.Copy(new Guid("00000003-0000-0010-8000-00aa00389b71").ToByteArray(), 0, IntPtr.Add(p, 24), 16);
        return p;
    }

    static string DefaultRenderId(IMMDeviceEnumerator en)
    {
        IMMDevice dev;
        if (en.GetDefaultAudioEndpoint(eRender, eConsole, out dev) < 0 || dev == null) return null;
        try
        {
            string id;
            return dev.GetId(out id) < 0 ? null : id;
        }
        finally { Marshal.ReleaseComObject(dev); }
    }

    /// One open loopback stream on one endpoint.
    sealed class Capture : IDisposable
    {
        IMMDevice device;
        IAudioClient client;
        IAudioCaptureClient captureClient;
        public string DeviceId;
        public int MixChannels;
        public int MixRate;
        bool started;

        public static Capture Open(IMMDeviceEnumerator en)
        {
            Capture c = new Capture();
            try
            {
                Check(en.GetDefaultAudioEndpoint(eRender, eConsole, out c.device), "GetDefaultAudioEndpoint");
                Check(c.device.GetId(out c.DeviceId), "GetId");

                Guid iidClient = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
                object o;
                Check(c.device.Activate(ref iidClient, CLSCTX_ALL, IntPtr.Zero, out o), "Activate");
                c.client = (IAudioClient)o;

                IntPtr mix;
                if (c.client.GetMixFormat(out mix) >= 0)
                {
                    c.MixChannels = (ushort)Marshal.ReadInt16(mix, 2);
                    c.MixRate = Marshal.ReadInt32(mix, 4);
                    CoTaskMemFree(mix);
                }

                IntPtr format = BuildStereoFloat();
                try
                {
                    int flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
                    Check(c.client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_100NS, 0, format, IntPtr.Zero), "Initialize");
                }
                finally { Marshal.FreeHGlobal(format); }

                Guid iidCapture = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
                object cap;
                Check(c.client.GetService(ref iidCapture, out cap), "GetService");
                c.captureClient = (IAudioCaptureClient)cap;

                Check(c.client.Start(), "Start");
                c.started = true;
                return c;
            }
            catch
            {
                c.Dispose();
                throw;
            }
        }

        /// Copies every pending packet to `output` until the parent stops us or the
        /// default output moves elsewhere (returns), or the device fails (throws).
        public void Pump(Stream output, IMMDeviceEnumerator en)
        {
            byte[] buffer = new byte[SAMPLE_RATE / 10 * BYTES_PER_FRAME];
            int polls = 0;
            while (!stopping)
            {
                Thread.Sleep(POLL_MS);
                if (++polls >= DEFAULT_CHECK_EVERY)
                {
                    polls = 0;
                    string current = DefaultRenderId(en);
                    if (current != null && current != DeviceId) return;
                }

                uint pending;
                Check(captureClient.GetNextPacketSize(out pending), "GetNextPacketSize");
                while (pending > 0)
                {
                    IntPtr data;
                    uint frames, flags;
                    ulong devicePosition, qpcPosition;
                    Check(captureClient.GetBuffer(out data, out frames, out flags, out devicePosition, out qpcPosition), "GetBuffer");
                    int bytes = checked((int)frames * BYTES_PER_FRAME);
                    if (bytes > buffer.Length) buffer = new byte[bytes];
                    if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0) Array.Clear(buffer, 0, bytes);
                    else Marshal.Copy(data, buffer, 0, bytes);
                    Check(captureClient.ReleaseBuffer(frames), "ReleaseBuffer");
                    output.Write(buffer, 0, bytes);
                    Check(captureClient.GetNextPacketSize(out pending), "GetNextPacketSize");
                }
                output.Flush();
            }
        }

        public void Dispose()
        {
            if (started && client != null) client.Stop();
            started = false;
            if (captureClient != null) { Marshal.ReleaseComObject(captureClient); captureClient = null; }
            if (client != null) { Marshal.ReleaseComObject(client); client = null; }
            if (device != null) { Marshal.ReleaseComObject(device); device = null; }
        }
    }

    public static int Main()
    {
        Thread.CurrentThread.Priority = ThreadPriority.AboveNormal;

        // The parent keeps stdin open for as long as it wants audio. EOF means it
        // closed the pipe or died, and either way nobody is reading stdout any more.
        Thread watchStdin = new Thread(() =>
        {
            try
            {
                Stream input = Console.OpenStandardInput();
                byte[] sink = new byte[64];
                while (input.Read(sink, 0, sink.Length) > 0) { }
            }
            catch (IOException) { }
            stopping = true;
        });
        watchStdin.IsBackground = true;
        watchStdin.Start();

        Stream output = Console.OpenStandardOutput();
        IMMDeviceEnumerator en = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
        bool announced = false;
        int failures = 0;
        try
        {
            while (!stopping)
            {
                Capture capture = null;
                try
                {
                    capture = Capture.Open(en);
                    failures = 0;
                    Status((announced ? "reopened" : "ready") + " mixChannels=" + capture.MixChannels + " mixRate=" + capture.MixRate);
                    announced = true;
                    capture.Pump(output, en);
                }
                catch (IOException)
                {
                    // stdout is gone: the parent stopped reading.
                    return 0;
                }
                catch (COMException e)
                {
                    Status("error " + e.Message + " hr=" + Hex(e.ErrorCode));
                    // Failing before the first packet is the caller's cue to fall back;
                    // later failures are a device coming and going, worth riding out.
                    if (!announced) return 3;
                    if (++failures > MAX_REOPEN_ATTEMPTS) return 4;
                    Thread.Sleep(200);
                }
                finally
                {
                    if (capture != null) capture.Dispose();
                }
            }
            return 0;
        }
        finally
        {
            Marshal.ReleaseComObject(en);
        }
    }
}
