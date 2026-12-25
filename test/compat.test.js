import assert from 'node:assert/strict'
import test from 'node:test'
import {compatibility} from '../compat.js'
import {compatCommand} from '../compat-command.js'

function fixture(){
  const signal=new AbortController().signal, noop=()=>{}
  const buckets=['5h','weekly'].map(window=>({window,id:'gemini-'+window,remaining_fraction:1}))
  const f={binary:{sha256:'a'.repeat(64),file:'agy',stamp:1},now:0,verified:0,submitted:0,calls:[],
    output:{'--version':'1.7.0',models:'gemini-helium-high',usage:JSON.stringify({status:'SUCCESS',command:{data:{groups:[{buckets}]}}})}}
  const c=compatibility(null,{
    identify:async()=>({...f.binary}),preflight:noop,now:()=>f.now,
    verify:async()=>{f.verified++;return !f.bad},
    async execute(_,cwd,args,s,p,prepare,guard){
      guard(f.binary);f.calls.push(args[0]);if(p?.line)p.line('init',()=>f.submitted++)
      return f.output[args[0]]
    },
    async test(level,invoke){
      const args=level==='full'?['--print','--json-schema']:['--print']
      const once=()=>invoke('.',args,{line:(_,send)=>send('synthetic')})
      await once();if(f.twice)await once();f.late?.();return !f.fail
    },
  })
  const agent={session:{}}
  const inspect=()=>c.inspect(signal,noop)
  const cmd=compatCommand(()=>({}),inspect,(_,s,i,l,r)=>c.promote(s,i,l,r))
  const command=rawInput=>cmd.handler({agent,signal,rawInput})
  const code=async()=>/\/agy-compat (send \w+)/.exec((await command('')).text)[1]
  const call=(args=['models'],p,invoke=c.invoker())=>invoke(null,'.',args,signal,p)
  return Object.assign(f,{c,inspect,call,command,code,signal,noop})
}

test('only a signed newer 1.x with a usable directory and quota can bootstrap',async()=>{
  for(const version of ['1.6.3','2.0.0','0.99.1','1.07.4','1.7.0\nextra']){
    const f=fixture();f.output['--version']=version;await assert.rejects(f.inspect());assert.equal(f.calls.length,1)
  }
  for(const arg of ['models','usage']){
    const f=fixture();f.output[arg]='bad';await assert.rejects(f.inspect());await assert.rejects(f.call());assert.equal(f.verified,2)
  }
  const f=fixture();f.bad=true;await assert.rejects(f.call());assert.equal(f.calls.length,0)
  f.binary.version='1.5.32';assert.equal((await f.inspect()).level,'verified');assert.equal(f.verified,1)
})
test('confined invocation never bootstraps; basic denies arbitrary queries and all turns',async()=>{
  const f=fixture(),restricted=()=>f.call(['models'],null,f.c.invoker(f.noop))
  await assert.rejects(restricted());assert.equal(f.verified,0)
  await f.call();assert.deepEqual(f.calls,['--version','models','usage','models']);await restricted()
  await assert.rejects(f.call(['models','extra']));await assert.rejects(f.call(['--print'],{}),{code:'queryLevel'})
  assert.equal(f.verified,1);assert.equal(f.calls.length,5)
})
test('human transitions unlock plain then structured turns, with no capability on reload',async()=>{
  const f=fixture(),schema=['--print','--json-schema']
  const i=await f.inspect();await assert.rejects(f.c.promote(f.signal,i,'full',f.noop))
  await assert.rejects(f.c.promote(f.signal,{...i},'delegate',f.noop))
  assert.equal((await f.command(await f.code())).kind,'success')
  await f.call(['--print'],{});await assert.rejects(f.call(schema,{}))
  assert.equal((await f.command(await f.code())).kind,'success');await f.call(schema,{})
  assert.equal(f.submitted,2);assert.equal((await f.inspect()).level,'full')
  f.c.reset();await assert.rejects(f.call(schema,{}));assert.equal((await f.inspect()).level,'basic')
})
test('TTL, identity change or reset invalidate a pending code even for identical version',async()=>{
  for(const change of [f=>f.now+=86400000,f=>f.binary.stamp++,f=>f.binary.sha256='b'.repeat(64),f=>f.c.reset()]){
    const f=fixture(),code=await f.code();change(f)
    assert.equal((await f.command(code)).kind,'error');assert.equal(f.submitted,0)
  }
})
test('pinned invocation and late or failed probes cannot advance a changed generation',async()=>{
  const f=fixture(),invoke=f.c.invoker();await f.call(['models'],null,invoke);f.binary.stamp++
  await assert.rejects(f.call(['usage','--json'],null,invoke))
  for(const change of [g=>g.fail=true,g=>g.twice=true,g=>g.late=g.c.reset,g=>g.late=()=>g.binary.stamp++,g=>g.late=()=>g.command('cancel')]){
    const g=fixture();change(g);assert.equal((await g.command(await g.code())).kind,'error')
    assert.equal(g.submitted,1);assert.equal((await g.inspect()).level,'basic')
  }
})
