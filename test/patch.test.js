import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir, readdir, symlink, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { preparePatch, patchSchema, prepareBatch, batchSchema } from '../patch.js'
import { matrix } from './patch-matrix.mjs'

const hash=text=>createHash('sha256').update(text).digest('hex')
const edit=(start,before,after)=>({start,before,after})
async function tempRoot(t) {
  const parent=await realpath(tmpdir()), root=await mkdtemp(join(parent,'agy-edit-'))
  t.after(async()=>{
    assert.equal(dirname(await realpath(root)),parent)
    assert.ok(root.startsWith(join(parent,'agy-edit-')))
    await rm(root,{recursive:true})
  })
  return root
}
async function fixture(t,text='alpha\nbeta\n') {
  const root=await tempRoot(t)
  const dir=join(root,'src'), name='src/demo.js', file=join(root,name)
  await mkdir(dir); await writeFile(file,text)
  const control=new AbortController(),spec={question:'Fix @boundary',files:[name]}
  const prepare=()=>preparePatch(root,spec,control.signal)
  return {prepare,control,spec,root,file,dir,name}
}

test('only IDs in schema; frozen request, host path and local digest',async t=>{
  const f=await fixture(t), p=await f.prepare()
  assert.deepEqual(Object.keys(JSON.parse(patchSchema).properties),['id','baseline','edits'])
  assert.ok(!p.message.includes('@') && !p.message.includes(f.root))
  assert.equal(JSON.parse(p.message.split('\n').at(-1)).baseline,p.baseline)
  f.spec.files[0]='other.js'
  const r=await p.candidate({id:1,baseline:p.baseline,edits:[edit(2,['beta'],['gamma'])]})
  assert.equal(r.name,f.name);assert.equal(r.original,hash('alpha\nbeta\n'))
  assert.equal(r.updated,hash('alpha\ngamma\n'));assert.equal(r.patchDigest,hash(r.patch))
  assert.deepEqual(await readdir(f.dir),['demo.js']);assert.equal(await readFile(f.file,'utf8'),'alpha\nbeta\n')
})

for(const [label,source,edits,expected] of [
  ['multiple offsets','a\nb\nc\nd\n',[edit(1,['a'],['aa','ab']),edit(3,['c','d'],['cd'])],'aa\nab\nb\ncd\n'],
  ['CRLF','头\r\n尾\r\n',[edit(2,['尾'],['新尾'])],'头\r\n新尾\r\n'],
  ['append without newline','a',[edit(1,['a'],['a','b'])],'a\nb'],
  ['shorten without newline','a\nb',[edit(1,['a','b'],['a'])],'a'],
  ['unchanged final line','a\r\nb',[edit(1,['a'],['z'])],'z\r\nb'],
  ['limited context','0\n1\n2\n3\n4\n5\n6\n7\n8\n',[edit(5,['4'],['FOUR'])],'0\n1\n2\n3\nFOUR\n5\n6\n7\n8\n'],
]) test(`Git round trip on separate copy: ${label}`,async t=>{
  const f=await fixture(t,source), copy=await fixture(t,source), p=await f.prepare()
  const r=await p.candidate({id:1,baseline:p.baseline,edits})
  const apply=gitApply(copy.root,r.patch)
  apply('--check');apply()
  const actual=await readFile(copy.file)
  assert.deepEqual(actual,Buffer.from(expected));assert.equal(hash(actual),r.updated)
  apply('--reverse');assert.deepEqual(await readFile(copy.file),Buffer.from(source))
  assert.equal(await readFile(f.file,'utf8'),source)
})

test('reject paths, drift, extra fields, invalid lines, unsafe or oversized edits',async t=>{
  const f=await fixture(t),p=await f.prepare(),ok=edit(1,['alpha'],['ok'])
  const reply={id:1,baseline:p.baseline,edits:[ok]}
  for(const extra of [{id:2},{baseline:'stale'},{path:'../other.js'},{edits:[]},{edits:[ok,ok]},
    {edits:[edit(2,['beta'],['z']),ok]},{edits:Array(17).fill(ok)}])
    await assert.rejects(p.candidate({...reply,...extra}))
  for(const bad of [{path:'x.js'},{start:0},{start:1.5},{before:['other']},{before:[]},{after:[]},
    ...['alpha','a\nb','a\rb','\0','\ud800','\u202E','password=fake','x'.repeat(24000)].map(s=>({after:[s]}))])
    await assert.rejects(p.candidate({...reply,edits:[{...ok,...bad}]}))
  await writeFile(f.file,'alpha\nBETA\n')
  await assert.rejects(p.recheck());await assert.rejects(p.candidate(reply))
  await writeFile(f.file,'alpha\nbeta\n');f.control.abort()
  await assert.rejects(p.candidate(reply),{name:'AbortError'})
})

