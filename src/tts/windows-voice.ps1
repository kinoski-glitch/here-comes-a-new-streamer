# Windows に入っている声で文を読む。1行に1つの JSON を受けとり、1行の JSON で返す
# {"id":1,"do":"voices"} / {"id":2,"do":"speak","voice":"名前","rate":1.1,"volume":1,"text":"..."}
$ErrorActionPreference = 'Stop'
$in = New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false))
$out = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false))
$out.AutoFlush = $true
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
[void][Windows.Media.SpeechSynthesis.SpeechSynthesisStream, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$asTask = ([WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$toTask = $asTask.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$all = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
while ($null -ne ($line = $in.ReadLine())) {
  if (-not $line.Trim()) { continue }
  $id = 0
  try {
    $q = $line | ConvertFrom-Json
    $id = $q.id
    if ($q.do -eq 'voices') {
      $r = @{ id = $id; voices = @($all | ForEach-Object { @{ name = $_.DisplayName; lang = $_.Language } }) }
    } else {
      $v = $all | Where-Object { $_.DisplayName -eq $q.voice } | Select-Object -First 1
      if (-not $v) { $v = $all | Where-Object { $_.Language -like 'ja*' } | Select-Object -First 1 }
      if (-not $v) { throw 'no-japanese-voice' }
      $synth.Voice = $v
      $synth.Options.SpeakingRate = [double]$q.rate
      $synth.Options.AudioVolume = [double]$q.volume
      $task = $toTask.Invoke($null, @($synth.SynthesizeTextToStreamAsync([string]$q.text)))
      if (-not $task.Wait(15000)) { throw 'timeout' }
      $s = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($task.Result)
      $m = New-Object IO.MemoryStream
      $s.CopyTo($m)
      $s.Dispose()
      $r = @{ id = $id; wav = [Convert]::ToBase64String($m.ToArray()) }
    }
  } catch {
    $e = $_.Exception
    while ($e.InnerException) { $e = $e.InnerException }
    $r = @{ id = $id; error = $e.Message }
  }
  $out.WriteLine(($r | ConvertTo-Json -Compress -Depth 4))
}
