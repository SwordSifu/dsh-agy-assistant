// Offline by default. Either explicit live flag consumes Google plan quota once.
// Requires the pinned Windows CLI on disk for the production preflight only.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { subscribe } from 'node:diagnostics_channel'
import { access, writeFile, unlink } from 'node:fs/promises'
import * as plugin from '@local/dsh-agy-assistant'
import { scratch } from '../cli.js'
import { defaults } from '../router.js'

const req = createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const { Context } = req('@deepseek-ai/cordis')
const ctx = new Context()
const liveSelect=process.argv[2]==='--live-select-once'
const live=liveSelect || process.argv[2]==='--live-synthetic-once'
assert.ok(process.argv.length===2 || (process.argv.length===3 && live),'Unknown test mode')
const events = [], notices = [], jobs = []
let mode, ready, delivery, submissions = 0
const timeout = promise => {
  let timer
  return Promise.race([promise,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('missing host event')),15000)
  })]).finally(()=>clearTimeout(timer))
}
const parent = {
  id:'fixture', ctx, status:'idle', options:{},
  session:{id:'fixture',header:{origin:'user'},append(type,data){
    const event={seq:events.length,type,data}; events.push(event); return event
  }},
  followup(message){ notices.push(message); delivery.resolve(message) },
}

function spawn({argv,cwd,signal}) {
  const stdout=new PassThrough(), stdin=new PassThrough(), done=Promise.withResolvers()
  const job={cwd,argv,exited:false}; jobs.push(job)
  function finish(text='') {
    if(stdout.writableEnded) return
    stdout.end(text); done.resolve({exitCode:0})
  }
  signal.addEventListener('abort',()=>finish(),{once:true})
  if(argv[1]==='models') finish(defaults.defaultModel)
  else if(argv[1]==='usage') finish(JSON.stringify({status:'SUCCESS',command:{data:{groups:[{
    buckets:['weekly','5h'].map(window=>({window,id:`gemini-${window}`,remaining_fraction:1})),
  }]}}}))
  else {
    const init=JSON.stringify({event:'init',init:{model:defaults.defaultModel,cwd,permission_mode:'request-review'}})+'\n'
    stdout.write(init.slice(0,9)); stdout.write(init.slice(9))
    stdin.on('data',chunk=>{
      submissions++; job.input=JSON.parse(chunk).message.content; ready.resolve()
      if(mode==='hold') return
      const report=mode==='select'?{ids:[1]}:{summary:'synthetic finding',evidence:[{name:'a.js',line:mode==='invalid'?99:1,quote:'export const x = 27'}]}
      finish(JSON.stringify({event:'result',result:{status:'SUCCESS',num_turns:2,json_schema:JSON.parse(argv[argv.indexOf('--json-schema')+1]),response:JSON.stringify(report),
        structured_output:report,usage:{total_tokens:123}}})+'\n')
    })
  }
  return {stdin,stdout,done:done.promise,terminate:()=>finish(),async waitForExit(){await done.promise;job.exited=true}}
}

