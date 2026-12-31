# マイクと通話アプリの音の大きさを、1秒に1行「マイク,通話」で出す。数字は dB(0 がいちばん大きく、-100 は音なし)。
# 声は録らない。マイクを開くこともしない(ほかのソフトが開いているマイクの、Windows の大きさの表示を見るだけ)。
# 通話アプリの名前は、環境変数 HUB_APPS で受け取る(例: Discord;LINE)。
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class DeviceEnumerator { }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDevices { [PreserveSig] int EnumAudioEndpoints(int flow, int states, out IDeviceList list); }
[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDeviceList { [PreserveSig] int GetCount(out int n); [PreserveSig] int Item(int i, out IDevice device); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IDevice { [PreserveSig] int Activate(ref Guid iid, int context, IntPtr args, [MarshalAs(UnmanagedType.IUnknown)] out object result); }
[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMeter { [PreserveSig] int GetPeakValue(out float peak); }
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISessions { int Unused1(); int Unused2(); [PreserveSig] int GetSessionEnumerator(out ISessionList list); }
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISessionList { [PreserveSig] int GetCount(out int n); [PreserveSig] int GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object session); }
[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISession {
  int Unused1(); int Unused2(); int Unused3(); int Unused4(); int Unused5(); int Unused6(); int Unused7(); int Unused8(); int Unused9(); int Unused10(); int Unused11();
  [PreserveSig] int GetProcessId(out uint id);
}

public static class HubVoice {
  static List<IDevice> Devices(int flow) {
    var found = new List<IDevice>();
    IDeviceList list; int n;
    if (((IDevices)new DeviceEnumerator()).EnumAudioEndpoints(flow, 1, out list) != 0 || list.GetCount(out n) != 0) return found;
    for (int i = 0; i < n; i++) { IDevice d; if (list.Item(i, out d) == 0) found.Add(d); }
    return found;
  }
  static object Open(IDevice d, Type type) {
    var iid = type.GUID; object o;
    return d.Activate(ref iid, 23, IntPtr.Zero, out o) == 0 ? o : null;
  }
  static List<IMeter> Mics() {
    var found = new List<IMeter>();
    foreach (var d in Devices(1)) { var m = Open(d, typeof(IMeter)) as IMeter; if (m != null) found.Add(m); }
    return found;
  }
  static List<IMeter> Calls(HashSet<string> apps) {
    var found = new List<IMeter>();
    foreach (var d in Devices(0)) {
      var all = Open(d, typeof(ISessions)) as ISessions; ISessionList list; int n;
      if (all == null || all.GetSessionEnumerator(out list) != 0 || list.GetCount(out n) != 0) continue;
      for (int i = 0; i < n; i++) {
        object s; uint id;
        if (list.GetSession(i, out s) != 0) continue;
        ((ISession)s).GetProcessId(out id);
        try { using (var p = Process.GetProcessById((int)id)) if (!apps.Contains(p.ProcessName.ToLowerInvariant())) continue; } catch (ArgumentException) { continue; }
        found.Add((IMeter)s);
      }
    }
    return found;
  }
  static float Peak(List<IMeter> meters) {
    float top = 0;
    foreach (var m in meters) { float p; if (m.GetPeakValue(out p) == 0 && p > top) top = p; }
    return top;
  }
  // 上から3番目(0.3秒以上続いた音)
  static int Level(List<float> peaks) {
    peaks.Sort();
    float v = peaks[peaks.Count - 3];
    return v < 0.00001f ? -100 : (int)Math.Round(20 * Math.Log10(v));
  }
  public static void Run(string names) {
    var apps = new HashSet<string>(names.ToLowerInvariant().Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries));
    var watch = Stopwatch.StartNew();
    for (long tick = 0; ; ) {
      // 途中でつないだマイクや、あとから始めた通話も拾う
      var mics = Mics(); var calls = Calls(apps);
      for (int s = 0; s < 2; s++) {
        var mic = new List<float>(); var call = new List<float>();
        for (int i = 0; i < 10; i++) {
          mic.Add(Peak(mics)); call.Add(Peak(calls));
          long wait = ++tick * 100 - watch.ElapsedMilliseconds;
          if (wait > 0) Thread.Sleep((int)wait); else if (wait < -2000) tick = watch.ElapsedMilliseconds / 100;
        }
        Console.Out.WriteLine(Level(mic) + "," + Level(call));
        Console.Out.Flush();
      }
      GC.Collect();
    }
  }
}
'@
[HubVoice]::Run([string]$env:HUB_APPS)
