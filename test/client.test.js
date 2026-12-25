import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { defaults, validateSettings } from '../router.js'
import { report } from '../policy.js'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
let moduleEntry
vm.runInNewContext(source, { window: { __ModuleLoader__: { load(entry) { moduleEntry = entry } } } })
// Exercise the module registration and pure editor contract only, not a substitute renderer.
const plugin = moduleEntry.factory(id => { assert.equal(id,'react'); return {Component:class {}} })
test('settings declare command dependencies and tolerate incomplete session snapshots', () => {
  assert.ok(plugin.inject.includes('remote') && plugin.inject.includes('remote.commands'))
  const select = plugin.editor.currentSession
  for (const snapshot of [null,{}, {byId:{a:null,b:{}}}]) assert.equal(select(snapshot),undefined)
  assert.equal(select({byId:{a:{id:'a',retainedBy:{mainView:0}},b:{id:'b',retainedBy:{mainView:1}}}}),'b')
})
const { plan, save } = plugin.editor
const state = { status: 'ready', writable: true, revision: 0, value: defaults }
const draft = (patch, approved) => ({ revision: 0, value: { ...defaults, ...patch }, approved })
const workspace = 'D:\\projects\\demo'
const auto = { mode: 'balanced', workspace }

test('quota panel reads only four bounded values through the human command', async () => {
  const text = report({ Gemini:{'5h':0.9957,weekly:0}, 'Claude/GPT':{weekly:1} })
  const signal = new AbortController().signal
  const remote = {commands:{execute(id,line,attachments,abort){
    assert.equal(id,'local'); assert.equal(line,'/agy-usage'); assert.equal(attachments.length,0); assert.equal(abort,signal)
    return {ok:true,value:{result:{kind:'success',text}}}
  }}}
  const rows = await plugin.editor.queryQuota(remote,'local',signal)
  assert.deepEqual(structuredClone(rows),[{group:'Gemini',values:[99.57,0]},{group:'Claude/GPT',values:[null,100]}])
  for (const bad of [text+' extra',text.replace('99.57','101.00'),text.replace('Gemini','other')]) {
    assert.throws(()=>plugin.editor.parseBalances(bad),/quotaError/)
  }
  for (const result of [{ok:false},{ok:true},{ok:true,value:{result:{kind:'error',text:'private'}}}]) {
    await assert.rejects(plugin.editor.queryQuota({commands:{execute:()=>result}},'local',signal),/quotaError/)
  }
})

test('quota errors expose only fixed diagnostic keys',async()=>{
  for(const key of ['queryLogin','queryNetwork','queryDenied','queryTimeout','queryFailed','queryBuild','unknown']) {
    const remote={commands:{execute:()=>({ok:true,value:{result:{kind:'error',text:`[${key}] private`}}})}}
    await assert.rejects(plugin.editor.queryQuota(remote,'local'),{message:key==='unknown'?'quotaError':key})
  }
})

test('legacy automatic authorization does not silently expand to workspace-write',async()=>{
  const old={...state,value:auto}, expanded={...auto,workspaceAuto:true}
  assert.equal(plan(old,null).value.workspaceAuto,false)
  assert.equal(plan(old,draft(expanded)).ready,false)
  assert.equal(plan(old,draft(expanded,workspace)).ready,true)
  assert.equal(plan({...state,value:expanded},draft(auto)).ready,true)
  assert.throws(()=>validateSettings({...auto,workspaceAuto:'true'}),/授权/)
})

test('registers the patch row with bilingual dictionaries and scoped cleanup', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(moduleEntry.id, manifest.name)
  assert.equal(manifest.exports['./client'], './client.js')
  assert.ok(manifest.files.includes('client.js'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager'))
  const dicts = new Map(), disposers = []
  let slot
  plugin.apply({
    locale: { register(ns, id, dict) { dicts.set(id, { ns, dict }); return () => dicts.delete(id) } },
    effect(register) { disposers.push(register()) },
    slots: {
      inject(name, register) { assert.equal(name, 'plugins.row.config'); disposers.push(register()) },
      register(options, component) { assert.equal(typeof component, 'function'); slot = options; return () => { slot = null } },
    },
  })
  assert.equal(slot.key, `${manifest.name}#local-agy-assistant`)
  assert.equal(slot.name, 'plugins.row.config')
  assert.equal(dicts.size, 2)
  for (const id of ['zh', 'en']) {
    const { ns, dict } = dicts.get(id)
    assert.equal(slot.locale, ns)
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(dicts.get('zh').dict).sort())
    assert.match(dict.consent, /Google/)
    assert.match(dict.quota, /agy_usage/)
    assert.match(dict.previewHint, /agy_preview/)
  }
  disposers.reverse().forEach(dispose => dispose())
  assert.equal(dicts.size, 0)
  assert.equal(slot, null)
})

