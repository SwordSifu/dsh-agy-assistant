import test from 'node:test'
import assert from 'node:assert/strict'
import builds from '../builds.json' with { type: 'json' }
import { verifiedBuild } from '../cli.js'

test('each approved Windows CLI hash resolves to a unique tested version', () => {
  assert.ok(builds.length)
  for (const b of builds) {
    assert.match(b.version, /^\d+\.\d+\.\d+$/)
    assert.equal(verifiedBuild(b.sha256, 'win32', 'x64'), b.version)
  }
})

test('unknown hashes, malformed values and other platforms cannot select a build', () => {
  const { sha256 } = builds[0]
  for (const value of [undefined, null, '', '0'.repeat(64), sha256.slice(1), sha256+'0', [sha256]])
    assert.equal(verifiedBuild(value, 'win32', 'x64'), undefined)
  assert.equal(verifiedBuild(sha256, 'linux', 'x64'), undefined)
  assert.equal(verifiedBuild(sha256, 'win32', 'arm64'), undefined)
})
