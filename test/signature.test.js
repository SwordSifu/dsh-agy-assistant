import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { verifyPublisher } from '../signature.js'

const file = join(process.env.LOCALAPPDATA ?? '.', 'agy', 'bin', 'agy.exe')
const hash = 'a'.repeat(64)
const windows = process.platform === 'win32' && process.arch === 'x64'

test('reject arbitrary paths, malformed digest and already cancelled requests', async () => {
  await assert.rejects(verifyPublisher(file + ';exit 0', hash), /参数/)
  await assert.rejects(verifyPublisher(file, hash + '\n'), /参数/)
  await assert.rejects(verifyPublisher(file, hash, AbortSignal.abort()), { name: 'AbortError' })
})

test('publisher probe fails closed and invokes only a fixed system script', { skip: !windows }, async t => {
  let stat = { isFile: () => true, nlink: 1n, ino: 1n }
  t.mock.method(fs, 'lstat', async () => stat)
  const ok = { stdout: hash, stderr: '' }
  let probe = async () => ok
  const original = childProcess.execFile
  childProcess.execFile = Object.assign(() => assert.fail(), {
    [promisify.custom]: (...args) => probe(...args),
  })
  t.after(() => { childProcess.execFile = original })
  const controller = new AbortController()
  const run = () => verifyPublisher(file, hash, controller.signal)
  let invocation
  probe = async (...args) => { invocation = args; return ok }
  assert.equal(await run(), true)
  const [exe, argv, opts] = invocation
  assert.equal(exe, join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
  assert.deepEqual(argv.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'])
  assert.ok(!argv.at(-1).includes(file) && !argv.at(-1).includes(hash))
  assert.equal(opts.signal, controller.signal)
  assert.ok(opts.timeout > 0 && opts.timeout <= 15000 && opts.maxBuffer <= 1024)
  for (const result of [{ ...ok, stderr: 'warning' }, { ...ok, stdout: hash + '\n' }, { ...ok, stdout: 'b'.repeat(64) }]) {
    probe = async () => result
    await assert.rejects(run(), /核验失败/)
  }
  probe = async () => { throw Error('timeout: sensitive details') }
  await assert.rejects(run(), e => /核验失败/.test(e.message) && !e.message.includes('sensitive'))
  probe = async () => ok
  stat.nlink = 2n
  await assert.rejects(run(), /核验失败/)
  stat.nlink = 1n
  probe = async () => { stat.ino++; return ok }
  await assert.rejects(run(), /核验失败/)
  probe = async () => { controller.abort(); return ok }
  await assert.rejects(run(), { name: 'AbortError' })
})

// Explicit opt-in: the normal test suite need not have the CLI installed.
test('local Authenticode check without executing agy', { skip: !windows || !process.env.AGY_TEST_SHA256 }, async () => {
  assert.equal(await verifyPublisher(file, process.env.AGY_TEST_SHA256, new AbortController().signal), true)
  await assert.rejects(verifyPublisher(file, hash), /核验失败/)
  await assert.rejects(verifyPublisher(file, hash, AbortSignal.timeout(100)), { name: 'TimeoutError' })
})
