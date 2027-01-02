# いつものブラウザでページを開く。ゲーム(GamePid)が前にあったときは、開いたあとゲームを前に戻す。
param([string]$Url, [int]$GamePid = 0)
Add-Type -Namespace Hub -Name Front -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool on);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int n);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
'@
$game = [Hub.Front]::GetForegroundWindow()
$owner = [uint32]0
[void][Hub.Front]::GetWindowThreadProcessId($game, [ref]$owner)
Start-Process $Url
if (-not $GamePid -or $owner -ne $GamePid) { exit }

# ブラウザが前に出るのを待って、1回だけ戻す。出てこなければ、何もしない
for ($i = 0; $i -lt 50; $i++) {
  Start-Sleep -Milliseconds 200
  $front = [Hub.Front]::GetForegroundWindow()
  if ($front -eq [IntPtr]::Zero -or $front -eq $game) { continue }
  Start-Sleep -Milliseconds 300
  $front = [Hub.Front]::GetForegroundWindow()
  $them = [Hub.Front]::GetWindowThreadProcessId($front, [ref]$owner)
  $me = [Hub.Front]::GetCurrentThreadId()
  # 前にいる窓の仲間になると、窓を前に出すことが許される
  [void][Hub.Front]::AttachThreadInput($me, $them, $true)
  if ([Hub.Front]::IsIconic($game)) { [void][Hub.Front]::ShowWindowAsync($game, 9) }
  [void][Hub.Front]::SetForegroundWindow($game)
  [void][Hub.Front]::AttachThreadInput($me, $them, $false)
  exit
}