test('no lossy baseline conversion or selection fallback',async t=>{
  const f=await fixture(t)
  for(const text of ['\ufeffalpha','a\r\nb\n','a\rb','a\0b']) {
    await writeFile(f.file,text);await assert.rejects(f.prepare())
  }
  await writeFile(f.file,'ok');f.spec.select=true;await assert.rejects(f.prepare())
  delete f.spec.select;f.spec.files.push('other.js');await assert.rejects(f.prepare())
})

function gitApply(cwd,input) {
  const opts={cwd,input,env:{...process.env,GIT_CEILING_DIRECTORIES:dirname(cwd)}}
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE']) delete opts.env[key]
  return (...args)=>execFileSync('git',['-c','core.autocrlf=false','-c','core.whitespace=cr-at-eol','apply',...args,'-'],opts)
}

for(const {name,inputs,changes,expected} of matrix()) test(`batch Git round trip: ${name}`,async t=>{
  const root=await tempRoot(t), copy=await tempRoot(t)
  const files=Object.keys(inputs), targets=Object.keys(expected),create=targets.slice(files.length)
  assert.deepEqual(targets.slice(0,files.length),files)
  for(const dir of [root,copy]) {
    for(const path of targets)await mkdir(dirname(join(dir,path)),{recursive:true})
    for(const path of files)await writeFile(join(dir,path),inputs[path],{flag:'wx'})
  }
  const checkTree=async(dir,want)=>{
    for(const path of targets) {
      const data=readFile(join(dir,path))
      if(Object.hasOwn(want,path))assert.deepEqual(await data,Buffer.from(want[path]),path)
      else await assert.rejects(data,{code:'ENOENT'})
    }
  }
  const prepare=()=>prepareBatch(root,{question:name,files,create},t.signal)
  const batch=await prepare()
  await batch.recheck()
  const result=await batch.candidate({baseline:batch.baseline,changes:changes.toReversed()})
  assert.equal(result.patchDigest,hash(result.patch))
  assert.deepEqual(result.changes.map(c=>c.id),changes.map(c=>c.id))
  for(const c of result.changes) {
    assert.equal(c.name,targets[c.id-1]);assert.equal(c.updated,hash(expected[c.name]))
    assert.equal(c.original,c.create?null:hash(inputs[c.name]))
  }
  const apply=gitApply(copy,result.patch)
  apply('--check');apply();await checkTree(copy,expected)
  apply('--reverse','--check');apply('--reverse');await checkTree(copy,inputs)
  if(targets.length===8) {
    assert.equal(changes.flatMap(c=>c.edits).length,16)
    const overflow=structuredClone(changes)
    overflow[0].edits.splice(1,0,edit(2,['export const b1 = 2;'],['export const b1 = 20;']))
    const again=await prepare()
    await assert.rejects(again.candidate({baseline:again.baseline,changes:overflow}))
  }
  await checkTree(root,inputs)
})

async function batch(t) {
  const f=await fixture(t)
  await writeFile(join(f.dir,'second.js'),'one\r\ntwo')
  f.spec.files.push('src/second.js'); f.spec.create=['src/新建.js']
  const prepare=()=>prepareBatch(f.root,f.spec,f.control.signal)
  const changes=[{id:3,lines:['export const n = 3']},{id:1,edits:[edit(1,['alpha'],['a'])]},
    {id:2,edits:[edit(2,['two'],['three'])]}]
  return {...f,prepare,changes}
}

test('batch: two edits and a creation apply and reverse together in host order',async t=>{
  const f=await batch(t),copy=await batch(t),p=await f.prepare()
  assert.equal(JSON.parse(batchSchema).properties.changes.maxItems,8)
  const manifest=JSON.parse(p.message.split('\n').at(-1)).files
  assert.deepEqual(manifest[2],{id:3,name:'src/新建.js',create:true})
  f.spec.create[0]='other.js';f.spec.files.reverse()
  await p.recheck()
  const result=await p.candidate({baseline:p.baseline,changes:f.changes})
  assert.deepEqual(result.changes.map(c=>c.id),[1,2,3])
  assert.equal(result.patchDigest,hash(result.patch));assert.equal(result.changes[2].original,null)
  const apply=gitApply(copy.root,result.patch)
  apply('--check');apply()
  for(const {id,name,updated} of result.changes) {
    const data=await readFile(join(copy.root,name))
    assert.equal(hash(data),updated)
    assert.equal(data.toString(),['a\nbeta\n','one\r\nthree','export const n = 3\n'][id-1])
  }
  apply('--reverse')
  for(const item of [copy,f]) {
    assert.deepEqual((await readdir(item.dir)).sort(),['demo.js','second.js'])
    assert.equal(await readFile(item.file,'utf8'),'alpha\nbeta\n')
    assert.equal(await readFile(join(item.dir,'second.js'),'utf8'),'one\r\ntwo')
  }
})

