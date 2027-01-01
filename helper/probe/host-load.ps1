# Runs a 3D page, the relay and a made-up group call together, and reads the relay's processor use.
# helper\probe\host-load.ps1 [-Call] [-Scene] [-Share simulcast|single] [-Seconds 40]
param([switch]$Call, [switch]$Scene, [string]$Share, [int]$Seconds = 40)
$root = Resolve-Path "$PSScriptRoot\..\.."
$electron = "$root\node_modules\electron\dist\electron.exe"; $page = "$root\helper\probe\encode.cjs"; $probe = "$root\helper\bin\probe.exe"
$out = Join-Path ([IO.Path]::GetTempPath()) "tincan-load-$PID"; $null = New-Item -ItemType Directory $out
$jobs = @()
function Start-Part($name, $file, $arguments) { Start-Process $file $arguments -PassThru -NoNewWindow -RedirectStandardOutput "$out\$name.txt" -RedirectStandardError "$out\$name.err" }
$relay = Start-Part 'relay' $probe @('relay'); Start-Sleep 1
if ($Call) { $jobs += Start-Part 'load' $probe @('load', '--viewers', '5', '--full', '--seconds', $Seconds) }
if ($Share) { $jobs += Start-Part 'share' $electron @("`"$page`"", $Share, ($Seconds - 8), 'H265') }
if ($Scene) { $jobs += Start-Part 'scene' $electron @("`"$page`"", 'scene', ($Seconds - 6)) }
Start-Sleep 6
$before = (Get-Process -Id $relay.Id).TotalProcessorTime.TotalSeconds; $clock = [Diagnostics.Stopwatch]::StartNew()
$gpu = & nvidia-smi dmon -s u -c ($Seconds - 12) | Where-Object { $_ -notmatch '#' } | ForEach-Object { $f = -split $_; [pscustomobject]@{ Draw = [int]$f[1]; Encode = [int]$f[3] } }
$used = (Get-Process -Id $relay.Id).TotalProcessorTime.TotalSeconds - $before; $passed = $clock.Elapsed.TotalSeconds
$null = $jobs | Wait-Process -Timeout 40 -PassThru -ErrorAction SilentlyContinue
"relay: {0:N1}% of all cores ({1:N2} of one core)" -f (100 * $used / $passed / [Environment]::ProcessorCount), ($used / $passed)
"graphics card: {0:N0}% busy, encoder {1:N0}%" -f ($gpu | Measure-Object Draw -Average).Average, ($gpu | Measure-Object Encode -Average).Average
foreach ($name in 'load', 'share', 'scene') { if (Test-Path "$out\$name.txt") { Get-Content "$out\$name.txt" | Where-Object { $_ } } }
Stop-Process -Id $relay.Id
Remove-Item -Recurse $out