async function exercise(root) {
  ctx.provide('agents',{get:id=>id===parent.id?parent:undefined})
  ctx.provide('workingDirectory',{get:()=>root,host:()=>undefined,ensure:async()=>root})
  let policy='danger-full-access'
  ctx.provide('sandboxPolicy',{resolve:()=>({mode:policy})})
  ctx.provide('settings',{configure:()=>()=>{}})
  ctx.provide('sessionProjections',{register(def){
    let state=def.init(parent.session.header,0), cursor=0
    return {stateOf(){
      while(cursor<events.length) state=def.apply(state,events[cursor++])
      return def.stateSchema.parse(state)
    }}
  }})
  if(live) await ctx.plugin(req('@deepseek-ai/dsh-subprocess-local').default)
  else ctx.provide('subprocess',{spawn})
  for(const key of ['system-prompt','tools','commands']) await ctx.plugin(req(`@deepseek-ai/dsh-${key}`).default)
  await ctx.plugin(req('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin(req('@deepseek-ai/dsh-subagent').SubagentRuntime,{maxActiveSubagents:1})
  const mount=()=>ctx.plugin(plugin)
  const fiber=mount(); await fiber
  const signal=AbortSignal.timeout(live?210000:90000)
  const cmd=async text=>(await ctx.commands.execute(parent,`/agy-research ${text}`,[],signal)).result
  const tool=(name,args={})=>ctx.tools.get(name).execute(args,{agent:parent,signal})
  if(live){
    subscribe('agy-assistant.protocol',event=>console.log('protocol',event))
    assert.equal(defaults.defaultModel,'gemini-helium-high')
    const quota=async()=>console.log((await tool('agy_usage')).split('\n')[0])
    await quota()
    if(liveSelect){
      const result=await cmd(JSON.stringify({question:'Select the JavaScript implementation only, not Markdown documentation.',files:['a.js','b.md'],select:true}))
      assert.equal(result.kind,'success',result.text)
      const chosen=await cmd(result.text.match(/select [a-f0-9]{16}/)[0])
      console.log(await tool('agy_stats'));await quota()
      assert.equal(chosen.kind,'success',chosen.text)
      assert.match(chosen.text,/a\.js · /);assert.doesNotMatch(chosen.text,/b\.md · /)
      assert.match(chosen.text,/send [a-f0-9]{16}/);assert.equal(notices.length,0)
      await cmd('cancel');await fiber.dispose();return
    }
    const preview=await cmd(JSON.stringify({question:'What does eligible(27) return, is it correct per the spec, and how to fix it? Cite the exact complete line from each file. Answer briefly in English.',files:['a.js','b.md']}))
    assert.equal(preview.kind,'success',preview.text)
    assert.match(preview.text,/gemini-helium-high/)
    delivery=Promise.withResolvers()
    const start=performance.now()
    const receipt=await cmd(preview.text.match(/send [a-f0-9]{16}/)[0])
    assert.equal(receipt.kind,'success',receipt.text)
    const message=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('No delivery; do not retry')),150000)
      delivery.promise.then(value=>{clearTimeout(timer);resolve(value)})
    })
    const output=JSON.stringify(message)
    console.log('elapsed ms',Math.round(performance.now()-start),output.slice(0,1800))
    console.log(await tool('agy_stats'))
    await quota()
    assert.equal(notices.length,1);assert.equal(message.source.stopReason,'completed')
    assert.match(output,/a\.js:1/);assert.match(output,/b\.md:1/)
    assert.equal(ctx.subagents.capacityOf(parent).running,0)
    await fiber.dispose();assert.equal(ctx.commands.find(parent,'agy-research'),undefined)
    return
  }
  const preview=async()=>{
    const count=jobs.length
    const result=await cmd(JSON.stringify({question:'trace x',files:['a.js','b.md']}))
    assert.equal(result.kind,'success',result.text); assert.equal(jobs.length,count)
    return result.text.match(/send [a-f0-9]{16}/)[0]
  }
  const start=async (scenario,approved)=>{
    mode=scenario; ready=Promise.withResolvers(); delivery=Promise.withResolvers()
    const code=approved??await preview(), count=submissions
    const receipt=await cmd(code)
    assert.equal(receipt.kind,'success',receipt.text)
    assert.equal((await cmd(code)).kind,'error')
    await timeout(Promise.race([ready.promise,delivery.promise]))
    assert.equal(submissions,count+1,JSON.stringify(notices.at(-1)))
    const job=jobs.at(-1)
    assert.ok(job.argv.includes('--json-schema'));assert.ok(job.argv.includes('plan'))
    assert.ok(!job.argv.join('').includes('synthetic-file-body'))
    assert.equal(job.input.includes('synthetic-file-body'),!approved)
    assert.ok(job.input.includes('export const x = 27'))
    assert.notEqual(job.cwd,root)
  }
  const delivered=async expected=>{
    const message=await timeout(delivery.promise)
    assert.equal(message.source.stopReason,expected)
    assert.equal(ctx.subagents.capacityOf(parent).running,0)
    return JSON.stringify(message)
  }
  mode='select';ready=Promise.withResolvers()
  const list=await cmd(JSON.stringify({question:'trace x',files:['a.js','b.md'],select:true}))
  const chosen=await cmd(list.text.match(/select [a-f0-9]{16}/)[0])
  assert.equal(chosen.kind,'success',chosen.text)
  assert.equal(submissions,1);assert.equal(notices.length,0)
  assert.doesNotMatch(jobs.at(-1).input,/synthetic-file-body|export const/)
  assert.match(await tool('agy_stats'),/清单选读/)
  await start('valid',chosen.text.match(/send [a-f0-9]{16}/)[0])
  assert.match(await delivered('completed'),/a.js:1/)
  await start('invalid')
  const rejected=await delivered('error')
  assert.doesNotMatch(rejected,/synthetic finding/)
  assert.match(rejected,/快照引文校验/)
  assert.match(rejected,/不自动重试/)
  await start('hold')
  assert.match(await tool('agy_status'),/快照研究/)
  assert.equal((await cmd(await preview())).kind,'error')
  policy='workspace-write'
  const other={agent:{session:{}},signal}
  for(const name of ['agy_status','agy_cancel']) assert.match(await ctx.tools.get(name).execute({},other),/没有运行/)
  assert.match(await ctx.tools.get('agy_stats').execute({},other),/暂无/)
  assert.match(await tool('agy_status'),/快照研究/)
  await assert.rejects(tool('agy_usage'),/会话策略/)
  assert.match(await tool('agy_cancel'),/已请求取消/)
  await delivered('aborted')
  assert.match(await tool('agy_stats'),/取消/)
  policy='danger-full-access'
  ready=Promise.withResolvers()
  const foreground=tool('agy_review',{material:'dummy'})
  await timeout(ready.promise); await tool('agy_cancel'); await assert.rejects(foreground)
  await start('hold')
  const stale=await preview()
  await timeout(fiber.dispose()); await delivered('aborted')
  assert.equal(ctx.commands.find(parent,'agy-research'),undefined)
  assert.equal(ctx.tools.getAll().length,0)
  assert.equal(ctx.subagents.getProvider('agy-assistant'),undefined)
  const next=mount(); await next
  assert.equal((await cmd(stale)).kind,'error'); await next.dispose()
  assert.equal(notices.length,4); assert.equal(submissions,6); assert.equal(jobs.length,18)
  assert.ok(!JSON.stringify([events,notices]).includes('synthetic-file-body'))
  for(const job of jobs){assert.ok(job.exited);await assert.rejects(access(job.cwd),{code:'ENOENT'})}
}

try {
  await scratch(async root=>{
    const a=join(root,'a.js'), b=join(root,'b.md')
    await writeFile(a,live?'export const eligible = n => n > 27;':'export const x = 27',{flag:'wx'})
    await writeFile(b,live?'Spec: eligible must accept all integers greater than or equal to 27.':'synthetic-file-body',{flag:'wx'})
    try {await exercise(root)} finally {await unlink(a);await unlink(b)}
  })
} finally {await ctx.fiber.dispose()}
console.log(liveSelect?'Live metadata selection only OK':live?'Live synthetic delivery, two references and teardown OK':'Desktop runtime OK: selection, subset delivery, cancellation, reload, 18 mock jobs cleaned; no CLI launched')
