import test from 'node:test'
import assert from 'node:assert/strict'
import { registerProvider } from '../provider.js'

const agent = { id: 'parent' }
const payload = { kind: 'review', material: 'private excerpt', difficulty: 'high' }
const fresh = () => new AbortController()

function setup(t, execute, onStart) {
  const state = { runs: [], notices: [], unregisters: 0 }
  const subagents = {
    registerProvider(provider) {
      state.provider = provider
      return () => { state.unregisters++ }
    },
    async startActivation(spec) {
      const { provider, delivery, ...request } = spec
      assert.equal(provider, state.provider.name)
      assert.equal(delivery, 'parent')
      assert.equal(request.parent, agent)
      assert.ok(!JSON.stringify(spec).includes(payload.material))
      const control = fresh()
      const resolved = { ...request, signal: control.signal, cwd: 'original project' }
      await assert.rejects(state.provider.start({ ...resolved, parent: { ...agent } }), /Unauthorized/)
      await assert.rejects(state.provider.start({ ...resolved, prompt: structuredClone(request.prompt) }), /Unauthorized/)
      const run = await state.provider.start(resolved)
      state.runs.push({ run, control, resolved })
      await onStart?.({ spec, resolved, run, provider: state.provider })
      const result = run.result.then(async terminal => {
        await run.dispose()
        state.notices.push(terminal)
        return terminal
      })
      return { childId: run.id, name: `agent-${state.runs.length}`, result, dispose: run.dispose }
    },
  }
  const api = registerProvider({ subagents }, execute)
  t.after(() => api.dispose())
  return { ...api, state }
}

test('only a live parent and a one-use prompt reference authorize a run; work waits for acceptance', async t => {
  const answer = Promise.withResolvers()
  const calls = []
  const { start, state, dispose } = setup(t, (...args) => { calls.push(args); return answer.promise }, async ({ resolved, provider }) => {
    await assert.rejects(provider.start(resolved), /Unauthorized/)
    assert.equal(calls.length, 0)
  })
  assert.equal(state.provider.inheritsParentContext, false)
  await assert.rejects(state.provider.start({ parent: agent, prompt: [{ type: 'text', text: 'Antigravity review' }] }), /Unauthorized/)
  const tool = fresh()
  const message = await start(agent, payload, tool.signal)
  assert.match(message, /agent-1/)
  assert.ok(!message.includes(payload.material))
  tool.abort()
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], agent)
  assert.deepEqual(calls[0][1], payload)
  assert.equal(calls[0][2].aborted, false)
  answer.resolve('analysis')
  const terminal = await state.runs[0].run.result
  assert.deepEqual(terminal, { stopReason: 'completed', output: [{ type: 'text', text: 'analysis' }] })
  await dispose()
  assert.deepEqual(state.notices, [terminal])
})

test('rollback can dispose before receipt; no dispatch, retry, sensitive error or replay', async t => {
  let calls = 0
  const { start, state } = setup(t, () => { calls++ }, async ({ run }) => {
    await run.dispose()
    throw new Error(payload.material)
  })
  await assert.rejects(start(agent, payload, fresh().signal), /could not start the subagent/)
  const { resolved, run } = state.runs[0]
  assert.equal((await run.result).stopReason, 'aborted')
  await assert.rejects(state.provider.start(resolved), /Unauthorized/)
  assert.equal(calls, 0)
})

test('interrupt and unload independently cancel accepted children and join asynchronous cleanup', async t => {
  const cleanup = Promise.withResolvers()
  const signals = []
  const { start, state, dispose } = setup(t, async (_, __, signal) => {
    signals.push(signal)
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    await cleanup.promise
    return 'late answer'
  })
  await Promise.all(['review', 'delegate'].map(kind => start(agent, { ...payload, kind }, fresh().signal)))
  assert.notEqual(state.runs[0].run.id, state.runs[1].run.id)
  state.runs[0].control.abort()
  assert.deepEqual(signals.map(s => s.aborted), [true, false])
  const done = dispose()
  assert.equal(done, dispose())
  assert.equal(state.unregisters, 1)
  assert.ok(signals[1].aborted)
  await assert.rejects(start(agent, payload, fresh().signal), /cancelled/)
  assert.equal(state.notices.length, 0)
  cleanup.resolve()
  await done
  assert.deepEqual(state.notices, Array.from({ length: 2 }, () => ({ stopReason: 'aborted', output: [] })))
})

test('execution rejection and empty output resolve to bounded safe diagnostics', async t => {
  const { start, state, dispose } = setup(t, async (_, { kind }) => {
    if (kind === 'review') throw new Error(payload.material)
    return '   '
  })
  for (const kind of ['review', 'delegate']) {
    await start(agent, { ...payload, kind }, fresh().signal)
    const terminal = await state.runs.at(-1).run.result
    assert.equal(terminal.stopReason, 'error')
    assert.deepEqual(terminal.output, [])
    assert.ok(terminal.diagnostic && Buffer.byteLength(terminal.diagnostic) <= 4096)
    assert.ok(!terminal.diagnostic.includes(payload.material))
  }
  await dispose()
  assert.equal(state.notices.length, 2)
})

test('unloading in admission aborts the wait, and never calls execute', async t => {
  let calls = 0
  const reached = Promise.withResolvers()
  const { start, state, dispose } = setup(t, () => { calls++ }, async ({ spec, run }) => {
    reached.resolve()
    await new Promise(resolve => spec.signal.addEventListener('abort', resolve, { once: true }))
    await run.dispose()
    throw new Error('cancelled')
  })
  await assert.rejects(start(agent, payload, AbortSignal.abort()), /cancelled/)
  const pending = assert.rejects(start(agent, payload, fresh().signal), /could not start/)
  await reached.promise
  await Promise.all([dispose(), pending])
  assert.equal(state.runs.length, 1)
  assert.equal(calls, 0)
})
