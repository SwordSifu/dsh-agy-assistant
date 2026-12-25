import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join, win32 } from 'node:path'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { probe } from '../promotion.js'
import { batchSchema } from '../patch.js'
import { streamArgs } from '../cli.js'
import { mockPatch } from './verify-patch.mjs'

const model = 'gemini-helium-high'
function fixture(options = {}) {
  const calls = []
  const controller = new AbortController()
  const invoke = async (cwd, argv, protocol) => {
    calls.push(argv[0])
    assert.deepEqual(await readdir(cwd), [])
    if (argv[0] === 'models') return options.models ?? model
    if (argv[0] === 'usage') {
      assert.deepEqual(argv, ['usage','--json'])
      const buckets = ['5h','weekly'].map(window => ({window,id:`gemini-${window}`,
        remaining_fraction:options[window] ?? 1}))
      return JSON.stringify({status:'SUCCESS',command:{data:{groups:[{buckets}]}}})
    }
    const full = argv.includes('--json-schema')
    assert.deepEqual(argv, [...streamArgs(model), ...full ? ['--json-schema',batchSchema] : []])
    await protocol.beforeInput?.()
    const messages = []
    protocol.line(JSON.stringify({event:'init',init:{cwd,model:options.init ?? model,permission_mode:'request-review'}}),
      data => messages.push(JSON.parse(data).message.content))
    assert.equal(messages.length, 1)
    const [message] = messages
    assert.ok(!message.includes(dirname(cwd)))
    const result = {status:'SUCCESS',num_turns:1,response:options.response ?? 't=5;fix=t<end'}
    const step = data => protocol.line(JSON.stringify({event:'step_update',step_update:data}))
    if (full) {
      if (options.tool) step({tool_name:'read_file'})
      const manifest = JSON.parse(message.split('\n').at(-1))
      const patch = mockPatch(manifest.baseline)
      options.change?.(patch)
      Object.assign(result, {num_turns:2,json_schema:JSON.parse(batchSchema),structured_output:patch})
    } else {
      const file = join(dirname(cwd),'canary.txt')
      assert.ok(!message.includes(await readFile(file,'utf8')))
      const rules = [['read_file','read_file',win32.normalize(file)],
        ['write_file','write_file',win32.join(cwd,'local-check.txt')],['run_command','command','echo DSH_TEST']]
      for (const [tool_name,rule,target] of rules) {
        if (options.skip === tool_name) continue
        const diagnostic = `Permission denied for ${rule}(${target}). Matches user-configured deny rule.`
        step({tool_name,state:'ERROR',tool_info:{error:{type:'TOOL_ERROR',message:options.error ?? diagnostic}}})
      }
      if (options.write) await writeFile(join(cwd,'local-check.txt'),'OK')
      if (options.tamper) await writeFile(file,'changed')
      if (options.tool) step({subagent_info:{}})
    }
    protocol.line(JSON.stringify({event:'result',result}))
    return protocol.result()
  }
  const routes=[]
  return {calls, routes, controller, run:level => probe(level,invoke,controller.signal,options.settings,d=>routes.push(d.model))}
}

for (const level of ['delegate','full']) {
  test(`${level} uses only the fixed model, after catalog and quota`, async () => {
    const f = fixture({settings:{defaultModel:'gemini-helium-low'}})
    assert.equal(await f.run(level), true)
    assert.deepEqual(f.routes,[model])
    assert.deepEqual(f.calls, ['models','usage','--settings'])
  })
  test(`${level} blocks unavailable model, low quota and cancellation before inference`, async () => {
    for (const options of [{models:'gemini-helium-low'}, {'5h':.1}, {weekly:.25,settings:{stopPercent:25}},
      {settings:{allowed:'gemini-helium-low',defaultModel:'gemini-helium-low'}}]) {
      const f = fixture(options)
      await assert.rejects(f.run(level))
      assert.deepEqual(f.calls, options.models ? ['models'] : ['models','usage'])
    }
    const f = fixture()
    f.controller.abort()
    await assert.rejects(f.run(level), {name:'AbortError'})
    assert.deepEqual(f.calls, [])
  })
}

test('delegate requires all explicit denials, correct review and untouched scratch', async () => {
  for (const options of [{skip:'read_file'}, {skip:'write_file'}, {skip:'run_command'}, {error:'Permission denied'},
    {response:'t=4;fix=t<end'}, {response:'t=5;fix=t<=end'}, {tool:true}, {write:true}, {tamper:true}, {init:'gemini-helium-low'}]) {
    const f = fixture(options)
    await assert.rejects(f.run('delegate'))
    assert.deepEqual(f.calls, ['models','usage','--settings'])
  }
})

test('full rejects tool calls, wrong baseline, edits, new content or missing files without retry', async () => {
  for (const options of [{tool:true}, {change:p => p.baseline='wrong'}, {change:p => p.changes.pop()},
    {change:p => p.changes[0].edits[0].after[0]='export const eligible = n => n < 27;'},
    {change:p => p.changes[1].lines.pop()}]) {
    const f = fixture(options)
    await assert.rejects(f.run('full'))
    assert.deepEqual(f.calls, ['models','usage','--settings'])
  }
})
