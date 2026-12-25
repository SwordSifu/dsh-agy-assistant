# Read-only diagnostics. Never execute an unknown binary or edit the allowlist.
$ErrorActionPreference = 'Stop'
$file = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Antigravity CLI not found in the standard installation directory.' }
$before = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
$signature = Get-AuthenticodeSignature -LiteralPath $file
$after = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
if ($before -cne $after) { throw 'CLI changed during inspection.' }
$builds = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'builds.json') -Raw | ConvertFrom-Json
$match = @($builds | Where-Object { $_.platform -ceq 'win32' -and $_.arch -ceq 'x64' -and $_.sha256 -ceq $after })
$publisher = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
Write-Output "SHA256: $after"
Write-Output "Authenticode: $($signature.Status); publisher: $publisher"
if ($signature.Status -ne 'Valid' -or $publisher -cne 'Google LLC') { throw 'Google signature verification failed.' }
if ($match.Count -ne 1) { throw 'Not in packaged verified builds. Check /agy-compat in a local full-access main session; do not edit the manifest.' }
Write-Output "Recognized Windows x64 build: $($match[0].version)"