test('browser validation agrees with the Host and uses the same fifteen Gemini IDs', () => {
  assert.deepEqual(structuredClone(plugin.editor.defaults), defaults)
  assert.equal(defaults.allowed.split(',').length, 15)
  for (const patch of [auto, { mode: 'preview' }, { mode: 'preview', workspace }, { workspace: '\\\\host\\share' },
    { workspace: 'D:/foo/../demo' }, { workspace: 'D:/foo/*' }, { workspace: 'relative' }, { workspace: 'C:/' },
    { allowed: '' }, { allowed: 'claude-opus-5-5-high' }, { defaultModel: 'gemini-4-carbon-xhigh' },
    { allowed: 'gemini-4-neon-low' }, { adaptive: false }, { stopPercent: 9 }, { stopPercent: 50, savePercent: 59 },
    { savePercent: 60 }, { savePercent: 10 }, { savePercent: 30.5 }, { stopPercent: '' }]) {
    const error = plan(state, draft(patch)).error
    if (error) assert.throws(() => validateSettings(patch), JSON.stringify(patch))
    else assert.doesNotThrow(() => validateSettings(patch), JSON.stringify(patch))
  }
})

test('preview needs a workspace but no consent; enabling or relocating automatic sharing requires separate consent', async () => {
  const writes = []
  const form = { state, mutate: async (...args) => { writes.push(structuredClone(args)); return true } }
  assert.equal(await save(form, draft({ mode: 'preview' })), 'invalidPath')
  assert.equal(await save(form, draft({ mode: 'preview', workspace })), 'saved')
  assert.deepEqual(writes.pop(), [[{ op: 'set', path: ['mode'], value: 'preview' }, { op: 'set', path: ['workspace'], value: workspace }], 0])
  for (const mode of ['balanced', 'economy', 'performance']) {
    assert.equal(await save(form, draft({ mode, workspace })), 'refused')
    assert.equal(await save(form, draft({ mode, workspace }, 'D:\\other')), 'refused')
  }
  form.state = { ...state, value: { ...defaults, mode: 'preview', workspace } }
  assert.equal(await save(form, draft(auto)), 'refused')
  assert.equal(writes.length, 0)
  assert.equal(await save(form, draft(auto, workspace)), 'saved')
  assert.deepEqual(writes.pop(), [[{ op: 'set', path: ['mode'], value: 'balanced' }], 0])
  form.state = { ...state, value: { ...defaults, ...auto } }
  const other = `${workspace}\\child`
  assert.equal(await save(form, draft({ ...auto, workspace: other }, workspace)), 'refused')
  assert.equal(writes.length, 0)
  assert.equal(await save(form, draft({ ...auto, workspace: other }, other)), 'saved')
  assert.equal(await save(form, draft(defaults)), 'saved')
  assert.deepEqual(writes.pop(), [[{ op: 'set', path: ['mode'], value: 'manual' }, { op: 'set', path: ['workspace'], value: '' }], 0])
})

test('stale, unavailable, read-only and unchanged drafts never mutate; refusals are not success', async () => {
  let calls = 0
  const form = { state, mutate: async () => { calls++; return false } }
  const edit = draft({ adaptive: false })
  assert.equal(await save(form, null), 'refused')
  for (const [patch, expected] of [[{ revision: 1 }, 'conflict'], [{ status: 'loading' }, 'unavailable'],
    [{ revision: undefined }, 'readonly'], [{ writable: false }, 'readonly']]) {
    assert.equal(await save({ ...form, state: { ...state, ...patch } }, edit), expected)
  }
  assert.equal(calls, 0)
  assert.equal(await save(form, edit), 'refused')
  assert.equal(calls, 1)
  assert.equal(await save({ state, mutate: async () => { throw Error('transport') } }, edit), 'failed')
})
