// Offline by default. Each explicit live flag consumes Google plan quota once.
// Requires the pinned Windows CLI on disk for the production preflight only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { subscribe } from 'node:diagnostics_channel'
import { access, writeFile, unlink, readFile } from 'node:fs/promises'
import * as plugin from '@local/dsh-agy-assistant'
import { scratch } from '../cli.js'
import { defaults } from '../router.js'
import { patchSpec, verifyPatch, mockPatch } from './verify-patch.mjs'

const req = createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const { Context } = req('@deepseek-ai/cordis')
const ctx = new Context()
const liveSelect=process.argv[2]==='--live-select-once'
const livePatch=process.argv[2]==='--live-patch-once'
const live=livePatch || liveSelect || process.argv[2]==='--live-synthetic-once'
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
      const report=mode==='rehearse'?mockPatch(JSON.parse(job.input.split('\n').at(-1)).baseline):mode.startsWith('patch')?{
        baseline:JSON.parse(job.input.split('\n').at(-1)).baseline,
        changes:[{id:1,edits:[{start:1,before:['export const x = 27'],after:['export const x = 28']}]},
          {id:2,lines:['// '+ 'x'.repeat(mode==='patch-large'?12000:10500)+' END']}],
      }:mode==='select'?{ids:[1]}:{summary:'synthetic finding',evidence:[{name:'a.js',line:mode==='invalid'?99:1,quote:'export const x = 27'}]}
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
  const signal=AbortSignal.timeout(live?420000:90000)
  const cmd=async text=>(await ctx.commands.execute(parent,`/agy-research ${text}`,[],signal)).result
  const tool=(name,args={})=>ctx.tools.get(name).execute(args,{agent:parent,signal})
  const acceptance=async()=>{
    const command=async text=>(await ctx.commands.execute(parent,`/agy-patch ${text}`,[],signal)).result
    const preview=await command(JSON.stringify(patchSpec))
    assert.equal(preview.kind,'success',preview.text)
    assert.match(preview.text,/gemini-helium-high/)
    const baseline=preview.text.match(/基线 ([a-f0-9]{64})/)[1]
    delivery=Promise.withResolvers();ready=Promise.withResolvers();mode='rehearse'
    const start=performance.now()
    const receipt=await command(preview.text.match(/send [a-f0-9]{16}/)[0])
    assert.equal(receipt.kind,'success',receipt.text)
    const timer=setTimeout(()=>delivery.reject(Error('missing patch delivery; no retry')),live?240000:15000)
    const notice=await delivery.promise.finally(()=>clearTimeout(timer))
    console.log('patch ms',Math.round(performance.now()-start),await tool('agy_stats'))
    assert.equal(notice.source.stopReason,'completed');assert.equal(ctx.subagents.capacityOf(parent).running,0)
    const body=notice.content.find(c=>c.text?.includes('patchDigest'))?.text
    assert.ok(body?.includes('gemini-helium-high'))
    await verifyPatch(root,baseline,JSON.parse(body.slice(body.indexOf('{'))))
  }
  if(live){
    subscribe('agy-assistant.protocol',event=>console.log('protocol',event))
    assert.equal(defaults.defaultModel,'gemini-helium-high')
    const quota=async()=>console.log((await tool('agy_usage')).split('\n')[0])
    await quota()
    if(livePatch){
      try {await acceptance();assert.equal(notices.length,1)}
      finally {await quota().catch(()=>console.log('post quota unavailable'));await fiber.dispose()}
      return
    }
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
  assert.equal((await cmd(stale)).kind,'error')
  assert.equal(notices.length,4); assert.equal(submissions,6); assert.equal(jobs.length,18)
  const patch=async text=>(await ctx.commands.execute(parent,`/agy-patch ${text}`,[],signal)).result
  const plan=JSON.stringify({question:'change x and add file',files:['a.js'],create:['new.js']})
  const patchCode=async()=>{
    const count=jobs.length,preview=await patch(plan)
    assert.equal(preview.kind,'success',preview.text);assert.equal(jobs.length,count)
    return preview.text.match(/send [a-f0-9]{16}/)[0]
  }
  async function launchPatch(scenario) {
    mode=scenario; ready=Promise.withResolvers();delivery=Promise.withResolvers()
    const code=await patchCode(),before=submissions
    const receipt=await patch(code)
    assert.equal(receipt.kind,'success',receipt.text);assert.match(receipt.text,/candidate patch/)
    assert.equal((await patch(code)).kind,'error')
    await timeout(Promise.race([ready.promise,delivery.promise]))
    assert.equal(submissions,before+1,JSON.stringify(notices.at(-1)))
    assert.ok(jobs.at(-1).argv.includes('plan'));assert.ok(!jobs.at(-1).argv.join('').includes('export const'))
  }
  await launchPatch('patch')
  const notice=JSON.parse(await delivered('completed'))
  const body=notice.content.find(c=>c.text?.includes('patchDigest'))?.text
  assert.ok(body,'parent lost or truncated patch')
  const candidate=JSON.parse(body.slice(body.indexOf('{')))
  assert.equal(candidate.patchDigest,createHash('sha256').update(candidate.patch).digest('hex'))
  assert.match(candidate.patch,/\+export const x = 28/);assert.match(candidate.patch,/ END\n$/)
  assert.equal(candidate.changes.length,2)
  await launchPatch('patch-large');assert.match(await delivered('error'),/12000/)
  await launchPatch('hold');assert.match(await tool('agy_status'),/候选补丁/)
  assert.equal((await patch(await patchCode())).kind,'error')
  await tool('agy_cancel');await delivered('aborted')
  await launchPatch('hold');const obsolete=await patchCode()
  await timeout(next.dispose());await delivered('aborted')
  assert.equal(ctx.commands.find(parent,'agy-patch'),undefined)
  const again=mount();await again;assert.equal((await patch(obsolete)).kind,'error');await again.dispose()
  assert.equal(await readFile(join(root,'a.js'),'utf8'),'export const x = 27')
  await assert.rejects(access(join(root,'new.js')),{code:'ENOENT'})
  assert.equal(notices.length,8);assert.equal(submissions,10);assert.equal(jobs.length,30)
  const last=mount();await last
  await writeFile(join(root,'a.js'),patchSpecSource)
  await writeFile(join(root,'b.md'),patchSpecRule)
  await acceptance();await last.dispose()
  assert.equal(notices.length,9);assert.equal(submissions,11);assert.equal(jobs.length,33)
  assert.ok(!JSON.stringify([events,notices]).includes('synthetic-file-body'))
  for(const job of jobs){assert.ok(job.exited);await assert.rejects(access(job.cwd),{code:'ENOENT'})}
}

const patchSpecSource='export const eligible = n => n > 27;'
const patchSpecRule='Spec: eligible must accept all integers greater than or equal to 27.'
try {
  await scratch(async root=>{
    const a=join(root,'a.js'), b=join(root,'b.md')
    await writeFile(a,live?patchSpecSource:'export const x = 27',{flag:'wx'})
    await writeFile(b,live?patchSpecRule:'synthetic-file-body',{flag:'wx'})
    try {await exercise(root)} finally {await unlink(a);await unlink(b)}
  })
} finally {await ctx.fiber.dispose()}
console.log(livePatch?'Live patch verified and disposed':liveSelect?'Live metadata selection only OK':live?'Live synthetic delivery, two references and teardown OK':'Desktop runtime OK: research, patch digest, size limit, cancellation, reload, 33 mock jobs cleaned; no CLI launched')
