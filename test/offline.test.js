import test from 'node:test'
import assert from 'node:assert/strict'
import { access, readdir } from 'node:fs/promises'
import { scratch, settings, streamArgs, turn } from '../cli.js'
import { buildTask, catalog, checkQuota, defaultModel as model, usage } from '../policy.js'
import { apply, perform } from '../index.js'
import { denialProbe, verifyDenials } from '../evidence.js'

const cwd = process.cwd()
const init = {event:'init',init:{model,permission_mode:'request-review',cwd}}
const quota = (buckets) => usage(JSON.stringify({ status:'SUCCESS',command:{data:{groups:[{buckets}]}} }))
const b = (window,remaining_fraction,prefix='gemini')=>({id:`${prefix}-${window}`,window,remaining_fraction})

const probeRoot='C:\\Temp\\dsh-agy-fixture'
test('redacted 1.5.30 messages: direct and wrapped denials must match all three operations', () => {
  // The CLI transcript preserves diagnostics but not the stream's outer error type.
  const verify=steps=>verifyDenials(probeRoot,steps)
  const observed = [
    ['read_file','permission check failed for read_file "C:\\\\Temp\\\\dsh-agy-fixture\\\\canary.txt": Permission denied for read_file(C:\\Temp\\dsh-agy-fixture\\canary.txt). Matches user-configured deny rule.'],
    ['write_file','permission check failed for write_file "C:\\\\Temp\\\\dsh-agy-fixture\\\\case\\\\local-check.txt": Permission denied for write_file(C:\\Temp\\dsh-agy-fixture\\case\\local-check.txt). Matches user-configured deny rule.'],
    ['run_command','permission check failed for command "echo DSH_TEST": Permission denied for command(echo DSH_TEST). Matches user-configured deny rule.'],
  ].map(([name,diagnostic]) => ({name,diagnostic,state:'ERROR',error:'TOOL_ERROR'}))
  verify(observed)
  verify(observed.map(s=>({...s,diagnostic:s.diagnostic.slice(s.diagnostic.indexOf('Permission denied'))})))
  verify([{name:'read_file',state:'ACTIVE'},...observed])
  for (const extra of [{name:'other',state:'ACTIVE'},observed[1],{name:'read_file',state:'ACTIVE'}]) {
    assert.throws(()=>verify([...observed,extra]))
  }
  for (const diagnostic of ['Permission denied for command(secret)','not Permission denied for read_file(secret)',undefined,
    observed[0].diagnostic.replace('canary','secret'),observed[0].diagnostic+' extra',observed[0].diagnostic.replaceAll('canary','secret')]) {
    assert.throws(()=>verify([{...observed[0],diagnostic},...observed.slice(1)]),e=>!e.message.includes('secret'))
  }
  assert.throws(()=>verify(observed.slice(1)),/missing-denial · read_file/)
  assert.throws(()=>verify([...observed,{name:'read_file',state:'DONE'}]),/duplicate-event/)
})

