// インストーラーとアンインストーラー。中身(payload.zip)が入っていれば入れる側、なければ消す側として動く。
// 管理者の権限はいらない。書くのは、自分のフォルダ・ショートカット・「インストールされているアプリ」の1項目だけ
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("配信者現る！ セットアップ")]
[assembly: AssemblyProduct("配信者現る！")]
[assembly: AssemblyVersion(Names.Version)]

static class Setup
{
    const string UninstallExe = "Uninstall.exe";
    const string RegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + Names.Id;
    static readonly string[] Parts = { "app", "runtime", "licenses" };
    static readonly string[] Files = { Names.Exe, "README.txt" };

    static string dir = Names.InstallDir;
    static bool quiet, noStart, noSystem, noDesktop;

    [STAThread]
    static int Main(string[] args)
    {
        bool remove = Assembly.GetExecutingAssembly().GetManifestResourceInfo("payload.zip") == null;
        bool copied = false;
        foreach (string a in args)
        {
            if (a == "/quiet") quiet = true;
            else if (a == "/nostart") noStart = true;
            else if (a == "/nosystem") noSystem = true; // 試すとき用: ショートカットと登録を作らない
            else if (a == "/nodesktop") noDesktop = true;
            else if (a == "/copied") copied = true;
            else if (a.StartsWith("/dir=")) dir = Path.GetFullPath(a.Substring(5));
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try
        {
            if (remove) return copied ? Uninstall() : RunCopy();
            if (quiet) { Install(null); return 0; }
            Application.Run(new InstallForm());
            return 0;
        }
        catch (Exception e)
        {
            if (quiet) Console.Error.WriteLine(e.Message);
            else MessageBox.Show(e.Message, Names.App, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // ---- 入れる ----

    public static void Install(Action<int> progress)
    {
        if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length > 0 && !File.Exists(Path.Combine(dir, Names.Exe)) && !Directory.Exists(Path.Combine(dir, "new")))
            throw new Exception("「" + dir + "」に、ほかのファイルがあります。入れるのをやめました。");
        QuitRunning();
        Directory.CreateDirectory(dir);
        // 途中で止まっても前の版が残るように、となりに広げてから入れかえる
        string fresh = Path.Combine(dir, "new");
        DeleteTree(fresh);
        Extract(fresh, progress);
        foreach (string part in Parts)
        {
            string to = Path.Combine(dir, part), old = to + ".old";
            DeleteTree(old);
            if (Directory.Exists(to)) Retry(delegate { Directory.Move(to, old); });
            Retry(delegate { Directory.Move(Path.Combine(fresh, part), to); });
        }
        foreach (string f in Directory.GetFiles(fresh))
        {
            string to = Path.Combine(dir, Path.GetFileName(f));
            Retry(delegate { File.Copy(f, to, true); });
        }
        DeleteTree(fresh);
        foreach (string part in Parts) DeleteTree(Path.Combine(dir, part + ".old"));
        if (!noSystem) Register();
    }

    static void Extract(string to, Action<int> progress)
    {
        string root = Path.GetFullPath(to) + Path.DirectorySeparatorChar;
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var zip = new ZipArchive(s, ZipArchiveMode.Read))
        {
            int done = 0;
            foreach (ZipArchiveEntry e in zip.Entries)
            {
                string file = Path.GetFullPath(Path.Combine(root, e.FullName));
                if (!file.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new Exception("中身がこわれています。ダウンロードし直してください。");
                if (e.Name == "") Directory.CreateDirectory(file);
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    e.ExtractToFile(file, true);
                }
                done++;
                if (progress != null) progress(done * 100 / zip.Entries.Count);
            }
        }
    }

    static void Register()
    {
        string exe = Path.Combine(dir, Names.Exe);
        Shortcut.Create(StartMenuLink, exe, dir);
        if (!noDesktop) Shortcut.Create(DesktopLink, exe, dir);
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(RegKey))
        {
            k.SetValue("DisplayName", Names.App);
            k.SetValue("DisplayVersion", Names.Version);
            k.SetValue("Publisher", Names.Maker);
            k.SetValue("DisplayIcon", exe);
            k.SetValue("InstallLocation", dir);
            k.SetValue("UninstallString", "\"" + Path.Combine(dir, UninstallExe) + "\"");
            k.SetValue("EstimatedSize", (int)(SizeOf(dir) / 1024), RegistryValueKind.DWord);
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    public static void StartApp()
    {
        if (!noStart) Process.Start(new ProcessStartInfo(Path.Combine(dir, Names.Exe)) { UseShellExecute = true, WorkingDirectory = dir });
    }

    // ---- 消す ----

    // 自分のいるフォルダは消せないので、一時フォルダに写してから動かす
    static int RunCopy()
    {
        string here = Assembly.GetExecutingAssembly().Location;
        string temp = Path.Combine(Path.GetTempPath(), Names.Id + "-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        string copy = Path.Combine(temp, UninstallExe);
        File.Copy(here, copy);
        // 待たずに終わる(このファイルが動いているあいだは、消せないため)
        Process.Start(new ProcessStartInfo(copy, "/copied" + (quiet ? " /quiet" : "") + (noSystem ? " /nosystem" : "") + " \"/dir=" + Path.GetDirectoryName(here) + "\"") { UseShellExecute = false, WorkingDirectory = temp });
        return 0;
    }

    static int Uninstall()
    {
        if (!File.Exists(Path.Combine(dir, Names.Exe))) throw new Exception("「" + dir + "」に見つかりません。");
        bool data = false;
        if (!quiet)
        {
            using (var f = new RemoveForm())
            {
                if (f.ShowDialog() != DialogResult.OK) return 0;
                data = f.RemoveData;
            }
        }
        QuitRunning();
        foreach (string part in Parts) DeleteTree(Path.Combine(dir, part));
        foreach (string f in Files) DeleteFile(Path.Combine(dir, f));
        DeleteFile(Path.Combine(dir, UninstallExe));
        if (Directory.GetFileSystemEntries(dir).Length == 0) Retry(delegate { Directory.Delete(dir); });
        if (!noSystem)
        {
            DeleteFile(StartMenuLink);
            DeleteFile(DesktopLink);
            Registry.CurrentUser.DeleteSubKeyTree(RegKey, false);
        }
        if (data) DeleteTree(Names.HomeDir);
        if (!quiet) MessageBox.Show("消しました。" + (data ? "" : "設定と記録は残してあります。もう一度入れると、続きから使えます。") + "\n録画は「ビデオ」のフォルダに残っています。", Names.App, MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 0;
    }

    // ---- 小さな部品 ----

    static string StartMenuLink { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), Names.App + ".lnk"); } }
    static string DesktopLink { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Names.App + ".lnk"); } }

