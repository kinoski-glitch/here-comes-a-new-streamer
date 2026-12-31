// 起動役: 黒い画面を出さずに本体(Node.js)を動かし、タスクバーの右下にアイコンを出す
// Windows に入っている C# の道具(.NET Framework 4.8 の csc)で作る。C# 5 までの書き方だけを使う
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("配信者現る！")]
[assembly: AssemblyProduct("配信者現る！")]
[assembly: AssemblyVersion(Names.Version)]

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        bool first;
        using (var mutex = new Mutex(true, Names.Mutex, out first))
        {
            if (!first)
            {
                // もう動いている。動いているほうに、パネルを開いてもらう
                EventWaitHandle ev;
                if (EventWaitHandle.TryOpenExisting(Names.OpenEvent, out ev)) using (ev) ev.Set();
                return 0;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (var tray = new Tray(DataDir(args), Array.IndexOf(args, "--no-open") >= 0)) Application.Run(tray);
            GC.KeepAlive(mutex);
        }
        return 0;
    }

    static string DataDir(string[] args)
    {
        int i = Array.IndexOf(args, "--data");
        return i >= 0 && i + 1 < args.Length ? args[i + 1] : Path.Combine(Names.HomeDir, "data");
    }
}

class Tray : ApplicationContext
{
    readonly string root = Path.GetDirectoryName(Application.ExecutablePath);
    readonly string dataDir;
    readonly bool noOpen;
    readonly NotifyIcon icon;
    readonly Control ui = new Control(); // ほかの流れから、画面の流れに戻るため
    readonly EventWaitHandle openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Names.OpenEvent);
    readonly EventWaitHandle quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Names.QuitEvent);
    readonly Queue<string> recent = new Queue<string>();
    Process node;
    string url;
    bool quitting, again, inUse, asking;

    public Tray(string dataDir, bool noOpen)
    {
        this.dataDir = dataDir;
        this.noOpen = noOpen;
        ui.CreateControl();
        IntPtr handle = ui.Handle;
        var menu = new ContextMenuStrip();
        menu.Items.Add("操作パネルを開く", null, delegate { Open(); });
        menu.Items.Add("スマホで操作する(QR コード)", null, delegate { Tell("phone"); });
        menu.Items.Add("設定と記録のフォルダを開く", null, delegate { Shell(dataDir); });
        menu.Items.Add("開き直す", null, delegate { Stop(true); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("終わる", null, delegate { Stop(false); });
        menu.Items[0].Font = new Font(menu.Font, FontStyle.Bold);
        icon = new NotifyIcon { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Text = Names.App, ContextMenuStrip = menu, Visible = true };
        icon.DoubleClick += delegate { Open(); };
        slow.Tick += delegate { TooSlow(); };
        ThreadPool.RegisterWaitForSingleObject(openEvent, delegate { OnUi(Open); }, null, -1, false);
        ThreadPool.RegisterWaitForSingleObject(quitEvent, delegate { OnUi(delegate { Stop(false); }); }, null, -1, false);
        Start(!noOpen);
    }

    void OnUi(Action a)
    {
        try { ui.BeginInvoke(a); } catch (InvalidOperationException) { }
    }

    static void Shell(string target)
    {
        try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); } catch (Exception) { }
    }

    void Open()
    {
        if (url != null) Shell(url);
    }

    void Start(bool open)
    {
        quitting = again = inUse = false;
        url = null;
        recent.Clear();
        Directory.CreateDirectory(dataDir);
        var info = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe"), "\"" + Path.Combine(root, "app", "src", "main.js") + "\" --tray" + (open ? "" : " --no-open") + " --data \"" + dataDir.TrimEnd('\\') + "\"")
        {
            WorkingDirectory = dataDir, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
        };
        info.EnvironmentVariables.Remove("NODE_OPTIONS"); // ほかの道具のための設定で、動かなくならないように
        node = new Process { StartInfo = info, EnableRaisingEvents = true };
        var mine = node;
        node.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) OnUi(delegate { if (mine == node) Line(e.Data); }); };
        node.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) OnUi(delegate { if (mine == node) Line(e.Data); }); };
        node.Exited += delegate { mine.WaitForExit(); OnUi(delegate { if (mine == node) Ended(); }); };
        try
        {
            node.Start();
            node.BeginOutputReadLine();
            node.BeginErrorReadLine();
        }
        catch (Exception e)
        {
            node = null;
            MessageBox.Show("起動できませんでした。もう一度インストールしてください。\n\n" + e.Message, Names.App, MessageBoxButtons.OK, MessageBoxIcon.Error);
            OnUi(Leave);
        }
    }

    void Line(string line)
    {
        if (line.StartsWith("@ready "))
        {
            url = line.Substring(7).Trim();
            if (!noOpen) icon.ShowBalloonTip(5000, Names.App, "動いています。終わるときは、このアイコンを右クリックして「終わる」を選びます。", ToolTipIcon.None);
        }
        else if (line == "@inuse") inUse = true;
        else if (line == "@busy") Ask();
        else if (line.StartsWith("@phone ")) Phone(line.Substring(7)); // 合言葉が入っているので、記録(recent)に残さない
        else
        {
            recent.Enqueue(line);
            if (recent.Count > 60) recent.Dequeue();
        }
    }

    PhoneWindow phone;

    void Tell(string word)
    {
        if (node == null || url == null) return; // まだ起動の途中
        try
        {
            node.StandardInput.WriteLine(word);
            node.StandardInput.Flush();
        }
        catch (Exception) { }
    }

    // スマホ用の QR コード。word: off(スマホの設定がオフ) / none(アドレスがない) / opened(スマホで開けた) / qr <配信中か> <模様>
    void Phone(string word)
    {
        if (word == "off")
        {
            var r = MessageBox.Show("同じ Wi-Fi のスマホから、このツールを操作できるようにしますか？\n\nあとから「連携」→「スマホから操作」で、いつでもオフにできます。\nWindows から「許可しますか」と聞かれたら、プライベート ネットワークを許可してください。", Names.App, MessageBoxButtons.YesNo, MessageBoxIcon.Question);
            if (r == DialogResult.Yes) Tell("phone on");
        }
        else if (word == "none") MessageBox.Show("この PC のアドレスが見つかりません。Wi-Fi か LAN につながっているか、確かめてください。", Names.App, MessageBoxButtons.OK, MessageBoxIcon.Information);
        else if (word == "opened")
        {
            if (phone != null) phone.Opened();
        }
        else if (word.StartsWith("qr "))
        {
            if (phone != null) phone.Close();
            var mine = new PhoneWindow(word.Substring(5).Split('/'));
            // 配信に写らないようにできなかったときだけ、聞いてから出す
            if (!mine.Hidden && word[3] == '1' && MessageBox.Show("いま配信中です。この画面が、配信に映っていませんか？\nQR コードが映ると、見た人がこのツールを操作できるおそれがあります。\n\n映っていないので出しますか？", Names.App, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            {
                mine.Dispose();
                return;
            }
            phone = mine;
            mine.FormClosed += delegate { if (phone == mine) phone = null; };
            mine.Show();
        }
    }

    void Stop(bool restart)
    {
        if (node == null) { Leave(); return; }
        if (asking) return;
        again = restart;
        Send("stop");
    }

    void Send(string word)
    {
        try
        {
            if (word == "stop!") quitting = true;
            node.StandardInput.WriteLine(word);
            node.StandardInput.Flush();
            stopAsked = true;
            slow.Stop();
            slow.Start();
        }
        catch (Exception) { }
    }

    // 終わる合図のあと、いつまでも終わらないとき
    void TooSlow()
    {
        slow.Stop();
        if (node != null && stopAsked) try { node.Kill(); } catch (Exception) { }
    }

    bool stopAsked;
    readonly System.Windows.Forms.Timer slow = new System.Windows.Forms.Timer { Interval = 30000 };

    void Ask()
    {
        stopAsked = false;
        slow.Stop();
        asking = true;
        var answer = MessageBox.Show("配信中か、録画中です。終わると、このツールからの操作・読み上げ・かんたん配信が止まります。\n\n終わりますか？", Names.App, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
        asking = false;
        if (answer == DialogResult.Yes) Send("stop!");
        else again = false;
    }

    void Ended()
    {
        slow.Stop();
        if (phone != null) phone.Close();
        int code = node.ExitCode;
        node.Dispose();
        node = null;
        bool asked = stopAsked || quitting;
        stopAsked = false;
        if (asked && again) { Start(false); return; }
        if (asked) { Leave(); return; }
        if (inUse)
        {
            MessageBox.Show("もう1つ、別の場所から起動しているようです。そちらを終わらせてから、もう一度開いてください。", Names.App, MessageBoxButtons.OK, MessageBoxIcon.Information);
            Leave();
            return;
        }
        string note = Path.Combine(dataDir, "last-error.txt");
        try { File.WriteAllLines(note, recent, new UTF8Encoding(true)); } catch (Exception) { }
        var r = MessageBox.Show("止まってしまいました(番号 " + code + ")。もう一度起動しますか？\n\n直前の記録は、「設定と記録のフォルダ」の last-error.txt にあります。", Names.App, MessageBoxButtons.YesNo, MessageBoxIcon.Error);
        if (r == DialogResult.Yes) Start(true);
        else Leave();
    }

    void Leave()
    {
        icon.Visible = false;
        ExitThread();
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            icon.Dispose();
            if (node != null) try { node.StandardInput.Close(); } catch (Exception) { }
        }
        base.Dispose(disposing);
    }
}

// スマホ用の QR コードの小さな窓。右下に、いちばん手前で出す。ゲームからは操作を奪わない
class PhoneWindow : Form
{
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr window, uint affinity);
    const uint ExcludeFromCapture = 0x11; // 画面の取りこみに写さない(Windows 10 の 2004 から)

    readonly string[] rows;
    readonly Label title = new Label(), hint = new Label();
    readonly System.Windows.Forms.Timer life = new System.Windows.Forms.Timer { Interval = 120000 };
    readonly int unit, top;
    bool opened;

    public bool Hidden { get; private set; } // 取りこみに写らないようにできたか

    public PhoneWindow(string[] rows)
    {
        this.rows = rows;
        float scale;
        using (var g = CreateGraphics()) scale = g.DpiX / 96f;
        Func<int, int> px = delegate(int n) { return (int)Math.Round(n * scale); };
        AutoScaleMode = AutoScaleMode.None;
        Text = Names.App;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = MinimizeBox = false;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.White;
        ForeColor = Color.FromArgb(20, 24, 40);
        DoubleBuffered = true;
        int width = px(340);
        unit = Math.Max(2, px(270) / rows.Length); // まわりの余白は、窓の白い所でとる
        top = px(56);
        title.SetBounds(px(16), px(12), width - px(32), px(36));
        title.Font = new Font("Yu Gothic UI", 11f, FontStyle.Bold);
        title.TextAlign = ContentAlignment.MiddleCenter;
        title.Text = "スマホのカメラで読み取ってください";
        hint.SetBounds(px(16), top + unit * rows.Length + px(22), width - px(32), px(82));
        hint.Font = new Font("Yu Gothic UI", 9f);
        hint.Text = "PC と同じ Wi-Fi につないだスマホで開けます。\n人には見せないでください(見た人が操作できます)。\n2分たつと消えます。" + (HideFromCapture() ? "この窓は配信や録画に写りません。" : "");
        ClientSize = new Size(width, hint.Bottom + px(8));
        Controls.Add(title);
        Controls.Add(hint);
        var area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - Width - px(12), area.Bottom - Height - px(12));
        life.Tick += delegate { Close(); };
        life.Start();
    }

    bool HideFromCapture()
    {
        try { return Hidden = SetWindowDisplayAffinity(Handle, ExcludeFromCapture); } catch (EntryPointNotFoundException) { return false; }
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    public void Opened()
    {
        opened = true;
        title.Text = "○ スマホで開けました";
        hint.Visible = false;
        int bottom = Bottom;
        ClientSize = new Size(ClientSize.Width, title.Bottom + title.Top);
        Top = bottom - Height;
        Invalidate();
        life.Stop();
        life.Interval = 2500;
        life.Start();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        if (opened) return;
        int left = (ClientSize.Width - unit * rows.Length) / 2;
        for (int y = 0; y < rows.Length; y++)
            for (int x = 0; x < rows[y].Length; x++)
                if (rows[y][x] == '1') e.Graphics.FillRectangle(Brushes.Black, left + x * unit, top + y * unit, unit, unit);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) life.Dispose();
        base.Dispose(disposing);
    }
}
