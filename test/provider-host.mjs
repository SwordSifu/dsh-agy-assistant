// Offline: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test/provider-host.mjs
import { createRequire } from 'node:module'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { registerProvider } from '../provider.js'
import { apply, initialTurn, foldTurn } from '../index.js'
import { defaults } from '../router.js'

const req = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const { Context } = req('@deepseek-ai/cordis')
const { SubagentRuntime } = req('@deepseek-ai/dsh-subagent')
const ctx = new Context()
const notices = [], catalog = [], projections = []
const parent = {
  id: 'test-parent', ctx, status: 'idle',
  session: {
    id: 'test-parent', header: { origin: 'user' },
    append(type, data) {
      const event = { type, data, seq: catalog.length }
      catalog.push(event)
      for (const fold of projections) fold(event)
      return event
    },
  },
  followup(message) { notices.push(message) },
}
try {
  ctx.provide('agents', { get: id => id === parent.id ? parent : undefined })
  ctx.provide('workingDirectory', { ensure: async () => process.cwd(),get:()=>process.cwd(),host:()=>undefined })
  ctx.provide('sessionProjections', {
    register(def) {
      let state = def.init(parent.session.header, 0)
      projections.push(event => { state = def.apply(state, event) })
      return { stateOf: () => state }
    },
  })
  await ctx.plugin(SubagentRuntime, { maxActiveSubagents: 1 })
  const service = ctx.subagents
  const activations = []
  // Interpose only to observe the real receipt; registration, admission,
  // external catalog, cancellation and notification all run in DSH.
  const subagents = {
    registerProvider(provider) { return service.registerProvider(provider) },
    async startActivation(spec) {
      const activation = await service.startActivation(spec)
      activations.push(activation)
      return activation
    },
  }
  const payload = { kind: 'delegate', difficulty: 'high', material: 'synthetic input' }
  const calls = []
  const api = registerProvider({ subagents }, async (agent, task, signal) => {
    calls.push({ agent, task, signal })
    if (calls.length === 1) return 'synthetic response'
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    return 'ignored late answer'
  })
  try {
    await assert.rejects(service.startActivation({
      provider: 'agy-assistant', parent, delivery: 'parent', signal: new AbortController().signal,
      label: 'Antigravity delegation', prompt: [{ type: 'text', text: 'Antigravity delegation' }],
    }), /Unauthorized/)
    assert.equal(calls.length, 0)
    assert.equal(catalog.length, 0)
    const started = await api.start(parent, payload, new AbortController().signal)
    assert.ok(started.includes(activations[0].name))
    assert.equal((await activations[0].result).stopReason, 'completed')
    assert.equal(calls[0].agent, parent)
    assert.deepEqual(calls[0].task, payload)
    assert.equal(catalog[0].data.mode, 'external')
    assert.ok(!JSON.stringify(catalog).includes(payload.material))
    assert.ok(JSON.stringify(notices[0]).includes('synthetic response'))
    await api.start(parent, payload, new AbortController().signal)
    assert.equal(service.capacityOf(parent).running, 1)
    await assert.rejects(api.start(parent, payload, new AbortController().signal), /could not start/)
    assert.equal(calls.length, 2)
    assert.equal(catalog.length, 2)
    service.interrupt(activations[1].childId, { kind: 'ancestor', agent: parent })
    assert.equal((await activations[1].result).stopReason, 'aborted')
    assert.equal(calls[1].signal.aborted, true)
    assert.equal(notices.length, 2)
    assert.equal(notices[1].source.stopReason, 'aborted')
    assert.equal(service.capacityOf(parent).running, 0)
    await api.start(parent, payload, new AbortController().signal)
  } finally { await api.dispose() }
  assert.equal(notices.length, 3)
  assert.equal(notices[2].source.stopReason, 'aborted')
  assert.equal(service.capacityOf(parent).running, 0)
  assert.equal(service.getProvider('agy-assistant'), undefined)
  console.log('DSH external activation: one-use prompt identity, catalog, parent delivery, interrupt, cleanup OK')
  await ctx.plugin(req('@deepseek-ai/dsh-system-prompt').default)
  await ctx.plugin(req('@deepseek-ai/dsh-tools').default)
  await ctx.plugin(req('@deepseek-ai/dsh-tool-registry-native'))
  ctx.provide('subprocess',{spawn(){assert.fail('unexpected process')}})
  ctx.provide('sandboxPolicy',{resolve:()=>({mode:'danger-full-access'})})
  let turn=initialTurn()
  projections.push(event=>{turn=foldTurn(turn,event)})
  const ready=Promise.withResolvers()
  let count=0
  const isolated=ctx.plugin({name:'test-agy',inject:['tools','subagents','systemPrompt','workingDirectory','sandboxPolicy','subprocess'],apply(child){
    apply(child,{mode:'balanced',workspace:process.cwd()},{
      projection:{stateOf:()=>turn},preflight:async()=>{},
      async invoke(_,dir,argv,signal,protocol){
        if(argv[0]==='models') return defaults.allowed.replaceAll(',','\n')
        if(argv[0]==='usage')return JSON.stringify({status:'SUCCESS',command:{data:{groups:[{buckets:['5h','weekly'].map(window=>({id:`gemini-${window}`,window,remaining_fraction:1}))}]}}})
        assert(protocol);count++;ready.resolve()
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
        signal.throwIfAborted()
      },
    })
  }})
  await isolated
  parent.session.append('turn/start',{turn:1})
  parent.session.append('user/message',{source:{kind:'user'}})
  const batch=await ctx.tools.execute({agent:parent,log:{turn:1,step:1},signal:AbortSignal.timeout(5000),calls:[{
    type:'tool-call',id:'synthetic-call',name:'agy_assist',arguments:JSON.stringify({kind:'review',difficulty:4,material:'dummy'}),
  }]})
  assert.equal(batch.results[0].result.isError,false,JSON.stringify(batch.results))
  await Promise.race([ready.promise,requireTimeout()])
  assert.equal(count,1);assert.equal(service.capacityOf(parent).running,1)
  await isolated.dispose()
  assert.equal(service.capacityOf(parent).running,0)
  assert.equal(notices.at(-1).source.stopReason,'aborted')
  assert.equal(ctx.tools.getAll().length,0)
  assert.equal(service.getProvider('agy-assistant'),undefined)
  console.log('DSH tool batch → automatic delegation → unload during synthetic CLI: OK')
} finally { await ctx.fiber.dispose() }

function requireTimeout(){return new Promise((_,reject)=>setTimeout(()=>reject(Error('synthetic CLI not reached')),5000).unref())}
