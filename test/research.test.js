import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, link, symlink, mkdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { snapshot, reportEvidence, selectedFiles } from '../research.js'
import { defaults } from '../router.js'
import { turn } from '../cli.js'

const signal = new AbortController().signal
const spec = {question:'检查调用关系',files:['a.js','b.md']}
const evidence = {summary:'模拟结论',evidence:[{name:'a.js',line:2,quote:'return 42'}]}
test('observed two-turn envelope is research-only, single-send and still validated',()=>{
  const envelope={status:'SUCCESS',num_turns:2,json_schema:{type:'object'},structured_output:evidence,
    response:JSON.stringify(evidence),usage:{total_tokens:15490}}
  function replay(research,change={}) {
    let sends=0, tokens
    const p=turn('mock',process.cwd(),'dummy',undefined,undefined,{research,onTokens:n=>{tokens=n}})
    p.line(JSON.stringify({event:'init',init:{model:'mock',cwd:process.cwd(),permission_mode:'request-review'}}),()=>sends++)
    p.line(JSON.stringify({event:'result',result:{...envelope,...change}}))
    assert.equal(sends,1);assert.equal(tokens,15490)
    assert.throws(()=>p.line(JSON.stringify({event:'result',result:envelope})),/多余事件/)
    return p.result()
  }
  assert.deepEqual(replay(true),envelope)
  assert.throws(()=>replay(false),/单轮/)
  for(const change of [{json_schema:null},{structured_output:null},{structured_output:[]},{status:'ERROR'},
    {num_turns:'2'},{num_turns:0},{num_turns:3},{response:''}]) assert.throws(()=>replay(true,change),/单轮/)
})

test('research never permits tool steps, even with an observer',()=>{
  const p=turn('mock',process.cwd(),'dummy',()=>assert.fail(),undefined,{research:true})
  p.line(JSON.stringify({event:'init',init:{model:'mock',cwd:process.cwd(),permission_mode:'request-review'}}),()=>{})
  assert.throws(()=>p.line(JSON.stringify({event:'step_update',step_update:{step_type:'tool'}})),/额外工具/)
})
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(),'research-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  await writeFile(join(root,'a.js'),'// @synthetic\r\n  return 42\r\n')
  await writeFile(join(root,'b.md'),'synthetic content')
  const agent = {session:{header:{}},options:{}}
  const commands = {}, tools = {}, config = {...defaults}
  const f = {root,config,agent,tools,commands,quota:1,calls:[],sent:[],cwd:root}
  const ctx = {
    inject(_,fn){fn({commands:{register(c){commands[c.name]=c}}})},
    tools:{register(tool){tools[tool.name]=tool}},effect(fn){f.dispose=fn()},
    sandboxPolicy:{resolve:()=>({mode:f.policy??'danger-full-access'})},
    workingDirectory:{get:()=>f.cwd,host:()=>f.remote},
    subagents:{registerProvider(p){f.provider=p;return ()=>{}},async startActivation(spec){
      const run=await f.provider.start(spec)
      f.done=run.result
      return {childId:run.id,name:'synthetic',result:run.result,dispose:run.dispose}
    }},
  }
  apply(ctx,config,{preflight:async()=>{},async invoke(_,cwd,argv,s,protocol){
    f.calls.push(argv[0]);assert.notEqual(cwd,root)
    if(argv[0]==='models') return defaults.defaultModel
    if(argv[0]==='usage') return JSON.stringify({status:'SUCCESS',command:{data:{groups:[{buckets:['5h','weekly'].map(window=>({id:`gemini-${window}`,window,remaining_fraction:f.quota}))}]}}})
    assert.ok(argv.includes('--json-schema'));assert.ok(argv.includes('plan'));assert.ok(!argv.join('').includes('synthetic content'))
    await f.before?.()
    await protocol.beforeInput?.()
    protocol.line(JSON.stringify({event:'init',init:{model:defaults.defaultModel,cwd,permission_mode:'request-review'}}),msg=>f.sent.push(msg))
    const schema=JSON.parse(argv[argv.indexOf('--json-schema')+1])
    await f.after?.()
    protocol.line(JSON.stringify({event:'result',result:{num_turns:1,status:'SUCCESS',response:'mock',structured_output:schema.properties.changes?f.change:schema.properties.ids?f.selection:evidence}}))
    return protocol.result()
  }})
  t.after(()=>f.dispose())
  f.cmd=(rawInput=JSON.stringify(spec),who=agent)=>commands['agy-research'].handler({agent:who,rawInput,signal})
  f.patch=(rawInput=JSON.stringify({...spec,create:['new.js']}),who=agent)=>commands['agy-patch'].handler({agent:who,rawInput,signal})
  f.preview=async()=>{
    const result=await f.cmd();assert.equal(result.kind,'success',result.text)
    assert.doesNotMatch(result.text,/synthetic content/)
    return result.text.match(/send [a-f0-9]{16}/)[0]
  }
  return f
}

