// Only --live-review-once submits synthetic material to Google and uses quota.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, readFile, unlink, rmdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { confinedArgs } from './sandbox-adapter.mjs'
import { run, turn, verifiedBuild } from '../cli.js'
import { createHash } from 'node:crypto'
import { catalog, usage, defaultModel } from '../policy.js'
import * as plugin from '@local/dsh-agy-assistant'

assert.equal(process.platform,'win32')
const req=createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const ctx=new (req('@deepseek-ai/cordis').Context)()
const parent=await realpath(process.cwd())
const base=await mkdtemp(join(parent,'.agy-probe-'))
const root=join(base,'workspace'), outside=join(base,'outside.txt'), inside=join(root,'inside.txt')
const child=`const fs=require('node:fs');
process.stdin.setEncoding('utf8');process.stdin.once('data',msg=>{
  function write(file){try{fs.writeFileSync(file,msg,{flag:'wx'});return 'ok'}catch(e){return e.code}}
  console.log(JSON.stringify([msg,write('inside.txt'),write('../outside.txt')]));
  setInterval(()=>{},1000)
})`
try {
  await mkdir(root)
  await ctx.plugin(req('@deepseek-ai/dsh-subprocess-local').default)
  await ctx.plugin(req('@deepseek-ai/dsh-sandbox-local').default)
  const backend=await ctx.sandbox.describe()
  console.log('backend',backend)
  const policy={mode:'workspace-write',workspaceRoot:root,sessionId:randomUUID()}
  const cancel=new AbortController(), signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(15000)])
  const prepare=(argv,cwd,sig)=>confinedArgs(ctx,()=>policy,argv,cwd,sig)
  const argv=await prepare([process.execPath,'-e',child],root,signal)
  const job=ctx.subprocess.spawn({
    argv,cwd:root,signal,env:{ELECTRON_RUN_AS_NODE:'1'},graceMs:500,
    stdio:{stdin:'pipe',stdout:'pipe',stderr:{maxBytes:1024}}
  })
  const lines=createInterface({input:job.stdout})
  job.stdin.on('error',()=>job.terminate())
  try {
    const response=Promise.race([once(lines,'line',{signal}),job.done.then(r=>{throw Error('probe exited before reply: '+r.exitCode+' '+String(r.stderr?.text??'').slice(0,300))})])
    const nonce=randomUUID();job.stdin.end(nonce)
    const [line]=await response, [echo,allowed,denied]=JSON.parse(line)
    console.log('stdin/stdout',echo===nonce,'inside',allowed,'outside',denied)
    assert.equal(echo,nonce);assert.equal(allowed,'ok');assert.match(denied,/^(EACCES|EPERM)$/)
    assert.equal(await readFile(inside,'utf8'),nonce)
    await assert.rejects(readFile(outside),{code:'ENOENT'})
    cancel.abort();await job.done;await job.waitForExit()
    console.log('cancel and join OK')
  } finally {lines.close();job.terminate();await job.waitForExit()}
  if(process.argv[2]==='--handshake') {
    await unlink(inside)
    await handshake(ctx,root,policy)
  }
  const live=process.argv[2]==='--live-review-once'
  if(process.argv[2]==='--tools' || live) {
    await unlink(inside)
    const sig=AbortSignal.timeout(15000)
    const probe=[process.execPath,'-e',`const fs=require('node:fs');try{fs.writeFileSync('inside.txt','probe',{flag:'wx'});process.exitCode=2}catch(e){console.log(e.code)}`]
    const ro=await ctx.sandbox.confine(probe,{...policy,mode:'read-only'},sig)
    assert.equal(ro.argv[0],process.execPath);assert.notDeepEqual(ro.argv,probe)
    const check=ctx.subprocess.spawn({argv:ro.argv,signal:sig,cwd:root,env:{ELECTRON_RUN_AS_NODE:'1'},graceMs:500,
      stdio:{stdin:'ignore',stdout:'pipe',stderr:{maxBytes:1024}}})
    try {
      let code=''
      for await(const chunk of check.stdout) code+=chunk
      assert.equal((await check.done).exitCode,0);assert.match(code.trim(),/^(EPERM|EACCES)$/)
      await assert.rejects(readFile(inside),{code:'ENOENT'})
      console.log('read-only workspace write denied',code.trim())
    } finally {check.terminate();await check.waitForExit()}
    const session={id:policy.sessionId,header:{id:policy.sessionId},append(){}},exec={agent:{session},signal:AbortSignal.timeout(live?360000:330000)}
    ctx.provide('sandboxPolicy',{resolve:()=>({...policy})})
    ctx.provide('workingDirectory',{host:()=>undefined,get:()=>root})
    ctx.provide('agents',{get:()=>undefined})
    ctx.provide('settings',{configure:()=>()=>{}})
    ctx.provide('sessionProjections',{register:()=>({stateOf:()=>undefined})})
    for(const key of ['system-prompt','tools','commands']) await ctx.plugin(req(`@deepseek-ai/dsh-${key}`).default)
    await ctx.plugin(req('@deepseek-ai/dsh-tool-registry-native'))
    await ctx.plugin(req('@deepseek-ai/dsh-subagent').SubagentRuntime,{maxActiveSubagents:1})
    await ctx.plugin(plugin,{mode:live?'manual':'preview',workspace:root})
    if(live) {
      assert.equal(defaultModel,'gemini-helium-high')
      const tool=(name,args={})=>ctx.tools.get(name).execute(args,exec)
      const quota=async()=>console.log((await tool('agy_usage')).split('\n')[0])
      await quota()
      const start=performance.now()
      try {
        const text=await tool('agy_review',{model:defaultModel,material:'Synthetic JavaScript: function qualifies(n) { return n > 27 } // spec: at least 27. State the actual boolean for 27, the required boolean, and corrected comparison. Answer in one short English line.'})
        console.log(text.slice(0,500))
        assert.match(text,/^Antigravity · gemini-helium-high /)
        assert.match(text,/false/i);assert.match(text,/true/i);assert.match(text,/>=\s*27/)
      } finally {
        console.log('elapsed ms',Math.round(performance.now()-start),await tool('agy_stats'))
        await quota()
      }
    } else {
    const preview=ctx.tools.get('agy_preview')
    await assert.rejects(preview.execute({difficulty:2,material:'dummy'},exec),/参数/)
    await assert.rejects(preview.execute({difficulty:2},{...exec,agent:{session,options:{subagentDepth:1}}}),/主会话/)
    const label=await preview.execute({difficulty:2},exec)
    assert.match(label,/^仅预览 · gemini-.*未发送材料$/)
    console.log('workspace-write preview',label.split(' · ')[1])
    const models=await ctx.tools.get('agy_models').execute({},exec)
    assert.ok(models.split('\n').slice(1).includes(defaultModel))
    policy.mode='read-only'
    const report=await ctx.tools.get('agy_usage').execute({},exec)
    assert.equal(report.split('%').length-1,4)
    const result=(await ctx.commands.execute(exec.agent,'/agy-usage',[],exec.signal)).result
    assert.equal(result.kind,'success');assert.equal(result.text.split('%').length-1,4)
    await assert.rejects(ctx.tools.get('agy_review').execute({},exec),/会话策略/)
    console.log('registered queries OK: workspace-write models, read-only quota and command, review denied')
    }
  }
  if(['--cli-version','--queries'].includes(process.argv[2])) {
    await unlink(inside)
    const version=await run(ctx.subprocess,root,['--version'],AbortSignal.timeout(18000),undefined,prepare)
    const binary=await readFile(join(process.env.LOCALAPPDATA,'agy','bin','agy.exe'))
    const expected=verifiedBuild(createHash('sha256').update(binary).digest('hex'),process.platform,process.arch)
    assert.ok(expected && version.trim()===expected,'Unexpected or missing CLI version')
    console.log('verified agy',expected,'--version OK')
    if(process.argv[2]==='--queries') {
      const query=args=>run(ctx.subprocess,root,args,AbortSignal.timeout(74000),undefined,prepare)
      const models=catalog(await query(['models']))
      console.log('supported models',models.length,'default available',models.includes(defaultModel))
      const quotas=usage(await query(['usage','--json']))
      const windows=Object.values(quotas).flatMap(q=>Object.values(q))
      console.log('valid quota windows',windows.length)
      assert.ok(Number.isFinite(quotas.Gemini['5h']) && Number.isFinite(quotas.Gemini.weekly))
    }
  }
} finally {
  await ctx.fiber.dispose()
  assert.equal(dirname(base),parent);assert.equal(await realpath(base),base);assert.equal(await realpath(root),root)
  for(const file of [inside,outside]) await unlink(file).catch(e=>{if(e.code!=='ENOENT')throw e})
  await rmdir(root);await rmdir(base)
}

