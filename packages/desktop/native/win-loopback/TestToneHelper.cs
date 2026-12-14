// TestToneHelper.cs: Real Windows WASAPI shared-mode tone generator and
// ISimpleAudioVolume observer used by scripts/testWinLoopbackReal.mjs to verify
// SystemAudioLoopback.cs end-to-end against real Windows Core Audio.
//
// Plays a quiet 440 Hz stereo sine wave (amplitude 0.04) through the default
// render endpoint with initial session volume 0.80, prints its PID and live
// ISimpleAudioVolume.GetMasterVolume() on request ("vol" on stdin), and exits
// cleanly on "stop" or stdin EOF.
using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class TestToneHelper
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

    [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioRenderClient
    {
        [PreserveSig] int GetBuffer(uint numFramesRequested, out IntPtr data);
        [PreserveSig] int ReleaseBuffer(uint numFramesWritten, uint flags);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ISimpleAudioVolume
    {
        [PreserveSig] int SetMasterVolume(float fLevel, ref Guid eventContext);
        [PreserveSig] int GetMasterVolume(out float pfLevel);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid eventContext);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
    }

    const int eRender = 0, eConsole = 0;
    const int CLSCTX_ALL = 0x17;
    const int AUDCLNT_SHAREMODE_SHARED = 0;
    const int AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = unchecked((int)0x80000000);
    const int AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
    const int SAMPLE_RATE = 48000;
    const int CHANNELS = 2;
    const int BYTES_PER_FRAME = CHANNELS * 4;
    const long BUFFER_100NS = 1000000L; // 100 ms

    static volatile bool stopping;

    static void Check(int hr, string what)
    {
        if (hr < 0) throw new COMException(what, hr);
    }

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
        Marshal.Copy(new Guid("00000003-0000-0010-8000-00aa00389b71").ToByteArray(), 0, IntPtr.Add(p, 24), 16);
        return p;
    }

    [MTAThread]
    public static int Main(string[] args)
    {
        float initialVolume = 0.80f;
        float amplitude = 0.04f;
        if (args.Length >= 1) float.TryParse(args[0], NumberStyles.Float, CultureInfo.InvariantCulture, out initialVolume);
        if (args.Length >= 2) float.TryParse(args[1], NumberStyles.Float, CultureInfo.InvariantCulture, out amplitude);

        IMMDeviceEnumerator en = null;
        IMMDevice dev = null;
        IAudioClient client = null;
        IAudioRenderClient render = null;
        ISimpleAudioVolume simpleVol = null;

        try
        {
            en = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            Check(en.GetDefaultAudioEndpoint(eRender, eConsole, out dev), "GetDefaultAudioEndpoint");
            Guid iidClient = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
            object clientObj;
            Check(dev.Activate(ref iidClient, CLSCTX_ALL, IntPtr.Zero, out clientObj), "Activate");
            client = (IAudioClient)clientObj;

            IntPtr fmt = BuildStereoFloat();
            try
            {
                int flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
                Check(client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_100NS, 0, fmt, IntPtr.Zero), "Initialize");
            }
            finally { Marshal.FreeHGlobal(fmt); }

            uint bufferFrames;
            Check(client.GetBufferSize(out bufferFrames), "GetBufferSize");

            Guid iidRender = new Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2");
            object renderObj;
            Check(client.GetService(ref iidRender, out renderObj), "GetService(Render)");
            render = (IAudioRenderClient)renderObj;

            Guid iidVol = new Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8");
            object volObj;
            Check(client.GetService(ref iidVol, out volObj), "GetService(SimpleAudioVolume)");
            simpleVol = (ISimpleAudioVolume)volObj;

            Guid ctx = Guid.Empty;
            Check(simpleVol.SetMasterVolume(initialVolume, ref ctx), "SetMasterVolume");
            Check(simpleVol.SetMute(false, ref ctx), "SetMute");

            ISimpleAudioVolume volRef = simpleVol;
            Thread cmdThread = new Thread(() =>
            {
                try
                {
                    using (StreamReader reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8, false, 128, true))
                    {
                        string line;
                        while ((line = reader.ReadLine()) != null)
                        {
                            line = line.Trim();
                            if (line == "stop")
                            {
                                stopping = true;
                                break;
                            }
                            if (line == "vol")
                            {
                                float level;
                                bool muted;
                                int hr1 = volRef.GetMasterVolume(out level);
                                int hr2 = volRef.GetMute(out muted);
                                Console.WriteLine(string.Format(
                                    CultureInfo.InvariantCulture,
                                    "vol={0:F4} mute={1} hr={2}",
                                    level,
                                    muted ? "1" : "0",
                                    hr1 < 0 ? hr1 : hr2));
                                Console.Out.Flush();
                            }
                        }
                    }
                }
                catch { }
                stopping = true;
            });
            cmdThread.IsBackground = true;
            cmdThread.Start();

            Check(client.Start(), "Start");

            int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
            float actualVol;
            simpleVol.GetMasterVolume(out actualVol);
            Console.WriteLine(string.Format(
                CultureInfo.InvariantCulture,
                "ready pid={0} vol={1:F4} amp={2:F4}",
                pid, actualVol, amplitude));
            Console.Out.Flush();

            double phase = 0.0;
            double step = 2.0 * Math.PI * 440.0 / SAMPLE_RATE;
            float[] samples = new float[bufferFrames * CHANNELS];
            byte[] raw = new byte[bufferFrames * BYTES_PER_FRAME];

            while (!stopping)
            {
                uint padding;
                Check(client.GetCurrentPadding(out padding), "GetCurrentPadding");
                uint avail = bufferFrames - padding;
                if (avail > 0)
                {
                    IntPtr data;
                    Check(render.GetBuffer(avail, out data), "GetBuffer");
                    int count = (int)avail;
                    for (int i = 0; i < count; i++)
                    {
                        float s = (float)(Math.Sin(phase) * amplitude);
                        phase += step;
                        if (phase > 2.0 * Math.PI) phase -= 2.0 * Math.PI;
                        samples[i * 2] = s;
                        samples[i * 2 + 1] = s;
                    }
                    int bytes = count * BYTES_PER_FRAME;
                    Buffer.BlockCopy(samples, 0, raw, 0, bytes);
                    Marshal.Copy(raw, 0, data, bytes);
                    Check(render.ReleaseBuffer(avail, 0), "ReleaseBuffer");
                }
                Thread.Sleep(10);
            }

            client.Stop();
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("error " + ex.Message);
            Console.Error.Flush();
            return 2;
        }
        finally
        {
            if (simpleVol != null) Marshal.ReleaseComObject(simpleVol);
            if (render != null) Marshal.ReleaseComObject(render);
            if (client != null) Marshal.ReleaseComObject(client);
            if (dev != null) Marshal.ReleaseComObject(dev);
            if (en != null) Marshal.ReleaseComObject(en);
        }
    }
}
