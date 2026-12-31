# できたインストーラーを、まっさらな Windows で本当に入れて確かめる(GitHub の自動の確かめ用)。
# 自分の PC では動かさない(本物の場所に入れて、最後に消すため)
# -Old は、わざと古い版で作ったもの(build.mjs --as 0.0.1)。これを使ったあとに、新しくできるかを見る
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Old)
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'GitHub の自動の確かめでだけ動かしてください' }
$app = '配信者現る！'
$dir = "$env:LOCALAPPDATA\Programs\HereComesANewStreamer"
$data = "$env:LOCALAPPDATA\HereComesANewStreamer\data"
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) "$app.lnk"
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) "$app.lnk"
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\HereComesANewStreamer'

function Check($name, $ok) { if ($ok) { "○ $name" } else { throw "× $name" } }
function Wait-Until($name, [scriptblock]$test) {
  foreach ($i in 1..120) { if (& $test) { return "○ $name" }; Start-Sleep -Milliseconds 250 }
  if (Test-Path "$data\last-error.txt") { Get-Content "$data\last-error.txt" | Write-Host }
  throw "× $name"
}

# Node.js が PATH にない PC と同じにする
$env:PATH = "$env:WINDIR\System32;$env:WINDIR;$env:WINDIR\System32\WindowsPowerShell\v1.0"
function Get-Hub($path) { Invoke-RestMethod "http://127.0.0.1:8910$path" -Headers @{ 'X-Hub-Token' = $script:token } }
function Open-Hub {
  Start-Process "$dir\HereComesANewStreamer.exe" -ArgumentList '--no-open'
  Wait-Until '操作パネルが開く' { try { $script:page = Invoke-WebRequest 'http://127.0.0.1:8910/panel/' -TimeoutSec 2; $true } catch { $false } }
  $script:token = [regex]::Match($script:page.Content, 'name="hub-token" content="([^"]+)"').Groups[1].Value
}

$p = Start-Process $Old -ArgumentList '/quiet' -PassThru -Wait
Check '入れる' ($p.ExitCode -eq 0)
Check 'スタートメニュー' (Test-Path -LiteralPath $menu)
Check 'デスクトップ' (Test-Path -LiteralPath $desktop)
Check '「インストールされているアプリ」の一覧' ((Get-ItemProperty $key).DisplayName -eq $app)
Check 'Node.js の利用条件の文' (Test-Path "$dir\licenses\Node.js.txt")

Open-Hub
Check '名前' ($page.Content.Contains("<title>$app</title>"))
$state = Get-Hub '/api/guide'
Check 'はじめの案内: ブラウザが見つかる' $state.software.studio
Check 'はじめの案内: ffmpeg はまだない' (-not $state.ffmpeg.ok)
Check '設定の置き場所' (Test-Path "$data\settings.json")

# 使った跡を付けてから、動いている上へ新しい版を入れる
Check '古い版で動いている' ((Get-Hub '/api/state').state.version -eq '0.0.1')
$body = [Text.Encoding]::UTF8.GetBytes((@{ patch = @{ stream = @{ title = '更新しても残る題名' } } } | ConvertTo-Json -Depth 5))
Invoke-RestMethod 'http://127.0.0.1:8910/api/settings' -Method Post -Body $body -ContentType 'application/json' -Headers @{ 'X-Hub-Token' = $token } | Out-Null
$secrets = (Get-FileHash "$data\secrets.json").Hash
New-Item "$data\matches" -ItemType Directory -Force | Out-Null
Set-Content "$data\matches\check.txt" '記録' -Encoding utf8
Set-Content "$dir\app\src\gone.js" '// 新しい版にはないファイル' -Encoding utf8
Remove-Item -LiteralPath $desktop
$p = Start-Process $Setup -ArgumentList '/quiet', '/nodesktop' -PassThru -Wait
Check '動いている上から、新しくする' ($p.ExitCode -eq 0)
Wait-Until '前のものは終わっている' { -not (Get-Process HereComesANewStreamer -ErrorAction SilentlyContinue) }