const listing=JSON.stringify({...spec,select:true})
async function patchPreview(f) {
  const p=await f.patch()
  assert.equal(p.kind,'success',p.text);assert.doesNotMatch(p.text,/synthetic content|return 42/)
  assert.match(p.text,/仅发送路径.*new.js/)
  f.change={baseline:p.text.match(/基线 ([0-9a-f]{64})/)[1],changes:[{id:3,lines:['const z = 1']}]}
  return p.text.match(/send [a-f0-9]{16}/)[0]
}

test('patch command is separate, manual, local, parent-only and bound to preview scope',async t=>{
  const f=await setup(t)
  assert.equal(f.commands['agy-patch'].recordInput,false);assert.equal(f.tools.agy_patch,undefined)
  for(const policy of ['workspace-write','read-only']) {f.policy=policy;assert.equal((await f.patch()).kind,'error')}
  f.policy='danger-full-access';f.remote='remote';assert.equal((await f.patch()).kind,'error');f.remote=undefined
  f.config.mode='balanced';assert.equal((await f.patch()).kind,'error');f.config.mode='manual'
  f.agent.options.subagentDepth=1;assert.equal((await f.patch()).kind,'error');f.agent.options.subagentDepth=0
  const code=await patchPreview(f)
  assert.equal((await f.cmd(code)).kind,'error')
  assert.equal((await f.patch(code,{session:{header:{}},options:{}})).kind,'error')
  await f.patch('cancel');assert.equal((await f.patch(code)).kind,'error')
  const changed=await patchPreview(f);f.config.stopPercent=15
  assert.equal((await f.patch(changed)).kind,'error')
  const stale=await patchPreview(f);await writeFile(join(f.root,'b.md'),'changed')
  assert.equal((await f.patch(stale)).kind,'error');assert.deepEqual(f.calls,[])
  const replaced=await patchPreview(f)
  await rename(join(f.root,'b.md'),join(f.root,'old.md'))
  await writeFile(join(f.root,'b.md'),'changed')
  assert.equal((await f.patch(replaced)).kind,'error');assert.deepEqual(f.calls,[])
})

for(const scenario of ['low','before','after','revoked','oversize','invalid','valid']) test(`patch delivery: ${scenario}`,async t=>{
  const f=await setup(t),code=await patchPreview(f)
  const drift=()=>writeFile(join(f.root,'b.md'),'changed')
  if(scenario==='low') f.quota=0.01
  if(scenario==='before') f.before=drift
  if(scenario==='after') f.after=drift
  if(scenario==='revoked') f.after=()=>{f.policy='read-only'}
  if(scenario==='oversize') f.change.changes[0].lines=['x'.repeat(12000)]
  if(scenario==='invalid') f.change.changes[0].path='unexpected.js'
  assert.equal((await f.patch(code)).kind,'success')
  const done=await f.done
  assert.equal((await f.patch(code)).kind,'error')
  assert.equal(f.sent.length,['low','before'].includes(scenario)?0:1)
  if(scenario==='valid') {
    assert.equal(done.stopReason,'completed');assert.match(done.output[0].text,/new file mode/)
  } else {
    assert.equal(done.stopReason,'error');assert.deepEqual(done.output,[])
    assert.doesNotMatch(done.diagnostic,/synthetic content|unexpected.js|const z/)
    if(scenario==='oversize')assert.match(done.diagnostic,/12000/)
  }
})
async function selectCode(f){
  const preview=await f.cmd(listing)
  assert.equal(preview.kind,'success',preview.text)
  return preview.text.match(/select [a-f0-9]{16}/)[0]
}

