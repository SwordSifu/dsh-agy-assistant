import test from 'node:test'
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { apply, initialTurn, foldTurn } from '../index.js'
import { run, queryFailure } from '../cli.js'
import { defaults } from '../router.js'

const workspace = 'D:\\example'
const sample = {kind:'review',difficulty:4,material:'synthetic code'}
function fixture(t, mode='balanced') {
  const state = {settings:{...defaults,mode,workspace},cwd:workspace,calls:[],sent:[],runs:[],quota:1,turn:initialTurn()}
  const tools = {}, agent = {session:{header:{}},options:{}}
  const log = (type,data) => {state.turn=foldTurn(state.turn,{type,data})}
  const start = (turn,kind='user') => {
    log('turn/start',{turn}); log('user/message',{source:{kind}})
    log('tool/call',{callId:`call-${turn}`,name:'agy_assist'})
  }
  start(1)
  const ctx = {
    effect(fn){state.dispose=fn()}, tools:{register(tool){tools[tool.name]=tool}},
    systemPrompt:{section(section){state.prompt=()=>section.text({session:agent.session})}},
    get:key=>key==='sandbox'?state.sandbox:undefined,
    sandboxPolicy:{resolve:()=>state.policy??{mode:'danger-full-access'}},workingDirectory:{host:()=>state.remote,get:()=>state.cwd},
    subagents:{
      registerProvider(p){state.provider=p;return ()=>{state.provider=null}},
      async startActivation(spec){
        const run=await state.provider.start({...spec,signal:new AbortController().signal})
        state.runs.push(run)
        return {childId:run.id,name:'child',result:run.result,dispose:run.dispose}
      },
    },
  }
  const deps={projection:{stateOf:()=>state.turn},preflight:async()=>{},async invoke(_,cwd,argv,signal,protocol){
    state.dir=cwd;state.calls.push(argv[0]);signal.throwIfAborted()
    if(argv[0]==='models') return defaults.allowed.replaceAll(',','\n')
    if(argv[0]==='usage') return JSON.stringify({status:'SUCCESS',command:{data:{groups:[{buckets:['weekly','5h'].map(window=>({window,id:`gemini-${window}`,remaining_fraction:state.quota}))}]}}})
    state.printLimit=argv[argv.indexOf('--print-timeout')+1]
    state.protocol=protocol
    await state.beforeSend?.(signal)
    const model=argv[argv.indexOf('--model')+1]
    protocol.line(JSON.stringify({event:'init',init:{model,cwd,permission_mode:'request-review'}}),s=>state.sent.push(s))
    await state.afterSend?.(signal)
    protocol.line(JSON.stringify({event:'result',result:{status:'SUCCESS',num_turns:1,response:'simulated',usage:{total_tokens:state.tokens}}}))
    return protocol.result()
  }}
  apply(ctx,Object.fromEntries(Object.keys(defaults).map(k=>[k,{get:()=>state.settings[k]}])),deps)
  const invoke=(kind,args={},who=agent,callId=`call-${state.turn.turn}`)=>tools[`agy_${kind}`].execute(args,{agent:who,signal:new AbortController().signal,callId})
  t.after(()=>state.dispose())
  return Object.assign(state,{invoke,start,agent,log,tools})
}

test('restricted preview keeps workspace, parent and mode checks without enabling delegation',async t=>{
  const f=fixture(t,'preview')
  f.agent.session.id='fixture'
  f.sandbox={}
  for(const mode of ['read-only','workspace-write']) {
    f.policy={mode,sessionId:'fixture',workspaceRoot:workspace}
    assert.match(f.prompt(),/agy_preview/)
    f.cwd=workspace+'\\child'
    assert.equal(f.prompt(),'')
    await assert.rejects(f.invoke('preview',{difficulty:2}),/工作区/)
    f.cwd=workspace
    f.agent.session.header.origin='subagent'
    await assert.rejects(f.invoke('preview',{difficulty:2}),/主会话/)
    delete f.agent.session.header.origin
    f.settings.mode='balanced'
    assert.equal(f.prompt(),'')
    await assert.rejects(f.invoke('assist',sample),/会话策略/)
    f.settings.mode='manual'
    await assert.rejects(f.invoke('preview',{difficulty:2}),/工作区/)
    f.settings.mode='preview'
  }
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.runs,[])
})

