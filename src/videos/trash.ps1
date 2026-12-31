# Windows のごみ箱に入れる。場所は環境変数(HUB_PATH)で受け取り、命令の文には混ぜない。
# HUB_DO が put なら入れる。それ以外は、そのドライブのごみ箱の大きさと、いま入っている量を答えるだけ。
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
Add-Type -Namespace Hub -Name Bin -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct FileOp { public IntPtr hwnd; public uint func; public string from; public string to; public ushort flags; public bool aborted; public IntPtr map; public string title; }
[DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int SHFileOperationW(ref FileOp op);
[StructLayout(LayoutKind.Sequential)] public struct Info { public uint size; public long bytes; public long items; }
[DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int SHQueryRecycleBinW(string root, ref Info info);
'@
$path = $env:HUB_PATH
if ($env:HUB_DO -eq 'put') {
  $op = New-Object Hub.Bin+FileOp
  $op.func = 3
  $op.from = "$path`0`0"
  # ごみ箱へ(0x40)・確かめない(0x10)・画面を出さない(0x4・0x400)。ただし、入らずに完全に消えるときは、Windows に確かめさせる(0x4000)
  $op.flags = 0x40 -bor 0x10 -bor 0x4 -bor 0x400 -bor 0x4000
  $code = [Hub.Bin]::SHFileOperationW([ref]$op)
  @{ code = $code; aborted = $op.aborted; left = (Test-Path -LiteralPath $path) } | ConvertTo-Json -Compress
  exit 0
}
$root = [IO.Path]::GetPathRoot($path)
$info = New-Object Hub.Bin+Info
$info.size = [Runtime.InteropServices.Marshal]::SizeOf($info)
$used = $null
if ([Hub.Bin]::SHQueryRecycleBinW($root, [ref]$info) -eq 0) { $used = $info.bytes }
# ごみ箱の決まりは、ドライブごとにレジストリにある。会社などの決まり(Policies)で、使わないことになっていることもある
$max = $null; $off = $false
$volume = (& "$env:SystemRoot\System32\mountvol.exe" $root /L | Out-String).Trim()
if ($volume -match '(\{[0-9a-fA-F-]+\})') {
  $key = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$($Matches[1])" -ErrorAction SilentlyContinue
  if ($key) { $max = [long]$key.MaxCapacity * 1MB; $off = $key.NukeOnDelete -eq 1 }
}
foreach ($hive in 'HKCU:', 'HKLM:') {
  $p = Get-ItemProperty -LiteralPath "$hive\Software\Microsoft\Windows\CurrentVersion\Policies\Explorer" -ErrorAction SilentlyContinue
  if ($p.NoRecycleFiles -eq 1) { $off = $true }
}
@{ max = $max; used = $used; off = $off } | ConvertTo-Json -Compress
