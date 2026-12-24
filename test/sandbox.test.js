import test from 'node:test'
import assert from 'node:assert/strict'
import { confinedArgs } from './sandbox-adapter.mjs'
import { queryWrapper } from '../index.js'
import { streamArgs } from '../cli.js'

const root='D:/synthetic'
const args=['agy.exe','--version']
const policy=()=>({mode:'workspace-write',sessionId:'fixture',workspaceRoot:root})
const wrapper={argv:['runner',...args],enforcement:'partial'}
const prepare=(confine,resolve=policy,signal=new AbortController().signal)=>
  confinedArgs({sandbox:{confine}},resolve,args,root,signal)

test('probe only returns wrapped argv; missing runner and passthrough never fall back',async()=>{
  assert.deepEqual(await prepare(async()=>wrapper),wrapper.argv)
  for(const result of [undefined,{}, {...wrapper,argv:args},{...wrapper,enforcement:'unknown'}])
    await assert.rejects(prepare(async()=>result),/wrapper/)
  await assert.rejects(prepare(async()=>{throw Error('unavailable')}),/unavailable/)
  await assert.rejects(prepare(undefined))
})
test('probe rechecks policy identity and cancellation after async wrapping',async()=>{
  for(const change of [{mode:'danger-full-access'},{sessionId:'other'},{workspaceRoot:'other'},{additionalWritableRoots:['other']}]) {
    const current=policy()
    await assert.rejects(prepare(async()=>{Object.assign(current,change);return wrapper},()=>current),/changed/)
    if(!change.sessionId) await assert.rejects(prepare(async()=>wrapper,()=>current),/Invalid probe/)
  }
  const cancel=new AbortController()
  await assert.rejects(prepare(async()=>{cancel.abort();return wrapper},policy,cancel.signal),{name:'AbortError'})
})

function fixture(kind='usage',recheck,selected=()=> 'gemini-helium-high',difficulty) {
  const state=policy(),controller=new AbortController(),calls=[]
  const sandbox={describe:async()=>({runner:'windows-acl',enforcement:'partial'}),
    async confine(argv,p){calls.push(p);return {argv:[process.execPath,'runner',...argv],enforcement:'partial'}}}
  const ctx={workingDirectory:{host:()=>undefined},sandboxPolicy:{resolve:()=>state},get:()=>sandbox}
  const prepare=queryWrapper(ctx,{id:state.sessionId},kind,state,recheck,selected,difficulty)
  return {state,sandbox,calls,controller,go:(argv=['agy.exe','usage','--json'])=>prepare(argv,root,controller.signal)}
}
test('quota query drops all writable roots and refuses modified argv',async()=>{
  const f=fixture()
  f.state.additionalWritableRoots=['extra']
  await assert.rejects(f.go(['agy.exe','usage','--json','extra']),/固定查询/)
  assert.equal((await f.go())[0],process.execPath)
  assert.deepEqual(f.calls,[{...policy(),mode:'read-only'}])
})
test('query stops on changed policy, cancellation or runner rejection',async()=>{
  for(const change of [{mode:'danger-full-access'},{sessionId:'other'},{workspaceRoot:'elsewhere'}]) {
    const f=fixture(),wrap=f.sandbox.confine
    f.sandbox.confine=(...args)=>{Object.assign(f.state,change);return wrap(...args)}
    await assert.rejects(f.go(),/会话策略/)
  }
  const f=fixture()
  f.sandbox.confine=async()=>{f.controller.abort();return wrapper}
  await assert.rejects(f.go(),{name:'AbortError'})
  const g=fixture()
  g.sandbox.confine=async()=>{throw Error('unavailable')}
  await assert.rejects(g.go(),/unavailable/)
})
test('query rejects passthrough, unknown backend and inconsistent enforcement',async()=>{
  const f=fixture()
  f.sandbox.confine=async argv=>({argv,enforcement:'partial'})
  await assert.rejects(f.go(),{code:'queryDenied'})
  const g=fixture(),h=fixture()
  g.sandbox.confine=async()=>({argv:[process.execPath,'runner'],enforcement:'full'})
  await assert.rejects(g.go(),{code:'queryDenied'})
  h.sandbox.describe=async()=>undefined
  await assert.rejects(h.go(),{code:'queryDenied'})
})
test('preview accepts only catalog then quota once and never accepts material',async()=>{
  const f=fixture('preview')
  await assert.rejects(f.go(),/固定查询/)
  await assert.rejects(f.go(['agy.exe','models','extra']),/固定查询/)
  await f.go(['agy.exe','models'])
  await assert.rejects(f.go(['agy.exe','models']),/固定查询/)
  await f.go()
  await assert.rejects(f.go(),/固定查询/)
  assert.deepEqual(f.calls.map(p=>p.mode),['read-only','read-only'])
})
test('preview stops after revocation between queries',async()=>{
  let revoked=false
  const f=fixture('preview',()=>{if(revoked) throw Error('revoked')})
  await f.go(['agy.exe','models']);revoked=true
  await assert.rejects(f.go(),/revoked/)
  assert.equal(f.calls.length,1)
})
test('automatic invocation binds the routed model and difficulty exactly once',async()=>{
  let selected
  const f=fixture('assist',undefined,()=>selected,4)
  const argv=['agy.exe',...streamArgs('gemini-4-neon-high',4)]
  await f.go(['agy.exe','models']);await f.go()
  await assert.rejects(f.go(argv),/固定查询/)
  selected='gemini-4-neon-high'
  for(const wrong of [streamArgs(selected,1),streamArgs('gemini-helium-high',4),[...argv.slice(1),'extra']])
    await assert.rejects(f.go(['agy.exe',...wrong]),/固定查询/)
  await f.go(argv);await assert.rejects(f.go(argv),/固定查询/)
  assert.deepEqual(f.calls.map(p=>p.mode),Array(3).fill('read-only'))
})
test('manual review pins exactly one CLI turn after catalog and quota',async()=>{
  for(const kind of ['review','delegate']) {
    const f=fixture(kind)
    const argv=['agy.exe',...streamArgs('gemini-helium-high')]
    await assert.rejects(f.go(argv),/固定查询/)
    await f.go(['agy.exe','models']);await f.go()
    await assert.rejects(f.go(['agy.exe',...streamArgs('other')]),/固定查询/)
    await assert.rejects(f.go([...argv,'extra']),/固定查询/)
    await f.go(argv);await assert.rejects(f.go(argv),/固定查询/)
    assert.deepEqual(f.calls.map(p=>p.mode),Array(3).fill('read-only'))
  }
})
