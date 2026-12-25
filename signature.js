import childProcess from 'node:child_process'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

// Static command only. Resolve the known folder independently of LOCALAPPDATA.
// Keep a read-only, non-delete-sharing handle open across both hashes and WinTrust.
const check = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$file = [IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'), 'agy\bin\agy.exe')
if ($file -cne $env:AGY_FILE) { exit 1 }
function CheckPath {
  for ($p = $file; $p; $p = [IO.Path]::GetDirectoryName($p)) {
    if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
  }
}
CheckPath
$stream = [IO.File]::Open($file, 'Open', 'Read', 'Read')
try {
  $reader = [IO.BinaryReader]::new($stream)
  if ($reader.ReadUInt16() -ne 0x5a4d) { exit 1 }
  $stream.Position = 60
  $stream.Position = $reader.ReadUInt32()
  if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) { exit 1 }
  $stream.Position += 18
  if ($reader.ReadUInt16() -ne 0x20b) { exit 1 }
  $hash = [Security.Cryptography.SHA256]::Create()
  function Digest {
    $stream.Position = 0
    [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
  }
  $before = Digest
  Import-Module ($PSHOME + '\Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
  $sig = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $file
  if ($sig.Status -ne 'Valid' -or $sig.SignatureType -ne 'Authenticode' -or
      $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'Google LLC' -or
      $sig.SignerCertificate.Subject -cnotmatch '^CN=Google LLC, O=Google LLC, ') { exit 1 }
  CheckPath
  if ((Digest) -cne $before) { exit 1 }
  [Console]::Write($before)
} finally { $stream.Dispose() }
`

async function identity(file) {
  const stat = await fs.lstat(file, { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n) throw Error('link')
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
}

export async function verifyPublisher(file, sha256, signal) {
  signal?.throwIfAborted()
  const { LOCALAPPDATA, SystemRoot } = process.env
  if (process.platform !== 'win32' || process.arch !== 'x64' || !/^[a-z]:\\Windows$/i.test(SystemRoot) ||
      !/^[a-z]:\\[^:]+$/i.test(LOCALAPPDATA) || file !== join(LOCALAPPDATA, 'agy', 'bin', 'agy.exe') ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw Error('agy 签名核验参数无效。')
  const system = join(SystemRoot, 'System32')
  const ps = join(system, 'WindowsPowerShell', 'v1.0')
  try {
    const before = await identity(file)
    signal?.throwIfAborted()
    const { stdout, stderr } = await promisify(childProcess.execFile)(join(ps, 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', check], {
        signal, timeout: 15000, maxBuffer: 1024, windowsHide: true, cwd: system,
        env: { SystemRoot, WINDIR: SystemRoot, PATH: system, PSModulePath: join(ps, 'Modules'), AGY_FILE: file },
      })
    if (stderr !== '' || stdout !== sha256 || before !== await identity(file)) throw Error('mismatch')
    signal?.throwIfAborted()
    return true
  } catch {
    signal?.throwIfAborted()
    throw Error('agy 的 Windows x64、Google LLC 签名或摘要核验失败，已停止。')
  }
}
