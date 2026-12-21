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
// stdin:  optional line commands ("gain <0.00..1.00>", "stop"). EOF exits cleanly.
// stderr: "ready mode=<exclude-pid|include-pid|global> targetPid=<N> mixChannels=<N> mixRate=<R>"
//         plus "reopened ..." and "error <what> hr=0x........" events.
//
// Built by scripts/buildWinLoopback.js with .NET Framework 4.x csc.exe (strict C# 5).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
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

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ISimpleAudioVolume
    {
        [PreserveSig] int SetMasterVolume(float fLevel, ref Guid eventContext);
        [PreserveSig] int GetMasterVolume(out float pfLevel);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid eventContext);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
    }

    [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl
    {
        [PreserveSig] int GetState(out int retVal);
        [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
        [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        [PreserveSig] int GetGroupingParam(out Guid groupingId);
        [PreserveSig] int SetGroupingParam(ref Guid overrideValue, ref Guid eventContext);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
    }

    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionControl2
    {
        [PreserveSig] int GetState(out int retVal);
        [PreserveSig] int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        [PreserveSig] int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
        [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        [PreserveSig] int GetGroupingParam(out Guid groupingId);
        [PreserveSig] int SetGroupingParam(ref Guid overrideValue, ref Guid eventContext);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string retVal);
        [PreserveSig] int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string retVal);
        [PreserveSig] int GetProcessId(out uint retVal);
        [PreserveSig] int IsSystemSoundsSession();
        [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int sessionCount);
        [PreserveSig] int GetSession(int sessionIndex, out IAudioSessionControl session);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr audioSessionGuid, uint streamFlags, out IntPtr sessionControl);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr audioSessionGuid, uint streamFlags, out ISimpleAudioVolume audioVolume);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
        [PreserveSig] int RegisterSessionNotification(IntPtr sessionNotification);
        [PreserveSig] int UnregisterSessionNotification(IntPtr sessionNotification);
        [PreserveSig] int RegisterDuckNotification([MarshalAs(UnmanagedType.LPWStr)] string sessionId, IntPtr duckNotification);
        [PreserveSig] int UnregisterDuckNotification(IntPtr duckNotification);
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
        readonly object sync = new object();
        readonly ManualResetEventSlim done = new ManualResetEventSlim(false);
        bool disposed;
        public int ActivateResult = unchecked((int)0x80004005);
        public object ActivatedInterface;

        public void ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
        {
            int result = unchecked((int)0x80004005);
            object iface = null;
            try
            {
                if (op != null)
                {
                    int hr;
                    int getHr = op.GetActivateResult(out hr, out iface);
                    result = getHr < 0 ? getHr : hr;
                }
            }
            catch (COMException e)
            {
                result = e.ErrorCode;
            }
            catch
            {
                result = unchecked((int)0x80004005);
            }

            lock (sync)
            {
                if (disposed)
                {
                    if (iface != null)
                    {
                        try { Marshal.ReleaseComObject(iface); } catch { }
                    }
                    return;
                }
                ActivateResult = result;
                ActivatedInterface = iface;
                done.Set();
            }
        }

        public bool Wait(int timeoutMs)
        {
            return done.Wait(timeoutMs);
        }

        public object TakeActivatedInterface()
        {
            lock (sync)
            {
                object iface = ActivatedInterface;
                ActivatedInterface = null;
                return iface;
            }
        }

        public void Dispose()
        {
            object leftover = null;
            lock (sync)
            {
                if (disposed) return;
                disposed = true;
                leftover = ActivatedInterface;
                ActivatedInterface = null;
                done.Dispose();
            }
            if (leftover != null)
            {
                try { Marshal.ReleaseComObject(leftover); } catch { }
            }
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

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32W
    {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint dwFlags, uint th32ProcessID);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool Process32FirstW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool Process32NextW(IntPtr hSnapshot, ref PROCESSENTRY32W lppe);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);

    const uint TH32CS_SNAPPROCESS = 0x00000002;
    static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);
    static readonly Guid AXON_VOLUME_CONTEXT = new Guid("9F5A7B3E-4C12-4F81-B6D9-2C3E4A1098F1");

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
    const int SESSION_REFRESH_POLLS = 20; // ~200 ms between session rescans while attenuated

    static volatile bool stopping;
    static volatile float targetLocalGain = 1.0f;
    static readonly object volumeLock = new object();
    static readonly object activeControllerLock = new object();
    static SessionVolumeController activeVolumeController;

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
                object activated = handler.TakeActivatedInterface();
                if (activated == null)
                {
                    throw new COMException("ActivatedInterface is null", unchecked((int)0x80004002));
                }
                c.client = (IAudioClient)activated;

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
                if (op != null)
                {
                    try { Marshal.ReleaseComObject(op); } catch { }
                }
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

                IntPtr mix = IntPtr.Zero;
                if (c.client.GetMixFormat(out mix) >= 0 && mix != IntPtr.Zero)
                {
                    try
                    {
                        c.MixChannels = (ushort)Marshal.ReadInt16(mix, 2);
                        c.MixRate = Marshal.ReadInt32(mix, 4);
                    }
                    finally
                    {
                        CoTaskMemFree(mix);
                    }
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
        public void Pump(Stream output, IMMDeviceEnumerator en, SessionVolumeController volCtrl)
        {
            byte[] buffer = new byte[SAMPLE_RATE / 10 * BYTES_PER_FRAME];
            float[] samples = new float[SAMPLE_RATE / 10 * CHANNELS];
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

                float compensationGain = volCtrl != null ? volCtrl.Tick(en, targetLocalGain) : 1.0f;

                uint pending;
                Check(captureClient.GetNextPacketSize(out pending), "GetNextPacketSize");
                while (pending > 0)
                {
                    IntPtr data;
                    uint frames, flags;
                    ulong devicePosition, qpcPosition;
                    Check(captureClient.GetBuffer(out data, out frames, out flags, out devicePosition, out qpcPosition), "GetBuffer");
                    int bytes = 0;
                    bool silent = true;
                    bool released = false;
                    try
                    {
                        bytes = checked((int)frames * BYTES_PER_FRAME);
                        if (bytes > buffer.Length) buffer = new byte[bytes];
                        silent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
                        if (silent || data == IntPtr.Zero) Array.Clear(buffer, 0, bytes);
                        else if (bytes > 0) Marshal.Copy(data, buffer, 0, bytes);
                        int releaseHr = captureClient.ReleaseBuffer(frames);
                        released = true;
                        Check(releaseHr, "ReleaseBuffer");
                    }
                    finally
                    {
                        if (!released)
                        {
                            try { captureClient.ReleaseBuffer(frames); } catch { }
                        }
                    }

                    if (!silent && compensationGain > 1.005f && bytes > 0)
                    {
                        int sampleCount = bytes / 4;
                        if (sampleCount > samples.Length) samples = new float[sampleCount];
                        Buffer.BlockCopy(buffer, 0, samples, 0, bytes);
                        for (int i = 0; i < sampleCount; i++)
                        {
                            float s = samples[i] * compensationGain;
                            // Soft-limit near 0 dBFS so an unscaled transient chime never clips viewers.
                            if (s > 0.90f) s = 0.90f + 0.09f * (float)Math.Tanh((s - 0.90f) / 0.09f);
                            else if (s < -0.90f) s = -0.90f - 0.09f * (float)Math.Tanh((-s - 0.90f) / 0.09f);
                            samples[i] = s;
                        }
                        Buffer.BlockCopy(samples, 0, buffer, 0, bytes);
                    }

                    output.Write(buffer, 0, bytes);
                    Check(captureClient.GetNextPacketSize(out pending), "GetNextPacketSize");
                }
                output.Flush();
            }
        }

        public void Dispose()
        {
            try
            {
                if (started && client != null)
                {
                    try { client.Stop(); } catch { }
                }
                started = false;
            }
            finally
            {
                if (captureClient != null)
                {
                    try { Marshal.ReleaseComObject(captureClient); } catch { }
                    captureClient = null;
                }
                if (client != null)
                {
                    try { Marshal.ReleaseComObject(client); } catch { }
                    client = null;
                }
                if (device != null)
                {
                    try { Marshal.ReleaseComObject(device); } catch { }
                    device = null;
                }
            }
        }
    }

    static Dictionary<uint, uint> SnapshotProcessParents()
    {
        Dictionary<uint, uint> parents = new Dictionary<uint, uint>();
        IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snap == INVALID_HANDLE_VALUE || snap == IntPtr.Zero) return parents;
        try
        {
            PROCESSENTRY32W entry = new PROCESSENTRY32W();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32W));
            if (Process32FirstW(snap, ref entry))
            {
                do
                {
                    parents[entry.th32ProcessID] = entry.th32ParentProcessID;
                }
                while (Process32NextW(snap, ref entry));
            }
        }
        finally
        {
            CloseHandle(snap);
        }
        return parents;
    }

    static bool IsInProcessTree(uint pid, uint rootPid, Dictionary<uint, uint> parents)
    {
        if (pid == 0 || rootPid == 0) return false;
        uint cur = pid;
        for (int depth = 0; depth < 32; depth++)
        {
            if (cur == rootPid) return true;
            uint parent;
            if (!parents.TryGetValue(cur, out parent) || parent == 0 || parent == cur) break;
            cur = parent;
        }
        return false;
    }

    /// Modulates Windows Core Audio ISimpleAudioVolume for the shared window's
    /// process tree (or all non-Axon apps during full-screen sharing) so the
    /// sharer gets local volume control + auto-ducking while viewers receive
    /// compensated un-ducked float32 PCM. Always restores original volumes on exit.
    sealed class SessionVolumeController
    {
        sealed class TrackedSession
        {
            public string DeviceId;
            public string InstanceId;
            public uint ProcessId;
            public float OriginalVolume;
            public float LastWrittenVolume;
        }

        readonly string mode;
        readonly uint targetPid;
        readonly uint excludePid;
        readonly float minSessionScale;
        readonly Dictionary<string, TrackedSession> tracked = new Dictionary<string, TrackedSession>();
        readonly HashSet<string> touchedDeviceIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        readonly Stopwatch rampClock = Stopwatch.StartNew();
        long lastTickMs;
        float currentGain = 1.0f;
        float lastAppliedScale = 1.0f;
        int pollsSinceRefresh = SESSION_REFRESH_POLLS;
        int lastScaledCount;

        public SessionVolumeController(string mode, uint targetPid, uint excludePid)
        {
            this.mode = mode;
            this.targetPid = targetPid;
            this.excludePid = excludePid;
            // Single-app window share only captures that app's process tree so it
            // safely supports -40 dB (0.01) local muting; full-screen excludes Axon
            // and caps at -28 dB (0.04) so an unscaled system chime stays bounded.
            this.minSessionScale = mode == "include-pid" ? 0.01f : 0.04f;
        }

        static string MakeTrackedKey(string deviceId, string instId)
        {
            return (deviceId ?? "") + "|" + instId;
        }

        bool MatchesSession(uint sessionPid, Dictionary<uint, uint> parents)
        {
            if (sessionPid == 0) return false;
            if (excludePid > 0 && IsInProcessTree(sessionPid, excludePid, parents)) return false;
            if (mode == "include-pid")
            {
                return targetPid > 0 && IsInProcessTree(sessionPid, targetPid, parents);
            }
            // exclude-pid or global fallback with excludePid: every non-Axon app.
            return excludePid > 0;
        }

        public float Tick(IMMDeviceEnumerator en, float desiredGain)
        {
            if (stopping) return 1.0f;

            long nowMs = rampClock.ElapsedMilliseconds;
            float dtSec = lastTickMs > 0 ? Math.Max(0.001f, Math.Min(0.100f, (nowMs - lastTickMs) / 1000.0f)) : 0.015f;
            lastTickMs = nowMs;

            float clampedTarget = desiredGain < 0.0f ? 0.0f : (desiredGain > 1.0f ? 1.0f : desiredGain);
            float diff = clampedTarget - currentGain;
            if (Math.Abs(diff) < 0.002f)
            {
                currentGain = clampedTarget;
            }
            else
            {
                // Wall-clock exponential smoothing so attack (~45 ms tau) and
                // recovery (~220 ms tau) stay consistent on both 1 ms and 15.6 ms Windows timers.
                float tauSec = diff < 0.0f ? 0.045f : 0.220f;
                float alpha = 1.0f - (float)Math.Exp(-dtSec / tauSec);
                currentGain += diff * alpha;
            }

            bool active = currentGain < 0.998f;
            float appliedScale = active ? Math.Max(minSessionScale, currentGain) : 1.0f;

            if (!active)
            {
                RestoreAll(en);
                lastAppliedScale = 1.0f;
                lastScaledCount = 0;
                pollsSinceRefresh = SESSION_REFRESH_POLLS;
                return 1.0f;
            }

            pollsSinceRefresh++;
            bool scaleChanged = Math.Abs(appliedScale - lastAppliedScale) >= 0.003f;
            if (scaleChanged || pollsSinceRefresh >= SESSION_REFRESH_POLLS)
            {
                pollsSinceRefresh = 0;
                ApplyScale(en, appliedScale);
            }

            if (lastScaledCount > 0 && lastAppliedScale < 0.998f)
            {
                return Math.Min(1.0f / minSessionScale, 1.0f / lastAppliedScale);
            }
            return 1.0f;
        }

        void ApplyScale(IMMDeviceEnumerator en, float appliedScale)
        {
            lock (volumeLock)
            {
                if (stopping) return;
                IMMDevice dev = null;
                IAudioSessionManager2 mgr = null;
                IAudioSessionEnumerator sessEnum = null;
                try
                {
                    if (en.GetDefaultAudioEndpoint(eRender, eConsole, out dev) < 0 || dev == null) return;
                    string deviceId = null;
                    if (dev.GetId(out deviceId) < 0) deviceId = null;

                    Guid iidMgr = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
                    object mgrObj;
                    if (dev.Activate(ref iidMgr, CLSCTX_ALL, IntPtr.Zero, out mgrObj) < 0 || mgrObj == null) return;
                    mgr = (IAudioSessionManager2)mgrObj;
                    if (mgr.GetSessionEnumerator(out sessEnum) < 0 || sessEnum == null) return;

                    int count;
                    if (sessEnum.GetCount(out count) < 0 || count <= 0)
                    {
                        lastScaledCount = 0;
                        return;
                    }

                    Dictionary<uint, uint> parents = SnapshotProcessParents();
                    HashSet<string> seenOnCurrentDevice = new HashSet<string>();
                    int scaledCount = 0;
                    Guid ctx = AXON_VOLUME_CONTEXT;

                    for (int i = 0; i < count; i++)
                    {
                        IAudioSessionControl ctrl = null;
                        try
                        {
                            if (sessEnum.GetSession(i, out ctrl) < 0 || ctrl == null) continue;
                            IAudioSessionControl2 ctrl2 = ctrl as IAudioSessionControl2;
                            ISimpleAudioVolume vol = ctrl as ISimpleAudioVolume;
                            if (ctrl2 == null || vol == null) continue;
                            if (ctrl2.IsSystemSoundsSession() == 0) continue; // S_OK == system sounds

                            uint pid;
                            if (ctrl2.GetProcessId(out pid) < 0) continue;
                            if (!MatchesSession(pid, parents)) continue;

                            string instId;
                            if (ctrl2.GetSessionInstanceIdentifier(out instId) < 0 || string.IsNullOrEmpty(instId))
                            {
                                instId = "pid:" + pid.ToString(CultureInfo.InvariantCulture) + ":" + i.ToString(CultureInfo.InvariantCulture);
                            }
                            string trackedKey = MakeTrackedKey(deviceId, instId);
                            seenOnCurrentDevice.Add(trackedKey);

                            float curVol;
                            if (vol.GetMasterVolume(out curVol) < 0) continue;

                            TrackedSession ts;
                            if (!tracked.TryGetValue(trackedKey, out ts))
                            {
                                ts = new TrackedSession();
                                ts.DeviceId = deviceId;
                                ts.InstanceId = instId;
                                ts.ProcessId = pid;
                                ts.OriginalVolume = curVol;
                                ts.LastWrittenVolume = curVol;
                                tracked[trackedKey] = ts;
                            }
                            else if (Math.Abs(curVol - ts.LastWrittenVolume) > 0.03f && lastAppliedScale > 0.001f)
                            {
                                // User adjusted Windows Volume Mixer manually: adopt the new baseline.
                                ts.OriginalVolume = Math.Min(1.0f, curVol / lastAppliedScale);
                            }

                            if (ts.OriginalVolume <= 0.001f) continue;
                            if (!string.IsNullOrEmpty(deviceId))
                            {
                                touchedDeviceIds.Add(deviceId);
                            }
                            float nextVol = Math.Max(0.0f, Math.Min(1.0f, ts.OriginalVolume * appliedScale));
                            if (Math.Abs(nextVol - curVol) >= 0.002f)
                            {
                                vol.SetMasterVolume(nextVol, ref ctx);
                            }
                            ts.LastWrittenVolume = nextVol;
                            scaledCount++;
                        }
                        catch { }
                        finally
                        {
                            if (ctrl != null)
                            {
                                try { Marshal.ReleaseComObject(ctrl); } catch { }
                            }
                        }
                    }

                    // Drop stale entries whose sessions have ended on THIS endpoint only;
                    // preserve tracked sessions on other touched endpoints so RestoreAll
                    // still un-ducks them if the user switched headphones mid-capture.
                    List<string> stale = new List<string>();
                    foreach (KeyValuePair<string, TrackedSession> pair in tracked)
                    {
                        bool sameEndpoint = string.Equals(pair.Value.DeviceId ?? "", deviceId ?? "", StringComparison.OrdinalIgnoreCase);
                        if (sameEndpoint && !seenOnCurrentDevice.Contains(pair.Key))
                        {
                            stale.Add(pair.Key);
                        }
                    }
                    for (int j = 0; j < stale.Count; j++) tracked.Remove(stale[j]);

                    lastAppliedScale = appliedScale;
                    lastScaledCount = scaledCount;
                }
                catch { }
                finally
                {
                    if (sessEnum != null) { try { Marshal.ReleaseComObject(sessEnum); } catch { } }
                    if (mgr != null) { try { Marshal.ReleaseComObject(mgr); } catch { } }
                    if (dev != null) { try { Marshal.ReleaseComObject(dev); } catch { } }
                }
            }
        }

        void RestoreDeviceSessions(IMMDevice dev, string deviceId, Guid ctx)
        {
            IAudioSessionManager2 mgr = null;
            IAudioSessionEnumerator sessEnum = null;
            try
            {
                Guid iidMgr = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
                object mgrObj;
                if (dev.Activate(ref iidMgr, CLSCTX_ALL, IntPtr.Zero, out mgrObj) < 0 || mgrObj == null) return;
                mgr = (IAudioSessionManager2)mgrObj;
                if (mgr.GetSessionEnumerator(out sessEnum) < 0 || sessEnum == null) return;

                int count;
                if (sessEnum.GetCount(out count) < 0 || count <= 0) return;

                for (int i = 0; i < count; i++)
                {
                    IAudioSessionControl ctrl = null;
                    try
                    {
                        if (sessEnum.GetSession(i, out ctrl) < 0 || ctrl == null) continue;
                        IAudioSessionControl2 ctrl2 = ctrl as IAudioSessionControl2;
                        ISimpleAudioVolume vol = ctrl as ISimpleAudioVolume;
                        if (ctrl2 == null || vol == null) continue;
                        string instId;
                        if (ctrl2.GetSessionInstanceIdentifier(out instId) < 0 || string.IsNullOrEmpty(instId))
                        {
                            uint fallbackPid;
                            if (ctrl2.GetProcessId(out fallbackPid) < 0) continue;
                            instId = "pid:" + fallbackPid.ToString(CultureInfo.InvariantCulture) + ":" + i.ToString(CultureInfo.InvariantCulture);
                        }
                        TrackedSession ts;
                        string exactKey = MakeTrackedKey(deviceId, instId);
                        if (!tracked.TryGetValue(exactKey, out ts))
                        {
                            string untaggedKey = MakeTrackedKey(null, instId);
                            if (!tracked.TryGetValue(untaggedKey, out ts))
                            {
                                uint fallbackPid;
                                if (ctrl2.GetProcessId(out fallbackPid) >= 0 && fallbackPid > 0)
                                {
                                    foreach (TrackedSession candidate in tracked.Values)
                                    {
                                        bool sameDevice = string.IsNullOrEmpty(deviceId)
                                            || string.IsNullOrEmpty(candidate.DeviceId)
                                            || string.Equals(candidate.DeviceId, deviceId, StringComparison.OrdinalIgnoreCase);
                                        if (sameDevice && candidate.ProcessId == fallbackPid && candidate.InstanceId.StartsWith("pid:", StringComparison.Ordinal))
                                        {
                                            ts = candidate;
                                            break;
                                        }
                                    }
                                }
                                if (ts == null) continue;
                            }
                        }
                        vol.SetMasterVolume(Math.Max(0.0f, Math.Min(1.0f, ts.OriginalVolume)), ref ctx);
                    }
                    catch { }
                    finally
                    {
                        if (ctrl != null)
                        {
                            try { Marshal.ReleaseComObject(ctrl); } catch { }
                        }
                    }
                }
            }
            catch { }
            finally
            {
                if (sessEnum != null) { try { Marshal.ReleaseComObject(sessEnum); } catch { } }
                if (mgr != null) { try { Marshal.ReleaseComObject(mgr); } catch { } }
            }
        }

        public void RestoreAll(IMMDeviceEnumerator en)
        {
            lock (volumeLock)
            {
                if (tracked.Count == 0 && touchedDeviceIds.Count == 0) return;
                IMMDeviceEnumerator localEn = en;
                bool ownsEn = false;
                try
                {
                    if (localEn == null)
                    {
                        localEn = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                        ownsEn = true;
                    }
                    Guid ctx = AXON_VOLUME_CONTEXT;
                    HashSet<string> restoredIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                    // Restore every endpoint where sessions were attenuated (even if
                    // the user switched default playback device mid-capture).
                    foreach (string devId in touchedDeviceIds)
                    {
                        if (string.IsNullOrEmpty(devId)) continue;
                        IMMDevice touchedDev = null;
                        try
                        {
                            if (localEn.GetDevice(devId, out touchedDev) >= 0 && touchedDev != null)
                            {
                                RestoreDeviceSessions(touchedDev, devId, ctx);
                                restoredIds.Add(devId);
                            }
                        }
                        catch { }
                        finally
                        {
                            if (touchedDev != null) { try { Marshal.ReleaseComObject(touchedDev); } catch { } }
                        }
                    }

                    // Also restore the current default render endpoint if it was not
                    // already restored above (covers fallback when GetId failed).
                    IMMDevice defaultDev = null;
                    try
                    {
                        if (localEn.GetDefaultAudioEndpoint(eRender, eConsole, out defaultDev) >= 0 && defaultDev != null)
                        {
                            string defaultId = null;
                            if (defaultDev.GetId(out defaultId) < 0) defaultId = null;
                            if (string.IsNullOrEmpty(defaultId) || !restoredIds.Contains(defaultId))
                            {
                                RestoreDeviceSessions(defaultDev, defaultId, ctx);
                            }
                        }
                    }
                    catch { }
                    finally
                    {
                        if (defaultDev != null) { try { Marshal.ReleaseComObject(defaultDev); } catch { } }
                    }
                }
                catch { }
                finally
                {
                    tracked.Clear();
                    touchedDeviceIds.Clear();
                    lastAppliedScale = 1.0f;
                    lastScaledCount = 0;
                    if (ownsEn && localEn != null) { try { Marshal.ReleaseComObject(localEn); } catch { } }
                }
            }
        }
    }

    static void SetActiveVolumeController(SessionVolumeController ctrl)
    {
        lock (activeControllerLock)
        {
            activeVolumeController = ctrl;
        }
    }

    static void RestoreActiveVolumesSafe()
    {
        SessionVolumeController ctrl;
        lock (activeControllerLock)
        {
            ctrl = activeVolumeController;
        }
        if (ctrl != null)
        {
            try { ctrl.RestoreAll(null); } catch { }
        }
    }

    [MTAThread]
    public static int Main(string[] args)
    {
        Thread.CurrentThread.Priority = ThreadPriority.AboveNormal;
        Options opt = ParseArgs(args);

        AppDomain.CurrentDomain.ProcessExit += delegate { RestoreActiveVolumesSafe(); };
        Console.CancelKeyPress += delegate { stopping = true; RestoreActiveVolumesSafe(); };

        // The parent keeps stdin open for as long as it wants audio, and may
        // send newline-delimited commands ("gain 0.1450", "stop"). EOF exits cleanly.
        Thread watchStdin = new Thread(() =>
        {
            try
            {
                using (StreamReader reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8, false, 256, true))
                {
                    string line;
                    while ((line = reader.ReadLine()) != null)
                    {
                        line = line.Trim();
                        if (line.Length == 0) continue;
                        if (line == "stop" || line == "restore")
                        {
                            targetLocalGain = 1.0f;
                            stopping = true;
                            RestoreActiveVolumesSafe();
                            break;
                        }
                        if (line.StartsWith("gain ", StringComparison.Ordinal))
                        {
                            float parsed;
                            if (float.TryParse(line.Substring(5).Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out parsed)
                                && !float.IsNaN(parsed) && !float.IsInfinity(parsed))
                            {
                                targetLocalGain = parsed < 0.0f ? 0.0f : (parsed > 1.0f ? 1.0f : parsed);
                            }
                        }
                    }
                }
            }
            catch (IOException) { }
            targetLocalGain = 1.0f;
            stopping = true;
            RestoreActiveVolumesSafe();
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
                SessionVolumeController volCtrl = null;
                try
                {
                    capture = Capture.Open(en, opt, ref processLoopbackSupported);
                    volCtrl = new SessionVolumeController(capture.Mode, capture.TargetPid, opt.ExcludePid);
                    SetActiveVolumeController(volCtrl);
                    failures = 0;
                    Status((announced ? "reopened" : "ready")
                        + " mode=" + capture.Mode
                        + " targetPid=" + capture.TargetPid
                        + " mixChannels=" + capture.MixChannels
                        + " mixRate=" + capture.MixRate);
                    announced = true;
                    capture.Pump(output, en, volCtrl);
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
                    if (volCtrl != null) volCtrl.RestoreAll(en);
                    SetActiveVolumeController(null);
                    if (capture != null) capture.Dispose();
                }
            }
            return 0;
        }
        finally
        {
            RestoreActiveVolumesSafe();
            try { Marshal.ReleaseComObject(en); } catch { }
        }
    }
}