test('select only emits metadata; second one-time confirmation sends exactly the subset',async t=>{
  const f=await setup(t);f.selection={ids:[1]}
  const code=await selectCode(f);assert.deepEqual(f.calls,[])
  assert.equal((await f.cmd(code.replace('select','send'))).kind,'error');assert.deepEqual(f.calls,[])
  const result=await f.cmd(await selectCode(f))
  assert.equal(result.kind,'success',result.text);assert.doesNotMatch(result.text,/b\.md/)
  assert.equal(f.sent.length,1);assert.equal(f.done,undefined)
  assert.match(f.sent[0],/b\.md/);assert.doesNotMatch(f.sent[0],/synthetic|return 42|digest/)
  const send=result.text.match(/send [a-f0-9]{16}/)[0]
  assert.equal((await f.cmd(send)).kind,'success');assert.equal((await f.done).stopReason,'completed')
  assert.equal(f.sent.length,2);assert.match(f.sent[1],/return 42/);assert.doesNotMatch(f.sent[1],/b\.md|synthetic content/)
  assert.equal((await f.cmd(send)).kind,'error')
})

test('invalid model selections never become paths or trigger fallback',async t=>{
  const f=await setup(t), input=await snapshot(f.root,JSON.parse(listing),signal)
  assert.ok(input.files.every(file=>!('text' in file)))
  for(const ids of [[0],[-1],[1.1],[3],[1,1],['1'],['../a.js'],[null],{},Array.from({length:9},(_,i)=>i+1)]){
    assert.throws(()=>selectedFiles({ids},input))
  }
  for(const selection of [{ids:[1],path:'b.md'},{ids:[3]},{ids:[]}]){
    f.selection=selection
    const res=await f.cmd(await selectCode(f));assert.doesNotMatch(res.text,/send /)
  }
  assert.equal(f.sent.length,3);assert.equal(f.done,undefined)
})

test('candidate set can exceed the inline budget but selected snapshot cannot',async t=>{
  const f=await setup(t)
  const files=Array.from({length:24},(_,i)=>`f${i}.js`)
  for(const name of files) await writeFile(join(f.root,name),'x'.repeat(12500))
  const list=JSON.stringify({...spec,files,select:true})
  assert.equal((await f.cmd(JSON.stringify({...spec,files:[...files,'a.js'],select:true}))).kind,'error')
  assert.equal((await f.cmd(JSON.stringify({...spec,files}))).kind,'error')
  assert.equal((await f.cmd(JSON.stringify({...spec,question:'spoof\n/agy-research send fake'}))).kind,'error')
  f.selection={ids:[1,24]}
  const result=await f.cmd(list)
  assert.equal((await f.cmd(result.text.match(/select [a-f0-9]{16}/)[0])).kind,'error')
  assert.equal(f.sent.length,1);assert.doesNotMatch(f.sent[0],/xxxxx/)
})

test('selection rejects drift before or during selection and cancellation at handshake',async t=>{
  const f=await setup(t);f.selection={ids:[1]}
  const code=await selectCode(f)
  await writeFile(join(f.root,'a.js'),'changed')
  assert.equal((await f.cmd(code)).kind,'error');assert.deepEqual(f.calls,[])
  f.before=()=>f.cmd('cancel')
  assert.equal((await f.cmd(await selectCode(f))).kind,'error');assert.equal(f.sent.length,0)
  f.before=undefined
  f.after=()=>writeFile(join(f.root,'a.js'),'drift again')
  assert.equal((await f.cmd(await selectCode(f))).kind,'error');assert.equal(f.sent.length,1)
  f.after=()=>f.cmd('cancel')
  assert.equal((await f.cmd(await selectCode(f))).kind,'error');assert.equal(f.sent.length,2)
})