test('workspace automatic opt-in requires matching root, local parent and a fresh user turn',async t=>{
  const f=fixture(t)
  f.agent.session.id='fixture';f.sandbox={};f.settings.workspaceAuto=true
  f.policy={mode:'workspace-write',sessionId:'fixture',workspaceRoot:workspace}
  for(const mode of ['balanced','economy','performance']) {
    f.settings.mode=mode
    assert.match(f.prompt(),/agy_assist/)
  }
  f.policy.workspaceRoot=workspace+'\\child'
  assert.equal(f.prompt(),'');await assert.rejects(f.invoke('assist',sample),/根目录/)
  f.policy.workspaceRoot=workspace;f.policy.mode='read-only'
  assert.equal(f.prompt(),'');await assert.rejects(f.invoke('assist',sample),/会话策略/)
  f.policy.mode='workspace-write';f.remote='remote'
  await assert.rejects(f.invoke('assist',sample),/远程/);f.remote=undefined
  f.agent.options.subagentDepth=1
  await assert.rejects(f.invoke('assist',sample),/主会话/);f.agent.options.subagentDepth=0
  await assert.rejects(f.invoke('assist',{...sample,model:'other'}),/参数/)
  await assert.rejects(f.invoke('assist',{...sample,material:'password=synthetic'}),/脱敏/)
  f.start(2,'subagent');await assert.rejects(f.invoke('assist',sample),/首次/)
  assert.deepEqual(f.runs,[])
})

test('workspace-write manual does not imply read-only inference, remote access or subagent authority',async t=>{
  const f=fixture(t,'manual')
  f.agent.session.id='fixture'
  f.sandbox={}
  f.policy={mode:'read-only',sessionId:'fixture',workspaceRoot:workspace}
  for(const kind of ['review','delegate']) {
    await assert.rejects(f.invoke(kind,{material:'dummy'}),/会话策略/)
    f.policy.mode='workspace-write'
    f.remote='remote';await assert.rejects(f.invoke(kind,{material:'dummy'}),/远程/);f.remote=undefined
    f.agent.options.subagentDepth=1
    await assert.rejects(f.invoke(kind,{material:'dummy'}),/主会话/)
    f.agent.options.subagentDepth=0
    await assert.rejects(f.invoke(kind,{material:'password=synthetic'}),/脱敏/)
    f.policy.mode='read-only'
  }
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.runs,[])
})

test('CLI print and process deadlines cover the same difficulty; manual stays bounded',async t=>{
  const f=fixture(t)
  assert.equal(f.tools.agy_assist.timeoutMs,449000)
  assert.equal(f.tools.agy_delegate.timeoutMs,224000)
  assert.equal(f.tools.agy_preview.timeoutMs,134000)
  assert.equal(f.tools.agy_usage.timeoutMs,74000)
  // Inspect the production timer, aborting before binary access or network I/O.
  const timer=t.mock.method(AbortSignal,'timeout',()=>AbortSignal.abort())
  await assert.rejects(run(null,'',['models'],new AbortController().signal),{name:'AbortError'})
  assert.equal(timer.mock.calls[0].arguments[0],60000)
  for(const [difficulty,seconds] of [75,75,75,180,300,300].entries()){
    if(!difficulty){
      f.settings.mode='manual'
      await f.invoke('delegate',{material:'synthetic'})
    }else{
      f.settings.mode='balanced';f.start(difficulty)
      await f.invoke('assist',{...sample,difficulty})
      assert.equal((await f.runs.at(-1).result).stopReason,'completed')
    }
    assert.equal(f.printLimit,`${seconds}s`)
    await assert.rejects(run(null,f.dir,[],new AbortController().signal,f.protocol),{name:'AbortError'})
    assert.equal(timer.mock.calls.at(-1).arguments[0],seconds*1000+15000)
  }
  assert.equal(f.sent.length,6)
})

test('query diagnostics discard raw output and preserve cancellation',async t=>{
  for(const [input,code] of [['context deadline exceeded','queryTimeout'],['invalid_grant','queryLogin'],['HTTP 403','queryDenied'],['dial tcp','queryNetwork'],['unknown','queryFailed']]) {
    const e=queryFailure(input+' private')
    assert.equal(e.code,code);assert.doesNotMatch(e.message,/private/)
  }
  t.mock.method(AbortSignal,'timeout',()=>AbortSignal.abort(new DOMException('private','TimeoutError')))
  await assert.rejects(run(null,'',['models'],new AbortController().signal),{code:'queryTimeout'})
  await assert.rejects(run(null,'',['models'],AbortSignal.abort()),{name:'AbortError'})
})

