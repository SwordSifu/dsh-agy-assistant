param([ValidateSet('host','probe','smoke')][string]$Mode='host')
$ErrorActionPreference='Stop'
$p=[Diagnostics.ProcessStartInfo]::new($env:DSH_NODE_EXECUTABLE)
$p.UseShellExecute=$false
$p.RedirectStandardOutput=$true
$p.RedirectStandardError=$true
$p.StandardOutputEncoding=[Text.Encoding]::UTF8
$p.StandardErrorEncoding=[Text.Encoding]::UTF8
$p.Environment['ELECTRON_RUN_AS_NODE']='1'
$p.ArgumentList.Add((Join-Path $PSScriptRoot 'desktop.mjs'))
$p.ArgumentList.Add($Mode)
$proc=[Diagnostics.Process]::Start($p)
$o=$proc.StandardOutput.ReadToEndAsync(); $e=$proc.StandardError.ReadToEndAsync()
if (!$proc.WaitForExit(150000)) { $proc.Kill($true); throw 'Timeout' }
$o.Result; $e.Result; exit $proc.ExitCode
