import test from 'node:test'
import assert from 'node:assert/strict'
import { compatCommand } from '../compat-command.js'

function fixture() {
  const agent = {session:{}}
  const controller = new AbortController()
  const f = {
    agent,controller,scope:{workspace:'PRIVATE'},info:{sha256:'a'.repeat(64),version:'1.6.4',level:'basic'},
    calls:[], authorize:()=>f.scope, inspect:async()=>f.info, promote:async()=>{},
  }
  f.command = compatCommand(a=>f.authorize(a), (...args)=>f.inspect(...args), async (...args)=>{
    f.calls.push(args)
    await f.promote(...args)
  })
  f.run = (rawInput='',who=agent)=>f.command.handler({agent:who,rawInput,signal:controller.signal})
  f.preview = async()=>{
    const result = await f.run()
    assert.equal(result.kind,'success')
    assert.doesNotMatch(result.text,/PRIVATE/)
    const send = result.text.match(/\/agy-compat (send [a-f0-9]{16})/)
    assert.ok(send,result.text)
    return send[1]
  }
  return f
}

function rejected(result) {
  assert.equal(result.kind,'error')
  assert.doesNotMatch(result.text,/PRIVATE|send [a-f0-9]/)
}

test('human preview discloses the cost, scope and model; each transition requires a fresh code',async()=>{
  const f = fixture()
  assert.equal(f.command.name,'agy-compat')
  assert.equal(f.command.recordInput,false)
  const {text} = await f.run()
  for (const word of ['1.6.4','basic → delegate','默认 Helium High','Google','固定虚构材料','消耗一次套餐','本 Host','同一构建','现有策略授权','cancel']) assert.ok(text.includes(word),word)
  assert.equal(f.calls.length,0)
  f.promote = async(agent,signal,info,next,recheck)=>{
    assert.equal(agent,f.agent)
    assert.equal(signal,f.controller.signal)
    assert.deepEqual(info,f.info)
    assert.equal(next,info.level==='basic'?'delegate':'full')
    recheck()
    await Promise.resolve()
    recheck()
    f.info.level = next
  }
  const first = await f.preview()
  const result = await f.run(first)
  assert.equal(result.kind,'success')
  assert.doesNotMatch(result.text,/send /)
  assert.equal(f.info.level,'delegate')
  rejected(await f.run(first))
  const second = await f.preview()
  assert.notEqual(first,second)
  assert.equal((await f.run(second)).kind,'success')
  assert.equal(f.info.level,'full')
  for (const level of ['full','verified']) {
    f.info.level = level
    const done = await f.run()
    assert.equal(done.kind,'success')
    assert.match(done.text,new RegExp(level))
    assert.doesNotMatch(done.text,/send /)
  }
  assert.equal(f.calls.length,2)
})

test('sessions are independent; cancel, replacement and malformed attempts consume a code',async()=>{
  const f = fixture()
  const other = {session:{}}
  const send = await f.preview()
  rejected(await f.run(send,other))
  assert.equal((await f.run('cancel',other)).kind,'success')
  assert.equal((await f.run(send)).kind,'success')
  for (const attempt of ['cancel','','send','send PRIVATE','send code extra','select code']) {
    const code = await f.preview()
    const result = await f.run(attempt)
    if (attempt==='cancel' || !attempt) assert.equal(result.kind,'success')
    else rejected(result)
    rejected(await f.run(code))
  }
  assert.equal(f.calls.length,1)
})

test('changed authorization, build, version or level invalidates the preview even with mutable objects',async()=>{
  for (const change of [f=>f.scope.workspace='other',f=>f.info.sha256='b'.repeat(64),f=>f.info.version='1.6.5',f=>f.info.level='delegate']) {
    const f = fixture()
    const send = await f.preview()
    change(f)
    rejected(await f.run(send))
    assert.equal(f.calls.length,0)
  }
})

test('expiry is checked before and after inspection',async t=>{
  const clock = t.mock.method(performance,'now',()=>0)
  const f = fixture()
  const send = await f.preview()
  clock.mock.mockImplementation(()=>300000)
  rejected(await f.run(send))
  const next = await f.preview()
  f.inspect = async()=>{
    clock.mock.mockImplementation(()=>600000)
    return f.info
  }
  rejected(await f.run(next))
  assert.equal(f.calls.length,0)
})

test('slow inspection cannot replace a newer preview or survive cancellation, replay, scope change or abort',async()=>{
  const f = fixture()
  const wait = Promise.withResolvers()
  f.inspect = ()=>wait.promise
  const slow = f.run()
  f.inspect = async()=>f.info
  const send = await f.preview()
  wait.resolve(f.info)
  rejected(await slow)
  assert.equal((await f.run(send)).kind,'success')
  for (const interrupt of [(g,s)=>g.run(s),g=>g.run('cancel'),g=>g.scope.workspace='other',g=>g.controller.abort(Error('PRIVATE'))]) {
    const g = fixture()
    const code = await g.preview()
    const blocked = Promise.withResolvers()
    g.inspect = ()=>blocked.promise
    const pending = g.run(code)
    await interrupt(g,code)
    blocked.resolve(g.info)
    rejected(await pending)
    assert.equal(g.calls.length,0)
  }
})

test('recheck guards asynchronous promotion and does not expose authorization errors',async()=>{
  for (const interrupt of [f=>f.run('cancel'),f=>f.authorize=()=>{throw Error('PRIVATE')},f=>f.controller.abort(Error('PRIVATE')),f=>f.agent.session={}]) {
    const f = fixture()
    let committed = false
    f.promote = async(agent,signal,info,next,recheck)=>{
      recheck()
      await interrupt(f)
      recheck()
      committed = true
    }
    rejected(await f.run(await f.preview()))
    assert.equal(f.calls.length,1)
    assert.equal(committed,false)
    assert.throws(f.calls[0][4],/^Error: Compatibility authorization expired$/)
  }
})

test('failures never echo provider data, retry or retain a spendable confirmation',async()=>{
  for (const phase of ['authorize','inspect','promote']) {
    const f = fixture()
    const send = await f.preview()
    const original = f[phase]
    f[phase] = ()=>{throw Error('PRIVATE')}
    const result = await f.run(send)
    rejected(result)
    if (phase==='promote') assert.match(result.text,/可能已消耗套餐/)
    f[phase] = original
    rejected(await f.run(send))
    assert.equal(f.calls.length,phase==='promote'?1:0)
  }
})