    // 動いているものに終わってもらう。配信中なら、起動役が「終わりますか」と聞く
    static void QuitRunning()
    {
        for (int i = 0; ; i++)
        {
            Mutex m;
            if (!Mutex.TryOpenExisting(Names.Mutex, out m)) return;
            m.Dispose();
            EventWaitHandle ev;
            if (i % 40 == 0 && EventWaitHandle.TryOpenExisting(Names.QuitEvent, out ev)) using (ev) ev.Set();
            if (i >= 240) throw new Exception("このツールがまだ動いています。右下のアイコンを右クリックして「終わる」を選んでから、もう一度開いてください。");
            Thread.Sleep(250);
        }
    }

    // ウイルス対策のソフトなどが、少しのあいだファイルをつかんでいることがある
    static void Retry(Action a)
    {
        for (int i = 0; ; i++)
        {
            try { a(); return; }
            catch (Exception e)
            {
                if (i >= 20 || !(e is IOException || e is UnauthorizedAccessException)) throw;
                Thread.Sleep(250);
            }
        }
    }

    static void DeleteTree(string path)
    {
        if (Directory.Exists(path)) Retry(delegate { if (Directory.Exists(path)) Directory.Delete(path, true); });
    }

    static void DeleteFile(string path)
    {
        if (File.Exists(path)) Retry(delegate { File.Delete(path); });
    }

    static long SizeOf(string path)
    {
        long n = 0;
        foreach (string f in Directory.GetFiles(path, "*", SearchOption.AllDirectories)) n += new FileInfo(f).Length;
        return n;
    }

    public static bool NoDesktop { set { noDesktop = value; } }
    // いま入っている版。入っていないか、わからなければ null
    public static Version InstalledVersion
    {
        get
        {
            try { return new Version(FileVersionInfo.GetVersionInfo(Path.Combine(dir, Names.Exe)).FileVersion); }
            catch { return null; }
        }
    }
    public static bool Installed { get { return File.Exists(Path.Combine(dir, Names.Exe)); } }
}

