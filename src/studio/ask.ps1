# 「配信の画面」を × で閉じたすぐあとに出す、小さな窓。
# 右のボタン(Action)が押されたら 10、それ以外(左のボタン・×・時間切れ)は 0 で終わる。
param([string]$Title, [string]$Text, [string]$Close, [string]$Action, [int]$Seconds = 30)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Hub -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'
[void][Hub.Win]::SetProcessDPIAware()
[Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object Windows.Forms.Form
$form.AutoScaleDimensions = New-Object Drawing.SizeF 96, 96
$form.AutoScaleMode = 'Dpi'
$form.SuspendLayout()
$form.Text = $Title
$form.ClientSize = New-Object Drawing.Size 440, 150
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.BackColor = [Drawing.Color]::FromArgb(24, 27, 38)
$form.ForeColor = [Drawing.Color]::White
$form.Font = New-Object Drawing.Font 'Yu Gothic UI', 11

$label = New-Object Windows.Forms.Label
$label.Text = $Text
$label.SetBounds(20, 14, 400, 66)
$label.TextAlign = 'MiddleLeft'
$form.Controls.Add($label)

function Add-Choice($text, $left, $color, $fore) {
  $b = New-Object Windows.Forms.Button
  $b.Text = $text
  $b.SetBounds($left, 92, 194, 40)
  $b.FlatStyle = 'Flat'
  $b.BackColor = $color
  $b.ForeColor = $fore
  $b.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(120, 130, 160)
  $form.Controls.Add($b)
  $b
}
$script:code = 0
$stay = Add-Choice $Close 20 ([Drawing.Color]::FromArgb(86, 200, 240)) ([Drawing.Color]::Black)
$act = Add-Choice $Action 226 ([Drawing.Color]::FromArgb(44, 49, 68)) ([Drawing.Color]::White)
$stay.Add_Click({ $form.Close() })
$act.Add_Click({ $script:code = 10; $form.Close() })
$form.AcceptButton = $stay
$form.CancelButton = $stay

$timer = New-Object Windows.Forms.Timer
$timer.Interval = $Seconds * 1000
$timer.Add_Tick({ $form.Close() })
# 黒い画面を隠して始めると、初めの1つの窓も隠される。もう一度出すと見える
$form.Add_Shown({ $timer.Start(); [void][Hub.Win]::ShowWindow($form.Handle, 5); [void][Hub.Win]::SetForegroundWindow($form.Handle); [void]$stay.Focus() })
$form.ResumeLayout($false)
[void]$form.ShowDialog()
exit $script:code