test('simulated 100s response completes at L4; over-budget response fails without retry',async t=>{
  const f=fixture(t)
  let elapsed=100
  f.afterSend=()=>{if(elapsed>=parseInt(f.printLimit,10)) throw Error('simulated print timeout')}
  await f.invoke('assist',{...sample,kind:'delegate'})
  assert.equal((await f.runs[0].result).stopReason,'completed')
  elapsed=301;f.start(2)
  await f.invoke('assist',{...sample,kind:'delegate'})
  const failed=await f.runs[1].result
  assert.equal(failed.stopReason,'error')
  assert.match(failed.diagnostic,/已交给本地 CLI.*不自动重试/)
  assert.equal(f.sent.length,2)
})

test('manual default and exact workspace authorization cannot be bypassed by other tools',async t=>{
  const f=fixture(t,'manual')
  assert.equal(f.prompt(),'')
  await assert.rejects(f.invoke('assist',sample),/工作区/)
  f.settings.mode='preview'
  await assert.rejects(f.invoke('review',{material:'test'}),/手动/)
  await assert.rejects(f.invoke('assist',sample),/只预览/)
  await assert.rejects(f.invoke('preview',sample),/参数/)
  assert.match(await f.invoke('preview',{difficulty:4}),/neon-high/)
  assert.deepEqual(f.calls,['models','usage'])
  f.settings.mode='balanced'
  for (const path of ['D:\\example2','D:\\example\\child','D:\\Example']) {
    f.cwd=path;assert.equal(f.prompt(),'');await assert.rejects(f.invoke('assist',sample),/工作区/)
  }
  f.cwd=workspace; f.remote={id:'other'};await assert.rejects(f.invoke('assist',sample),/远程/)
  f.remote=undefined;f.agent.session.header.origin='subagent';await assert.rejects(f.invoke('assist',sample),/主会话/)
  assert.equal(f.runs.length,0);assert.equal(f.sent.length,0)
})

test('one user turn, one admitted call; completion-only turns and nested overrides rejected',async t=>{
  const f=fixture(t)
  assert.match(f.prompt(),/agy_assist/)
  await assert.rejects(f.invoke('assist',{...sample,model:defaults.defaultModel}),/参数/)
  await assert.rejects(f.invoke('assist',{...sample,material:'{"api_key":"secret"}'}),/脱敏/)
  await f.invoke('assist',sample)
  const reply=await f.runs[0].result
  assert.equal(reply.stopReason,'completed');assert.match(reply.output[0].text,/neon-high.*simulated/s)
  await assert.rejects(f.invoke('assist',sample),/首次/)
  f.log('tool/call',{name:'agy_assist',callId:'other'})
  await assert.rejects(f.invoke('assist',sample,f.agent,'other'),/首次/)
  f.start(2,'subagent');await assert.rejects(f.invoke('assist',sample),/首次/)
  f.start(3);f.quota=0.1;await f.invoke('assist',sample)
  assert.equal((await f.runs[1].result).stopReason,'error')
  assert.equal(f.sent.length,1);assert.equal(f.calls.filter(x=>x==='--settings').length,1)
  assert.match((await f.runs[1].result).diagnostic,/额度已达停止阈值.*未提交材料/)
  const report=await f.invoke('stats')
  assert.match(report,/成功 1 · 额度保护 1 · 失败 0 · 取消 0/)
  assert.match(report,/neon-high · 交给 CLI 1 次/)
  assert.match(report,/自动审查 L4.*未提交材料/)
})

test('stats isolate sessions, omit private text and count only reported tokens',async t=>{
  const f=fixture(t,'manual')
  for (const n of [76,undefined,-1,24]) {
    f.tokens=n
    await f.invoke('review',{material:'private sample'})
  }
  const calls=f.calls.length
  await assert.rejects(f.invoke('stats',{material:'oops'}),/参数/)
  assert.match(await f.invoke('stats',{},{session:{header:{}}}),/暂无/)
  const report=await f.invoke('stats')
  assert.match(report,/最近 4 次.*成功 4/)
  assert.match(report,/100 tokens（2 次有读数）/)
  assert.doesNotMatch(report,/private sample|simulated|example|dsh-agy-/)
  assert.equal(f.calls.length,calls)
})