class InstallForm : Form
{
    readonly Button go = new Button { Text = "入れる", AutoSize = true, MinimumSize = new Size(130, 38) };
    readonly CheckBox desktop = new CheckBox { Text = "デスクトップにアイコンを置く", Checked = true, AutoSize = true };
    readonly ProgressBar bar = new ProgressBar { Visible = false, Dock = DockStyle.Fill, Height = 22 };
    readonly Label note = Ui.Text("");
    bool working;

    public InstallForm()
    {
        Ui.Setup(this);
        Version old = Setup.Installed ? Setup.InstalledVersion : null;
        int newer = old == null ? 1 : Whole(new Version(Names.Version)).CompareTo(Whole(old));
        if (Setup.Installed) go.Text = newer > 0 ? "新しくする" : newer == 0 ? "入れ直す" : "古い版にもどす";
        var box = Ui.Column(this);
        box.Controls.Add(Ui.Banner());
        box.Controls.Add(Ui.Text("ゲーム配信のはじめの一歩から、ずっととなりで手伝う道具です。入れると、ブラウザで操作パネルが開きます。\n\n・あなたの PC の中だけで動きます。管理者の権限はいりません\n・消すときは、Windows の「設定」→「アプリ」→「インストールされているアプリ」から消せます\n・個人が作っている非公式の道具で、ゲーム会社や配信サイトとは関係ありません"));
        if (!Setup.Installed) note.Text = "版 " + Names.Version;
        else if (newer == 0) note.Text = "いま入っているのと同じ、版 " + Names.Version + " です。入れ直しても、設定と記録はそのまま残ります。";
        else if (newer < 0) note.Text = "▲ いま入っている版 " + old.ToString(3) + " より、古い版(" + Names.Version + ")です。新しくしたいときは、この窓を閉じて、新しいほうをダウンロードしてください。";
        else note.Text = (old == null ? "版 " : "版 " + old.ToString(3) + " → 版 ") + Names.Version + "\n設定と記録は、そのまま残ります。配信中・録画中なら、先に終えてください。";
        box.Controls.Add(note);
        if (!Setup.Installed) box.Controls.Add(desktop);
        box.Controls.Add(bar);
        box.Controls.Add(Ui.Right(Ui.Accent(go)));
        AcceptButton = go;
        go.Click += delegate { Run(); };
        FormClosing += delegate(object s, FormClosingEventArgs e) { if (working) e.Cancel = true; };
    }

    static Version Whole(Version v) { return new Version(v.Major, v.Minor, Math.Max(v.Build, 0)); }

    void Run()
    {
        bool before = Setup.Installed;
        working = true;
        go.Enabled = desktop.Enabled = false;
        bar.Visible = true;
        note.Text = "入れています…";
        Setup.NoDesktop = before || !desktop.Checked; // 入れかえのときは、消したアイコンを勝手に戻さない
        var t = new Thread(delegate()
        {
            Exception error = null;
            try { Setup.Install(delegate(int p) { BeginInvoke((Action)delegate { bar.Value = p; }); }); }
            catch (Exception e) { error = e; }
            BeginInvoke((Action)delegate { Done(error); });
        });
        t.SetApartmentState(ApartmentState.STA); // ショートカットを作る部品のため
        t.Start();
    }

    void Done(Exception error)
    {
        working = false;
        if (error == null) { Setup.StartApp(); Close(); return; }
        note.Text = "▲ 入れられませんでした。" + error.Message;
        bar.Visible = false;
        go.Enabled = desktop.Enabled = true;
        go.Text = "もう一度";
    }
}

class RemoveForm : Form
{
    readonly CheckBox data = new CheckBox { Text = "設定・鍵・試合の記録も消す(元に戻せません)", AutoSize = true };
    public bool RemoveData { get { return data.Checked; } }

