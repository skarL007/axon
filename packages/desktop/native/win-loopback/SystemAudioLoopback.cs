// SystemAudioLoopback.cs: the Windows system-audio capture behind screen share.
//
// Chromium's own loopback (`audio: 'loopback'` from setDisplayMediaRequestHandler)
// opens the default render endpoint for 2 channels without AUTOCONVERTPCM
// (failing on surround headsets with 0x88890008) AND captures the global system
// mix, leaking call voices back into screen/window shares.
//
// On Windows 10 build 20348+ / Windows 11, this helper supports Windows Process
// Loopback (`VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` via ActivateAudioInterfaceAsync):
//   --include-hwnd <hwnd> : resolves target window PID via GetWindowThreadProcessId
//                           and captures ONLY that process tree (zero voice leak).
//   --include-pid <pid>   : captures ONLY <pid>'s process tree.
//   --exclude-pid <pid>   : captures all system audio EXCEPT <pid>'s process tree
//                           (e.g. Axon itself during full-screen sharing).
// On older Windows builds where Process Loopback is unavailable, it gracefully
// falls back to AUTOCONVERTPCM endpoint loopback.
//
// stdout: raw PCM, interleaved stereo, 32-bit IEEE float, 48000 Hz, no header.
// stderr: "ready mode=<exclude-pid|include-pid|global> targetPid=<N> mixChannels=<N> mixRate=<R>"
//         plus "reopened ..." and "error <what> hr=0x........" events.
//
// Built by scripts/buildWinLoopback.js with .NET Framework 4.x csc.exe (strict C# 5).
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

    [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAgileObject { }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IActivateAudioInterfaceAsyncOperation
    {
        [PreserveSig] int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IActivateAudioInterfaceCompletionHandler
    {
        void ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComVisible(true)]
    public sealed class ActivationHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject, IDisposable
    {
        readonly ManualResetEventSlim done = new ManualResetEventSlim(false);
        public int ActivateResult = unchecked((int)0x80004005);
        public object ActivatedInterface;

        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
        {
            try
            {
                int hr;
                object iface;
                int getHr = op.GetActivateResult(out hr, out iface);
                ActivateResult = getHr < 0 ? getHr : hr;
                ActivatedInterface = iface;
            }
            catch (COMException e)
            {
                ActivateResult = e.ErrorCode;
            }
            finally
            {
                done.Set();
            }
        }

        public bool Wait(int timeoutMs)
        {
            return done.Wait(timeoutMs);
        }

        public void Dispose()
        {
            done.Dispose();
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct AudioClientActivationParams
    {
        public uint ActivationType;
        public uint TargetProcessId;
        public uint ProcessLoopbackMode;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PropVariantBlob
    {
        public ushort vt;
        public ushort wReserved1;
        public ushort wReserved2;
        public ushort wReserved3;
        public uint cbSize;
        public IntPtr pBlobData;
    }

    [DllImport("ole32.dll")]
    static extern void CoTaskMemFree(IntPtr p);

    [DllImport("mmdevapi.dll", ExactSpelling = true, PreserveSig = true)]
    static extern int ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        [In] ref Guid riid,
        [In] ref PropVariantBlob activationParams,
        [MarshalAs(UnmanagedType.Interface)] IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation activationOperation);

    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    const string VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK = "VAD\\Process_Loopback";
    const int eRender = 0, eConsole = 0;
    const int CLSCTX_ALL = 0x17;
    const int AUDCLNT_SHAREMODE_SHARED = 0;
    const int AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
    const int AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = unchecked((int)0x80000000);
    const int AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
    const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
    const uint AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1;
    const uint PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE = 0;
    const uint PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE = 1;
    const ushort VT_BLOB = 65;
    const long BUFFER_100NS = 2000000L; // 200 ms of engine-side buffer
    const int POLL_MS = 10;
    const int DEFAULT_CHECK_EVERY = 50; // polls, so about twice a second
    const int SAMPLE_RATE = 48000;
    const int CHANNELS = 2;
    const int BYTES_PER_FRAME = CHANNELS * 4;
    const int MAX_REOPEN_ATTEMPTS = 50; // 200 ms apart: about ten seconds without a device
    const int ACTIVATE_TIMEOUT_MS = 3000;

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

    sealed class Options
    {
        public uint IncludePid;
        public ulong IncludeHwnd;
        public uint ExcludePid;
    }

    static Options ParseArgs(string[] args)
    {
        Options opt = new Options();
        if (args == null) return opt;
        for (int i = 0; i < args.Length - 1; i++)
        {
            string key = args[i];
            string val = args[i + 1];
            if (key == "--exclude-pid")
            {
                uint pid;
                if (uint.TryParse(val, out pid) && pid > 0) opt.ExcludePid = pid;
                i++;
            }
            else if (key == "--include-pid")
            {
                uint pid;
                if (uint.TryParse(val, out pid) && pid > 0) opt.IncludePid = pid;
                i++;
            }
            else if (key == "--include-hwnd")
            {
                ulong hwnd;
                if (ulong.TryParse(val, out hwnd) && hwnd > 0) opt.IncludeHwnd = hwnd;
                i++;
            }
        }
        return opt;
    }

    static void ResolveProcessTarget(Options opt, out string mode, out uint targetPid, out bool includeTree)
    {
        uint includePid = opt.IncludePid;
        if (includePid == 0 && opt.IncludeHwnd > 0)
        {
            uint hwndPid = 0;
            IntPtr hWnd = new IntPtr(unchecked((long)opt.IncludeHwnd));
            GetWindowThreadProcessId(hWnd, out hwndPid);
            if (hwndPid > 0 && hwndPid != opt.ExcludePid) includePid = hwndPid;
        }

        if (includePid > 0 && includePid != opt.ExcludePid)
        {
            mode = "include-pid";
            targetPid = includePid;
            includeTree = true;
            return;
        }
        if (opt.ExcludePid > 0)
        {
            mode = "exclude-pid";
            targetPid = opt.ExcludePid;
            includeTree = false;
            return;
        }
        mode = "global";
        targetPid = 0;
        includeTree = false;
    }

    /// One open loopback stream (either Process Loopback or fallback default render endpoint).
    sealed class Capture : IDisposable
    {
        IMMDevice device;
        IAudioClient client;
        IAudioCaptureClient captureClient;
        public string DeviceId;
        public int MixChannels;
        public int MixRate;
        public string Mode;
        public uint TargetPid;
        bool started;

        static Capture OpenProcessLoopback(uint targetPid, bool includeTree, string mode)
        {
            Capture c = new Capture();
            c.Mode = mode;
            c.TargetPid = targetPid;
            c.MixChannels = CHANNELS;
            c.MixRate = SAMPLE_RATE;

            AudioClientActivationParams acParams = new AudioClientActivationParams();
            acParams.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
            acParams.TargetProcessId = targetPid;
            acParams.ProcessLoopbackMode = includeTree
                ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
                : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;

            int blobSize = Marshal.SizeOf(typeof(AudioClientActivationParams));
            IntPtr pBlob = Marshal.AllocHGlobal(blobSize);
            ActivationHandler handler = new ActivationHandler();
            IActivateAudioInterfaceAsyncOperation op = null;
            try
            {
                Marshal.StructureToPtr(acParams, pBlob, false);
                PropVariantBlob pv = new PropVariantBlob();
                pv.vt = VT_BLOB;
                pv.cbSize = (uint)blobSize;
                pv.pBlobData = pBlob;

                Guid iidClient = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
                Check(
                    ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, ref iidClient, ref pv, handler, out op),
                    "ActivateAudioInterfaceAsync"
                );
                if (!handler.Wait(ACTIVATE_TIMEOUT_MS))
                {
                    throw new COMException("ActivateAudioInterfaceAsync timed out", unchecked((int)0x800705B4));
                }
                Check(handler.ActivateResult, "GetActivateResult");
                if (handler.ActivatedInterface == null)
                {
                    throw new COMException("ActivatedInterface is null", unchecked((int)0x80004002));
                }
                c.client = (IAudioClient)handler.ActivatedInterface;

                IntPtr format = BuildStereoFloat();
                try
                {
                    int flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
                    Check(c.client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_100NS, 0, format, IntPtr.Zero), "InitializeProcessLoopback");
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
            finally
            {
                Marshal.FreeHGlobal(pBlob);
                if (op != null) Marshal.ReleaseComObject(op);
                handler.Dispose();
            }
        }

        static Capture OpenEndpointLoopback(IMMDeviceEnumerator en)
        {
            Capture c = new Capture();
            c.Mode = "global";
            c.TargetPid = 0;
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

        public static Capture Open(IMMDeviceEnumerator en, Options opt, ref bool processLoopbackSupported)
        {
            string mode;
            uint targetPid;
            bool includeTree;
            ResolveProcessTarget(opt, out mode, out targetPid, out includeTree);

            if (processLoopbackSupported && targetPid > 0 && mode != "global")
            {
                try
                {
                    return OpenProcessLoopback(targetPid, includeTree, mode);
                }
                catch (COMException e)
                {
                    processLoopbackSupported = false;
                    Status("info process-loopback-unavailable hr=" + Hex(e.ErrorCode) + " what=" + e.Message);
                }
            }
            return OpenEndpointLoopback(en);
        }

        /// Copies every pending packet to `output` until the parent stops us or the
        /// default output moves elsewhere (for global endpoint captures), or fails (throws).
        public void Pump(Stream output, IMMDeviceEnumerator en)
        {
            byte[] buffer = new byte[SAMPLE_RATE / 10 * BYTES_PER_FRAME];
            int polls = 0;
            while (!stopping)
            {
                Thread.Sleep(POLL_MS);
                if (DeviceId != null && ++polls >= DEFAULT_CHECK_EVERY)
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

    [MTAThread]
    public static int Main(string[] args)
    {
        Thread.CurrentThread.Priority = ThreadPriority.AboveNormal;
        Options opt = ParseArgs(args);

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
        bool processLoopbackSupported = true;
        int failures = 0;
        try
        {
            while (!stopping)
            {
                Capture capture = null;
                try
                {
                    capture = Capture.Open(en, opt, ref processLoopbackSupported);
                    failures = 0;
                    Status((announced ? "reopened" : "ready")
                        + " mode=" + capture.Mode
                        + " targetPid=" + capture.TargetPid
                        + " mixChannels=" + capture.MixChannels
                        + " mixRate=" + capture.MixRate);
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
