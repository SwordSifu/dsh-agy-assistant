// Isolated Desktop integration. Replace every CLI argv with an offline peer BEFORE
// the real Windows ACL wrapper. Only wrapped peers can reach the real subprocess.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import * as plugin from '@local/dsh-agy-assistant'
import { streamArgs } from '../cli.js'

const req=createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const {Context}=req('@deepseek-ai/cordis')
const host=new Context(), ctx=new Context(), root=process.cwd(), id=randomUUID()
const policy={mode:'workspace-write',sessionId:id,workspaceRoot:root,additionalWritableRoots:[root]}
const events=[], calls=[], approved=new Set(), model='gemini-4-neon-high'
let scenario,delivery,started=0,submissions=0
const parent={id,ctx,status:'idle',options:{},session:{id,header:{id,origin:'user'},append(type,data){
  const event={type,data,seq:events.length};events.push(event);return event
}},followup(message){delivery.resolve(message)}}
const peer=`
  const [step,scenario,model]=process.argv.slice(1)
  const emit=value=>console.log(JSON.stringify(value))
  if(step==='models') console.log(model)
  else if(step==='usage') {
    if(scenario==='login'){console.error('private invalid_grant');process.exitCode=1}
    else emit({status:'SUCCESS',command:{data:{groups:[{buckets:['weekly','5h'].map(window=>({window,id:'gemini-'+window,remaining_fraction:scenario==='low'?0.05:1}))}]}}})
  } else {
    emit({event:'init',init:{model:scenario==='wrong'?'other':model,cwd:process.cwd(),permission_mode:'request-review'}})
    let data='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>data+=s)
    process.stdin.on('end',()=>{
      const message=JSON.parse(data)
      if(message.event!=='user'||!message.message.content.includes('synthetic-material'))process.exit(2)
      emit({event:'result',result:{status:'SUCCESS',num_turns:1,response:'verified-peer',usage:{total_tokens:42}}})
    })
  }`
try {
  await host.plugin(req('@deepseek-ai/dsh-subprocess-local').default)
  await host.plugin(req('@deepseek-ai/dsh-sandbox-local').default)
  ctx.provide('sandbox',{
    describe:signal=>host.sandbox.describe(signal),
    async confine(argv,p,signal){
      assert.deepEqual(p,{mode:'read-only',sessionId:id,workspaceRoot:root})
      const step=argv[1]
      assert.deepEqual(argv.slice(1),step==='models'?['models']:step==='usage'?['usage','--json']:streamArgs(model,4))
      assert.ok(!argv.join(' ').includes('synthetic-material'))
      calls.push(step)
      const result=await host.sandbox.confine([process.execPath,'-e',peer,'--',step,scenario,model],p,signal)
      if(scenario==='revoke' && step==='--settings') policy.mode='read-only'
      else approved.add(JSON.stringify(result.argv))
      return result
    },
  })
  ctx.provide('subprocess',{spawn(options){
    assert.ok(approved.delete(JSON.stringify(options.argv)))
    started++
    const job=host.subprocess.spawn(options)
    if(job.stdin) {
      const end=job.stdin.end.bind(job.stdin)
      job.stdin.end=(data,...args)=>{if(data)submissions++;return end(data,...args)}
      if(scenario==='late') policy.mode='danger-full-access'
    }
    return job
  }})
  ctx.provide('sandboxPolicy',{resolve:()=>({...policy})})
  ctx.provide('workingDirectory',{host:()=>undefined,get:()=>root,ensure:async()=>root})
  ctx.provide('agents',{get:key=>key===id?parent:undefined})
  ctx.provide('settings',{configure:()=>()=>{}})
  ctx.provide('sessionProjections',{register(def){
    let state=def.init(parent.session.header,0),cursor=0
    return {stateOf(){while(cursor<events.length)state=def.apply(state,events[cursor++]);return state}}
  }})
  for(const key of ['system-prompt','tools','commands']) await ctx.plugin(req(`@deepseek-ai/dsh-${key}`).default)
  await ctx.plugin(req('@deepseek-ai/dsh-tool-registry-native'))
  await ctx.plugin(req('@deepseek-ai/dsh-subagent').SubagentRuntime,{maxActiveSubagents:1})
  await ctx.plugin(plugin,{mode:'balanced',workspace:root,workspaceAuto:true})
  const signal=AbortSignal.timeout(90000)
  let turn=0
  for(scenario of ['success','low','wrong','revoke','late','login']) {
    policy.mode='workspace-write';calls.length=0;started=0;submissions=0;delivery=Promise.withResolvers()
    parent.session.append('turn/start',{turn:++turn});parent.session.append('user/message',{source:{kind:'user'}})
    const args={kind:'delegate',difficulty:4,material:'synthetic-material'}
    const batch=await ctx.tools.execute({agent:parent,log:{turn,step:1},signal,calls:[{
      type:'tool-call',id:`call-${turn}`,name:'agy_assist',arguments:JSON.stringify(args),
    }]})
    assert.equal(batch.results[0].result.isError,false,JSON.stringify(batch.results))
    const timer=setTimeout(()=>delivery.reject(Error('no parent delivery')),15000)
    const message=await delivery.promise.finally(()=>clearTimeout(timer))
    const text=JSON.stringify(message)
    assert.equal(message.source.stopReason,scenario==='success'?'completed':'error',text)
    assert.equal(ctx.subagents.capacityOf(parent).running,0)
    assert.deepEqual(calls,['low','login'].includes(scenario)?['models','usage']:['models','usage','--settings'])
    assert.equal(started,scenario==='revoke'?2:calls.length)
    assert.equal(submissions,scenario==='success'?1:0)
    assert.equal(approved.size,0)
    if(scenario==='success') {
      assert.match(text,/verified-peer/);assert.match(text,/gemini-4-neon-high/);assert.match(text,/42 tokens/)
      await assert.rejects(ctx.tools.get('agy_assist').execute(args,{agent:parent,signal,callId:`call-${turn}`}),/首次/)
    } else {
      assert.match(text,/未提交材料/);assert.doesNotMatch(text,/private|synthetic-material/)
      if(scenario==='login')assert.match(text,/重新登录/)
      if(['revoke','late'].includes(scenario))assert.match(text,/授权复核/)
    }
    console.log(scenario,message.source.stopReason,started,'read-only launches, submissions:',submissions)
    parent.session.append('turn/end',{turn})
  }
  const result=(await ctx.commands.execute(parent,'/agy-usage',[],signal)).result
  assert.equal(result.kind,'error');assert.match(result.text,/queryLogin/);assert.doesNotMatch(result.text,/private/)
} finally {await ctx.fiber.dispose();await host.fiber.dispose()}
