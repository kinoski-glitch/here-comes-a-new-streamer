// 起動役とインストーラーで、そろえておく名前。Version は build.mjs が package.json から入れる
using System;
using System.IO;

static partial class Names
{
    public const string App = "配信者現る！";
    public const string Maker = "kinoski"; // 発行元
    public const string Id = "HereComesANewStreamer";
    public const string Exe = Id + ".exe";
    public const string Mutex = "Local\\" + Id + ".Running";
    public const string OpenEvent = "Local\\" + Id + ".Open";
    public const string QuitEvent = "Local\\" + Id + ".Quit";

    static string Local { get { return Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); } }
    public static string InstallDir { get { return Path.Combine(Local, "Programs", Id); } }
    public static string HomeDir { get { return Path.Combine(Local, Id); } } // 設定・鍵・記録
}