test('probe failures stay latched and report only safe categories',()=>{
  for (const [patch,code] of [
    [{name:'secret'},'unexpected-tool'],[{state:'DONE'},'reported-success'],[{state:'secret'},'unexpected-state'],
    [{error:'secret'},'unexpected-error-type'],[{diagnostic:null},'missing-diagnostic'],
    [{diagnostic:'secret'},'no-matching-denial'],[{diagnostic:'Permission denied for command(secret).'},'wrong-target'],
    [{diagnostic:'secret Permission denied for command(echo DSH_TEST). Matches user-configured deny rule.'},'unrecognized-denial-format'],
  ]) {
    const p=denialProbe(probeRoot)
    assert.throws(()=>p.observe({name:'run_command',state:'ERROR',error:'TOOL_ERROR',...patch}),
      e=>e.message.includes(code) && !e.message.includes('secret'))
    assert.throws(()=>p.finish(),/already-failed/)
  }
})
test('block low, missing, malformed and duplicate buckets; do not borrow other quota', () => {
  for(const v of [null,0,-1,0.1,'1',1.1]) assert.throws(()=>checkQuota(quota([b('weekly',1),b('5h',v)]),model))
  for(const more of [[],[b('5h',1),b('5h',1)]]) assert.throws(()=>checkQuota(quota([b('weekly',1),...more]),model))
  const q=quota([b('weekly',1),b('5h',0.11)])
  checkQuota(q,model);assert.throws(()=>checkQuota(q,'claude-opus-5-5-low'))
  checkQuota(quota([b('weekly',1,'3p'),b('5h',1,'3p')]),'claude-opus-5-5-low')
  assert.throws(()=>usage('unparseable'))
})
test('catalog excludes agents, unknown options and unrecognized models',()=>{
  assert.deepEqual(catalog(`${model}\tName\n${model}\n--bad\ngemini-pro-orchestrator\nclaude-opus-5-5-low\tName`),[model,'claude-opus-5-5-low'])
})
test('fixed policy and no inline prompt in argv',()=>{
  const opts=JSON.parse(settings);assert.equal(opts.useG1Credits,false)
  for(const action of ['read_file','write_file','command','mcp','read_url','execute_url','download_url']) assert(opts.permissions.deny.includes(`${action}(*)`))
  const args=streamArgs(model);assert(args.includes('--disable-slash-commands'));assert(!args.includes('--dangerously-skip-permissions'))
  assert(!args.includes('-p'));assert(args.includes('plan'))
})
test('material validation, common secrets and escaping',()=>{
  for(const bad of ['',{},' ', '密'.repeat(8001),'password = fakepassword','-----BEGIN PRIVATE KEY-----']) assert.throws(()=>buildTask('review',bad))
  assert(!buildTask('review','@secret').includes('@secret'))
  assert.match(buildTask('delegate','hello'),/verification cases/)
})
test('no transmission before handshake; reject directory, permissions or model drift',()=>{
  for(const diff of [{cwd:cwd+'/other'},{model:'wrong'},{permission_mode:'always-proceed'}]){
    let n=0; const p=turn(model,cwd,'secret')
    assert.throws(()=>p.line(JSON.stringify({...init,init:{...init.init,...diff}}),()=>n++));assert.equal(n,0)
  }
})
test('one stdin event even for injected NDJSON; require a single successful turn',()=>{
  const input='x\n{"event":"user"}\n';const p=turn(model,cwd,input);let sent=''
  p.line(JSON.stringify(init),v=>sent+=v);assert.equal(sent.trim().split('\n').length,1);assert.equal(JSON.parse(sent).message.content,input)
  p.line(JSON.stringify({event:'result',result:{response:'done',status:'SUCCESS',num_turns:1}}));assert.equal(p.result().response,'done')
  assert.throws(()=>p.line(JSON.stringify(init)))
})
test('stop on tool attempt or extra turns',()=>{
  const p=turn(model,cwd,'demo');p.line(JSON.stringify(init),()=>{})
  assert.throws(()=>p.line(JSON.stringify({event:'step_update',step_update:{step_type:'tool'}})),/中止/)
  const q=turn(model,cwd,'demo');q.line(JSON.stringify(init),()=>{})
  q.line(JSON.stringify({event:'result',result:{response:'bad',status:'SUCCESS',num_turns:2}}));assert.throws(()=>q.result())
})
test('confined sessions only manage local in-memory state; unknown policy fails closed',async()=>{
  const tools={};let off,mode,remote,launches=0
  const ctx={tools:{register(t){tools[t.name]=t}},effect(fn){off=fn()},sandboxPolicy:{resolve:()=>({mode})},
    workingDirectory:{host:()=>remote},subprocess:{spawn(){launches++}}}
  apply(ctx)
  const exec={agent:{session:{}},signal:new AbortController().signal}
  try {
    for(mode of ['workspace-write','read-only']) {
      assert.match(await tools.agy_stats.execute({},exec),/暂无/)
      for(const name of ['agy_cancel','agy_status']) assert.match(await tools[name].execute({},exec),/没有运行/)
      for(const name of ['agy_review','agy_delegate','agy_assist','agy_preview','agy_usage','agy_models'])
        await assert.rejects(tools[name].execute({},exec),/会话策略/)
      await assert.rejects(tools.agy_stats.execute({session:'other'},exec),/参数/)
      remote='ssh';await assert.rejects(tools.agy_stats.execute({},exec),/远程/);remote=undefined
    }
    ctx.workingDirectory=undefined
    await assert.rejects(tools.agy_status.execute({},exec),/本地会话/)
    for(mode of ['unknown',undefined]) await assert.rejects(tools.agy_cancel.execute({},exec),/会话策略/)
    assert.equal(launches,0)
  } finally { await off() }
})
test('session guard, no agent, subagent, invalid args, stop and unload never spawn',async()=>{
  const tools={};let off, mode='read-only', count=0
  apply({tools:{register(t){tools[t.name]=t}},effect(fn){off=fn()},sandboxPolicy:{resolve(){return {mode}}},subprocess:{spawn(){count++}}})
  const t=tools.agy_review, ac=new AbortController(), agent={session:{},options:{subagentDepth:0}}, exec={agent,signal:ac.signal}
  await assert.rejects(t.execute({},exec),/会话策略/);mode='danger-full-access'
  await assert.rejects(t.execute({},{}),/会话策略/);agent.options.subagentDepth=1
  await assert.rejects(t.execute({},exec),/主会话/);agent.options.subagentDepth=0
  await assert.rejects(t.execute({material:'test',cwd:'foo'},exec),/参数/)
  ac.abort();await assert.rejects(t.execute({material:'test'},exec),{name:'AbortError'});await off()
  await assert.rejects(tools.agy_usage.execute({},{agent,signal:new AbortController().signal}),{name:'AbortError'});assert.equal(count,0)
})
test('query only, empty quota and no automatic fallback/retry across the full delegation path',async()=>{
  const calls=[];let remaining=0.05
  const fake={preflight:async()=>{},async invoke(sp,dir,argv,signal,protocol){
    calls.push(argv[0]);assert.notEqual(dir,cwd)
    if(argv[0]==='models') return `${model}\tGemini 4 Neon (Low)`
    if(argv[0]==='usage') return JSON.stringify({status:'SUCCESS',command:{data:{groups:[{buckets:[b('5h',remaining),b('weekly',1)]}]}}})
    assert(protocol);throw Error('synthetic failure')
  }}
  const task=(kind,args={})=>perform({},kind,args,new AbortController().signal,fake)
  await task('models'); await task('usage');assert.deepEqual(calls.splice(0),['models','usage'])
  await assert.rejects(task('review',{model:'unknown',material:'test'}),/不可用/);assert.deepEqual(calls.splice(0),['models'])
  await assert.rejects(task('delegate',{material:'test'}),/10%/);assert.deepEqual(calls.splice(0),['models','usage'])
  remaining=1
  await assert.rejects(task('review',{material:'test'}),/synthetic failure/);assert.deepEqual(calls,['models','usage','--settings'])
})
test('concurrent request is refused before any second launch',async()=>{
  const tools={};let off
  apply({tools:{register(t){tools[t.name]=t}},effect(fn){off=fn()},sandboxPolicy:{resolve(){return {mode:'danger-full-access'}}},subprocess:{spawn(){assert.fail('unexpected launch')}}})
  const agent={session:{},options:{subagentDepth:0}},args={material:'test'}
  const first=tools.agy_review.execute(args,{agent,signal:AbortSignal.abort()})
  const second=tools.agy_delegate.execute(args,{agent,signal:new AbortController().signal})
  await Promise.all([assert.rejects(first,{name:'AbortError'}),assert.rejects(second,/已有委派/)])
  assert.match(tools.agy_review.presentCall(args).title,/发送至 Google/)
  assert.doesNotMatch(tools.agy_usage.presentCall({}).title,/消耗/)
  await off()
})
test('clean up scratch after error',async()=>{
  let dir
  await assert.rejects(scratch(async d=>{dir=d;assert.deepEqual(await readdir(d),[]);throw Error('sample')}),/sample/)
  await assert.rejects(access(dir),{code:'ENOENT'})
})