    public RemoveForm()
    {
        Ui.Setup(this);
        var box = Ui.Column(this);
        box.Controls.Add(Ui.Title(Names.App + " を消します"));
        box.Controls.Add(Ui.Text("録画は「ビデオ」のフォルダに残ります。\n設定と記録は、ふだんは残しておきます。もう一度入れたときに、続きから使えます。"));
        box.Controls.Add(data);
        var ok = new Button { Text = "消す", AutoSize = true, MinimumSize = new Size(110, 38), DialogResult = DialogResult.OK };
        var cancel = new Button { Text = "やめる", AutoSize = true, MinimumSize = new Size(110, 38), DialogResult = DialogResult.Cancel };
        box.Controls.Add(Ui.Right(Ui.Accent(cancel), Ui.Plain(ok)));
        AcceptButton = CancelButton = cancel;
    }
}

static class Ui
{
    const int Wide = 480;
    static bool Plainly { get { return SystemInformation.HighContrast; } } // 見やすい色を自分で選んでいる人には、その色のまま出す

    // 絵の中に名前が書いてある。読み上げソフトには名前で伝える
    public static Control Banner()
    {
        var p = new PictureBox { Size = new Size(Wide, 151), SizeMode = PictureBoxSizeMode.Zoom, Margin = new Padding(3, 0, 3, 12), AccessibleName = Names.App };
        using (var s = typeof(Ui).Assembly.GetManifestResourceStream("banner.jpg")) if (s != null) p.Image = new Bitmap(s);
        return p;
    }

    public static Button Accent(Button b)
    {
        if (Plainly) return b;
        Plain(b);
        b.BackColor = Color.FromArgb(104, 200, 255);
        b.ForeColor = Color.FromArgb(4, 24, 43);
        b.FlatAppearance.BorderColor = b.BackColor;
        b.FlatAppearance.MouseOverBackColor = Color.FromArgb(150, 218, 255);
        b.Font = new Font("Yu Gothic UI", 11.5f, FontStyle.Bold);
        return b;
    }

    public static Button Plain(Button b)
    {
        if (Plainly) return b;
        b.FlatStyle = FlatStyle.Flat;
        b.FlatAppearance.BorderColor = Color.FromArgb(91, 103, 148);
        b.Cursor = Cursors.Hand;
        return b;
    }

    public static void Setup(Form f)
    {
        f.Text = Names.App;
        f.Font = new Font("Yu Gothic UI", 10.5f);
        f.AutoScaleMode = AutoScaleMode.Dpi;
        f.FormBorderStyle = FormBorderStyle.FixedDialog;
        f.MaximizeBox = f.MinimizeBox = false;
        f.StartPosition = FormStartPosition.CenterScreen;
        f.AutoSize = true;
        f.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        if (!Plainly) { f.BackColor = Color.FromArgb(14, 20, 40); f.ForeColor = Color.FromArgb(238, 241, 248); }
        f.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    }

    public static TableLayoutPanel Column(Form f)
    {
        var t = new TableLayoutPanel { ColumnCount = 1, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(22, 18, 22, 16) };
        f.Controls.Add(t);
        return t;
    }

    public static Label Text(string s) { return new Label { Text = s, AutoSize = true, MaximumSize = new Size(Wide, 0), Margin = new Padding(3, 4, 3, 12) }; }

    public static Label Title(string s)
    {
        var l = Text(s);
        l.Font = new Font("Yu Gothic UI", 17f, FontStyle.Bold);
        return l;
    }

    public static Control Right(params Control[] items)
    {
        var p = new FlowLayoutPanel { FlowDirection = FlowDirection.LeftToRight, AutoSize = true, Anchor = AnchorStyles.Right, Margin = new Padding(3, 12, 3, 3) };
        p.Controls.AddRange(items);
        return p;
    }
}

// ショートカットを作る Windows の部品。日本語の名前でも、どの言語の Windows でも作れる
static class Shortcut
{
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class ShellLink { }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int max, IntPtr data, uint flags);
        void GetIDList(out IntPtr idl);
        void SetIDList(IntPtr idl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int max);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int max);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int max);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out short key);
        void SetHotkey(short key);
        void GetShowCmd(out int cmd);
        void SetShowCmd(int cmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int max, out int icon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int icon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr hwnd, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
    }

    public static void Create(string link, string exe, string dir)
    {
        var s = (IShellLinkW)new ShellLink();
        s.SetPath(exe);
        s.SetWorkingDirectory(dir);
        s.SetIconLocation(exe, 0);
        ((System.Runtime.InteropServices.ComTypes.IPersistFile)s).Save(link, true);
    }
}