test('batch: reject unsafe targets, aliases, missing parents, hardlinks and junctions',async t=>{
  const f=await batch(t)
  await symlink(f.dir,join(f.root,'alias'),'junction')
  for(const name of ['../x.js','src/DEMO.js','src/second.js','src/a.js:ads.js','src/NUL.js','src/a.exe',
    '.git/hooks/a.js','alias/x.js','missing/x.js','src/secret.js','src/a\\b.js']) {
    f.spec.create=[name];await assert.rejects(f.prepare(),undefined,name)
  }
  f.spec.create=['src/A.js','src/a.js'];await assert.rejects(f.prepare())
  f.spec.create=Array.from({length:7},(_,i)=>`src/${i}.js`);await assert.rejects(f.prepare())
  f.spec.create=[];await link(f.file,join(f.dir,'hard.js'));await assert.rejects(f.prepare())
})

test('batch: no partial result, mixed operation, stale target binding or replay',async t=>{
  const f=await batch(t),[add,first,second]=f.changes,old=await f.prepare()
  f.spec.create=['src/different.js']
  const p=await f.prepare();assert.notEqual(p.baseline,old.baseline)
  await assert.rejects(p.candidate({baseline:old.baseline,changes:[add]}))
  for(const bad of [first,{...second,id:9},{...add,name:'other.js'},{...add,id:2},{...first,id:3},
    {...second,edits:[edit(2,['bad'],['x'])]},...['','x\ny','password=fake','\0','x'.repeat(24000)].map(s=>({id:3,lines:[s]}))]) {
    const q=await f.prepare()
    await assert.rejects(q.candidate({baseline:q.baseline,changes:[first,bad]}))
    await assert.rejects(q.candidate({baseline:q.baseline,changes:[first]}))
  }
  assert.deepEqual((await readdir(f.dir)).sort(),['demo.js','second.js'])
})

test('batch: reject drift even in untouched inputs and previously absent targets',async t=>{
  const f=await batch(t),p=await f.prepare()
  await writeFile(join(f.dir,'second.js'),'one\r\nTWO')
  await assert.rejects(p.candidate({baseline:p.baseline,changes:[f.changes[1]]}))
  const q=await f.prepare();await writeFile(join(f.dir,'新建.js'),'taken')
  await assert.rejects(q.recheck());await assert.rejects(f.prepare())
  assert.equal(await readFile(join(f.dir,'新建.js'),'utf8'),'taken')
})

test('batch: parallel deliveries admit one; cancellation during validation yields nothing',async t=>{
  const f=await batch(t),p=await f.prepare(),reply={baseline:p.baseline,changes:f.changes}
  const results=await Promise.allSettled([p.candidate(reply),p.candidate(reply)])
  assert.deepEqual(results.map(x=>x.status),['fulfilled','rejected'])
  const q=await f.prepare(),pending=q.candidate(reply);f.control.abort()
  await assert.rejects(pending,{name:'AbortError'})
})

test('batch: aggregate result byte and edit limits apply across targets',async t=>{
  const f=await batch(t)
  await writeFile(f.file,'alpha\n'+'b'.repeat(14000)+'\n')
  const p=await f.prepare()
  await assert.rejects(p.candidate({baseline:p.baseline,changes:[f.changes[1],{id:3,lines:['z'.repeat(11000)]}]}))
  await writeFile(f.file,'a\n'.repeat(16))
  const q=await f.prepare(),edits=Array.from({length:16},(_,i)=>edit(i+1,['a'],['b']))
  await assert.rejects(q.candidate({baseline:q.baseline,changes:[{id:1,edits},f.changes[0]]}))
})

test('batch: no concurrent preflight and delivery, no overwrite after a successful preflight',async t=>{
  const f=await batch(t),p=await f.prepare(),reply={baseline:p.baseline,changes:f.changes}
  const checking=p.recheck()
  await assert.rejects(p.candidate(reply));await checking
  const target=join(f.dir,'新建.js')
  await writeFile(target,'owned',{flag:'wx'})
  await assert.rejects(p.candidate(reply));await assert.rejects(p.recheck())
  assert.equal(await readFile(target,'utf8'),'owned')
})

test('batch: new file only in reply, frozen target and unchanged source',async t=>{
  const f=await batch(t),p=await f.prepare(),copy=await batch(t)
  const result=await p.candidate({baseline:p.baseline,changes:[f.changes[0]]})
  assert.equal(result.changes.length,1);assert.equal(result.changes[0].id,3)
  const apply=gitApply(copy.root,result.patch)
  apply('--check');apply()
  assert.equal(await readFile(join(copy.dir,'新建.js'),'utf8'),'export const n = 3\n')
  assert.equal(await readFile(copy.file,'utf8'),'alpha\nbeta\n')
  apply('--reverse');assert.deepEqual((await readdir(copy.dir)).sort(),['demo.js','second.js'])
})