test('post-send error has a safe diagnostic and never claims no submission',async t=>{
  const f=fixture(t)
  f.afterSend=()=>{throw Error('private CLI details')}
  await f.invoke('assist',sample)
  const {diagnostic}=await f.runs[0].result
  assert.match(diagnostic,/等待 CLI 结果.*已交给本地 CLI/)
  const report=await f.invoke('stats')
  assert.match(report,/失败 1/)
  assert.doesNotMatch(report+diagnostic,/未提交材料|private CLI details|synthetic code/)
})

test('live progress stays local, isolates sessions and distinguishes CLI submission from billing',async t=>{
  const f=fixture(t), before=Promise.withResolvers(),after=Promise.withResolvers(),resume=Promise.withResolvers(),finish=Promise.withResolvers()
  f.beforeSend=()=>{before.resolve();return resume.promise}
  f.afterSend=()=>{after.resolve();return finish.promise}
  try {
    await f.invoke('assist',sample);await before.promise
    const n=f.calls.length
    const first=await f.invoke('status')
    assert.match(first,/自动审查.*握手.*未提交材料.*neon-high.*已用 \d+ 秒/)
    assert.match(await f.invoke('status',{},{session:{}}),/没有运行/)
    resume.resolve();await after.promise
    const second=await f.invoke('status')
    assert.match(second,/等待 CLI 结果.*已交给本地 CLI，服务端消耗未知/)
    assert.doesNotMatch(first+second,/synthetic code|example|dsh-agy-/)
    assert.equal(f.calls.length,n)
    assert.match(await f.invoke('cancel'),/已请求取消.*已交给本地 CLI/)
    assert.match(await f.invoke('cancel'),/^取消中/)
    assert.match(await f.invoke('status'),/取消中/)
  } finally {resume.resolve();finish.resolve()}
  assert.equal((await f.runs[0].result).stopReason,'aborted')
  assert.match(await f.invoke('status'),/没有运行/)
})

test('cancellation after submission is counted once and retains submission status',async t=>{
  const f=fixture(t), ready=Promise.withResolvers()
  f.afterSend=signal=>new Promise(resolve=>{signal.addEventListener('abort',resolve,{once:true});ready.resolve()})
  await f.invoke('assist',sample);await ready.promise
  assert.match(await f.invoke('stats'),/暂无/)
  await f.invoke('cancel');await f.runs[0].result
  assert.match(await f.invoke('stats'),/最近 1 次.*取消 1.*取消 · 等待 CLI 结果 · 已交给 CLI/s)
})

test('recheck configuration and working directory at the stdin boundary',async t=>{
  const f=fixture(t)
  f.beforeSend=()=>{f.settings.mode='manual'}
  await f.invoke('assist',sample);assert.equal((await f.runs[0].result).stopReason,'error')
  f.settings.mode='balanced';f.start(2);f.beforeSend=()=>{f.cwd='D:\\other'}
  await f.invoke('assist',sample);assert.equal((await f.runs[1].result).stopReason,'error')
  assert.equal(f.sent.length,0)
})

test('background startup retains exclusive slot, local cancel and unload join cleanup',async t=>{
  const f=fixture(t,'manual')
  for (const cancel of [true,false]) {
    const ready=Promise.withResolvers()
    f.beforeSend=signal=>new Promise(resolve=>{signal.addEventListener('abort',resolve,{once:true});ready.resolve()})
    await f.invoke('delegate',{background:true,material:'example'})
    await ready.promise
    assert.match(await f.invoke('status'),/gemini-helium-high/)
    assert.match(await f.invoke('cancel',{},{session:{}}),/没有/)
    await assert.rejects(f.invoke('review',{material:'sample'}),/已有委派/)
    if(cancel) assert.match(await f.invoke('cancel'),/已请求取消.*未提交材料/);else await f.dispose()
    assert.equal((await f.runs.at(-1).result).stopReason,'aborted')
    await assert.rejects(access(f.dir),{code:'ENOENT'})
  }
  assert.equal(f.provider,null);assert.equal(f.sent.length,0);assert.equal(f.prompt(),'')
  await assert.rejects(f.invoke('usage'),{name:'AbortError'})
})