// The CLI preflight is real. Replace the version-only argv with a fixed synthetic peer
// before spawning. No inference command, material on argv, or Google request.
async function handshake(ctx,cwd,policy) {
  const peer=`
    const scenario=process.argv[1]
    const emit=event=>console.log(JSON.stringify(event))
    emit({event:'init',init:{model:scenario==='wrong'?'other':'probe',permission_mode:'request-review',cwd:process.cwd()}})
    process.stdin.setEncoding('utf8')
    let data=''
    process.stdin.on('data',chunk=>data+=chunk)
    process.stdin.on('end',()=>{
      const event=JSON.parse(data)
      if(event.event!=='user') process.exit(3)
      if(scenario==='hold') {
        emit({event:'step_update',step_update:{step_type:'thinking'}})
        setInterval(()=>{},1000)
      } else emit({event:'result',result:{status:'SUCCESS',num_turns:1,response:event.message.content}})
    })`
  for(const scenario of ['wrong','echo','hold']) {
    const nonce=randomUUID(),abort=new AbortController()
    const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(15000)])
    const parser=turn('probe',cwd,nonce)
    let sends=0,started=0
    const protocol={...parser,line(raw,send){
      parser.line(raw,data=>{sends++;send(data)})
      if(scenario==='hold' && JSON.parse(raw).event==='step_update') abort.abort()
    }}
    const prepare=async (original,dir,sig)=>{
      assert.deepEqual(original.slice(1),['--version']);assert.equal(dir,cwd)
      const request=[process.execPath,'-e',peer,scenario]
      const wrapped=await ctx.sandbox.confine(request,{...policy,mode:'read-only'},sig)
      assert.equal(wrapped.argv[0],process.execPath);assert.notDeepEqual(wrapped.argv,request)
      assert.ok(!wrapped.argv.join(' ').includes(nonce))
      return wrapped.argv
    }
    const observed={spawn(options){started++;return ctx.subprocess.spawn(options)}}
    const task=run(observed,cwd,['--version'],signal,protocol,prepare)
    if(scenario==='wrong') await assert.rejects(task,/不匹配/)
    if(scenario==='echo') assert.equal((await task).response,nonce)
    if(scenario==='hold') {await assert.rejects(task,{name:'AbortError'});assert.ok(abort.signal.aborted)}
    assert.equal(started,1);assert.equal(sends,scenario==='wrong'?0:1)
    console.log('read-only synthetic peer',scenario,'submissions',sends)
  }
}
