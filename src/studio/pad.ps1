# つないであるコントローラーのボタンを読んで、変わったときに1行ずつ標準出力に流す。
# ブラウザは、自分が前に出ているあいだしかボタンを読めない。ゲーム中も読むため、Windows の XInput から読む。読むだけで、ゲームやボタンには触らない。
# 1行: ボタン(XInput の番号) LT RT 左の横 左の縦 右の横 右の縦。つながっていないときは -
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class PadReader {
  [StructLayout(LayoutKind.Sequential)] struct State { public uint packet; public ushort buttons; public byte lt, rt; public short lx, ly, rx, ry; }
  [DllImport("xinput1_4.dll")] static extern uint XInputGetState(uint index, out State state);
  [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);

  // スティックの細かいゆれで流し続けないように、荒くする
  static int Rough(short v) { return (int)Math.Round(v / 1024.0); }

  public static void Run() {
    timeBeginPeriod(1);
    var stdout = new StreamWriter(Console.OpenStandardOutput()) { AutoFlush = true, NewLine = "\n" };
    var on = new bool[4]; var was = new string[4]; int now = -1;
    for (int turn = 0; ; turn++) {
      bool look = turn % 500 == 0; // つながっていない番号を調べるのは重いので、約2秒おき
      bool tell = look; // 変わらなくても約2秒おきに流す(あとから開いた画面のため。受け手がいなくなれば、ここで終わる)
      for (uint i = 0; i < 4; i++) {
        if (!on[i] && !look) continue;
        State s;
        if (XInputGetState(i, out s) != 0) {
          if (on[i]) { on[i] = false; was[i] = null; if (now == i) { now = Array.IndexOf(on, true); tell = true; } }
          continue;
        }
        string line = s.buttons + " " + s.lt + " " + s.rt + " " + Rough(s.lx) + " " + Rough(s.ly) + " " + Rough(s.rx) + " " + Rough(s.ry);
        bool first = !on[i];
        on[i] = true;
        if (line == was[i]) continue;
        was[i] = line;
        if (first && now >= 0) continue; // つないだだけでは、使っているほうから切りかえない
        now = (int)i; tell = true;
      }
      if (tell) stdout.WriteLine(now < 0 ? "-" : was[now]);
      Thread.Sleep(4);
    }
  }
}
'@
[PadReader]::Run()
