# 選んだソフトの音だけを、標準出力に流す。48kHz・16bit・ステレオの生の音。ほかのソフトの音は入らない。
# 録音の入力(マイク)は開かない。音はファイルに書かない。
param([int]$TargetPid)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class AppAudio {
  [StructLayout(LayoutKind.Sequential)] struct Loopback { public int Type; public int Pid; public int Mode; }
  [StructLayout(LayoutKind.Sequential)] struct PropBlob { public ushort vt; public ushort r1, r2, r3; public int size; public IntPtr data; }
  [StructLayout(LayoutKind.Sequential, Pack = 2)] struct Wave { public ushort tag, channels; public int rate, bytes; public ushort align, bits, extra; }

  [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IAgile { }
  [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAsyncOp { void GetActivateResult(out int hr, [MarshalAs(UnmanagedType.IUnknown)] out object client); }
  [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDone { void ActivateCompleted(IAsyncOp op); }
  [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioClient {
    void Initialize(int mode, uint flags, long buffer, long period, ref Wave format, IntPtr session);
    void GetBufferSize(out uint frames);
    void GetStreamLatency(out long latency);
    void GetCurrentPadding(out uint frames);
    void IsFormatSupported(int mode, ref Wave format, IntPtr closest);
    void GetMixFormat(out IntPtr format);
    void GetDevicePeriod(out long def, out long min);
    void Start();
    void Stop();
    void Reset();
    void SetEventHandle(IntPtr handle);
    void GetService([In] ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
  }
  [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface ICapture {
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out long pos, out long qpc);
    void ReleaseBuffer(uint frames);
    void GetNextPacketSize(out uint frames);
  }
  class Done : IDone, IAgile { public ManualResetEvent Ready = new ManualResetEvent(false); public void ActivateCompleted(IAsyncOp op) { Ready.Set(); } }

  [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false)]
  static extern void ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string path, [In] ref Guid iid, ref PropBlob args, IDone done, out IAsyncOp op);

  static Exception failed;
  public static void Run(int pid) {
    var t = new Thread(() => { try { Capture(pid); } catch (Exception e) { failed = e; } });
    t.SetApartmentState(ApartmentState.MTA);
    t.Start(); t.Join();
    if (failed != null) throw failed;
  }

  static void Capture(int pid) {
    var p = new Loopback { Type = 1, Pid = pid, Mode = 0 };
    IntPtr mem = Marshal.AllocHGlobal(12);
    Marshal.StructureToPtr(p, mem, false);
    var blob = new PropBlob { vt = 65, size = 12, data = mem };
    var iid = typeof(IAudioClient).GUID; var done = new Done(); IAsyncOp op;
    ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, ref blob, done, out op);
    if (!done.Ready.WaitOne(5000)) throw new Exception("activate timeout");
    int hr; object o; op.GetActivateResult(out hr, out o);
    Marshal.ThrowExceptionForHR(hr);
    var client = (IAudioClient)o;
    var w = new Wave { tag = 1, channels = 2, rate = 48000, bytes = 192000, align = 4, bits = 16, extra = 0 };
    client.Initialize(0, 0x80020000, 2000000, 0, ref w, IntPtr.Zero);
    var cid = typeof(ICapture).GUID; object c; client.GetService(ref cid, out c);
    var cap = (ICapture)c; client.Start();
    var stdout = Console.OpenStandardOutput(); var buf = new byte[0];
    while (true) {
      uint n; cap.GetNextPacketSize(out n);
      if (n == 0) { Thread.Sleep(5); continue; }
      while (n > 0) {
        IntPtr data; uint frames, flags; long a, b;
        if (cap.GetBuffer(out data, out frames, out flags, out a, out b) != 0 || frames == 0) break;
        int len = (int)frames * 4; if (buf.Length < len) buf = new byte[len];
        if ((flags & 2) != 0) Array.Clear(buf, 0, len); else Marshal.Copy(data, buf, 0, len);
        cap.ReleaseBuffer(frames);
        stdout.Write(buf, 0, len);
        cap.GetNextPacketSize(out n);
      }
      stdout.Flush();
    }
  }
}
'@
[AppAudio]::Run($TargetPid)