Check '前の版だけにあったファイルは残らない' (-not (Test-Path "$dir\app\src\gone.js"))
Check '消したアイコンを戻さない' (-not (Test-Path -LiteralPath $desktop))
Open-Hub
$state = Get-Hub '/api/state'
$now = [Diagnostics.FileVersionInfo]::GetVersionInfo($Setup).FileVersion -replace '\.0$'
Check "新しい版($now)で動いている" ($state.state.version -eq $now -and (Get-ItemProperty $key).DisplayVersion -eq $now)
Check '設定が残る' ($state.settings.stream.title -eq '更新しても残る題名')
Check '鍵が残る' ((Get-FileHash "$data\secrets.json").Hash -eq $secrets)
Check '記録が残る' (Test-Path "$data\matches\check.txt")
Check '前の設定の控えがある' (@(Get-ChildItem "$data\backups\settings-0.0.1-*.json").Count -eq 1)

# かんたん配信で、本当に録画できるか。ここの Windows にはグラフィックボードもマイクもない。動く窓を1つ出して、それを映す
function Send-Hub($path, $body) { Invoke-RestMethod "http://127.0.0.1:8910$path" -Method Post -Body ([Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 5))) -ContentType 'application/json' -Headers @{ 'X-Hub-Token' = $script:token } }
$rec = "$env:RUNNER_TEMP\rec"
$show = "$env:RUNNER_TEMP\show.ps1"
Set-Content $show @'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$f = New-Object Windows.Forms.Form -Property @{ Text = 'hub-check-window'; Width = 960; Height = 600 }
$t = New-Object Windows.Forms.Timer -Property @{ Interval = 30 }
$script:n = 0
$t.Add_Tick({ $script:n = ($script:n + 5) % 255; $f.BackColor = [Drawing.Color]::FromArgb($script:n, 90, 255 - $script:n) })
$t.Start()
[void]$f.ShowDialog()
'@
$window = Start-Process powershell.exe -ArgumentList '-NoProfile', '-WindowStyle', 'Hidden', '-File', $show -PassThru
Send-Hub '/api/settings' @{ patch = @{ guide = @{ done = $true; use = 'record' }; broadcast = @{ software = 'studio' }; studio = @{ micDevice = 'none'; quality = '720p30'; recordDir = $rec } } } | Out-Null
Wait-Until '映す窓が一覧に出る' { $list = Get-Hub '/api/studio/windows'; $script:target = $list | Where-Object { $_.title -eq 'hub-check-window' } | Select-Object -First 1; [bool]$script:target }
Send-Hub '/api/studio/open' @{ pid = $target.pid } | Out-Null
try {
  Wait-Until '配信の画面の準備ができる' { (Get-Hub '/api/studio/state').ready }
  Send-Hub '/api/studio/record' @{ on = $true } | Out-Null
  Start-Sleep 8
  $now = Get-Hub '/api/studio/state'
  "圧縮: $($now.way) / 追いついていない: $($now.heavy) / 窓: $($now.page.video)"
  $saved = (Send-Hub '/api/studio/record' @{ on = $false }).saved
} finally {
  (Get-Hub '/api/report').text | Write-Host
}
Check 'GPU のない Windows で、窓を映して録画できる' ($now.page.video -and $saved -and (Get-Item -LiteralPath $saved).Length -gt 100000)
$probe = & "$env:ProgramData\chocolatey\bin\ffprobe.exe" -v error -count_packets -show_entries stream=codec_name,nb_read_packets -of csv=p=0 $saved
"録画の中身: $($probe -join ' / ')"
$frames = [int](($probe | Where-Object { $_ -like 'h264*' }) -split ',')[1]
Check '録画に、映像と音の両方が入っている' ($frames -gt 60 -and ($probe -match '^aac').Count -eq 1)
Check '記録がファイルに残る' (@(Get-ChildItem "$data\logs\*.log").Count -ge 1)
Stop-Process -Id $window.Id -Force -ErrorAction SilentlyContinue

Start-Process "$dir\Uninstall.exe" -ArgumentList '/quiet' -Wait
Wait-Until '消す' { -not (Test-Path $dir) }
Wait-Until 'ショートカットと一覧も消える' { -not (Test-Path -LiteralPath $menu) -and -not (Test-Path -LiteralPath $desktop) -and -not (Test-Path $key) }
Check '設定は残る' (Test-Path "$data\settings.json")