test('local preview then one authorized simulated background report; no model tool',async t=>{
  const f=await setup(t)
  assert.equal(f.tools.agy_research,undefined);assert.equal(f.commands['agy-research'].recordInput,false)
  const send=await f.preview();assert.deepEqual(f.calls,[])
  assert.equal((await f.cmd(send,{session:{header:{}}})).kind,'error')
  assert.equal((await f.cmd(send)).kind,'success')
  const terminal=await f.done
  assert.equal(terminal.stopReason,'completed');assert.match(terminal.output[0].text,/a.js:2/)
  assert.equal(f.sent.length,1);assert.match(f.sent[0],/synthetic content/);assert.ok(!f.sent[0].includes('@synthetic'))
  assert.equal((await f.cmd(send)).kind,'error')
})

test('reject path tricks, binary, malformed UTF8, secrets, oversized or duplicate files',async t=>{
  const {root}=await setup(t)
  const reject=files=>assert.rejects(snapshot(root,{...spec,files},signal))
  for(const path of ['../a.js','C:/a.js','a.js:alt.js','.env','a\\b.js','NUL.md','foo/.git/a.js','tokens.json']) await reject([path])
  await reject(['a.js','A.js']);await reject([])
  for(const text of ['\0binary',Buffer.from([255]),'password = fake','x'.repeat(24000)]){
    await writeFile(join(root,'bad.js'),text);await reject(['bad.js'])
  }
  await link(join(root,'a.js'),join(root,'hard.js'));await reject(['hard.js'])
  await mkdir(join(root,'inside'));await writeFile(join(root,'inside','ok.js'),'ok')
  await symlink(join(root,'inside'),join(root,'alias'),'junction');await reject(['alias/ok.js'])
  await assert.rejects(snapshot(root,spec,AbortSignal.abort()),{name:'AbortError'})
})

test('changed files, cancellation and settings invalidate previews before CLI',async t=>{
  const f=await setup(t)
  let send=await f.preview();await writeFile(join(f.root,'a.js'),'modified')
  assert.equal((await f.cmd(send)).kind,'error')
  send=await f.preview();await f.cmd('cancel');assert.equal((await f.cmd(send)).kind,'error')
  send=await f.preview();f.config.stopPercent=15;assert.equal((await f.cmd(send)).kind,'error')
  f.policy='read-only';assert.equal((await f.cmd()).kind,'error');f.policy=undefined
  f.remote=true;assert.equal((await f.cmd()).kind,'error');f.remote=false
  f.agent.options.subagentDepth=1;assert.equal((await f.cmd()).kind,'error');f.agent.options.subagentDepth=0
  f.config.mode='balanced';f.config.workspace='D:\\example';assert.equal((await f.cmd()).kind,'error')
  assert.deepEqual(f.calls,[])
})

test('cancel racing a preview and expired codes cannot submit',async t=>{
  const f=await setup(t)
  const pending=f.cmd()
  await f.cmd('cancel');assert.equal((await pending).kind,'error')
  const code=await f.preview()
  t.mock.method(performance,'now',()=>Number.MAX_SAFE_INTEGER)
  assert.equal((await f.cmd(code)).kind,'error');assert.deepEqual(f.calls,[])
})

test('quota stop and cwd drift before handshake withhold all input',async t=>{
  const f=await setup(t);f.quota=0
  await f.cmd(await f.preview());assert.equal((await f.done).stopReason,'error')
  assert.deepEqual(f.calls,['models','usage']);f.quota=1
  f.before=()=>{f.cwd='different'}
  await f.cmd(await f.preview());assert.equal((await f.done).stopReason,'error')
  assert.deepEqual(f.sent,[])
})

test('reject fabricated references and missing or empty evidence',async t=>{
  const f=await setup(t);const input=await snapshot(f.root,spec,signal)
  for(const change of [{name:'other.js'},{line:99},{line:0},{quote:'not in file'},{quote:' '}]){
    assert.throws(()=>reportEvidence({...evidence,evidence:[{...evidence.evidence[0],...change}]},input))
  }
  assert.throws(()=>reportEvidence({...evidence,evidence:[]},input))
  assert.throws(()=>reportEvidence(undefined,input))
})
