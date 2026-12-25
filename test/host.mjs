import assert from 'node:assert/strict'
import * as plugin from '@local/dsh-agy-assistant'
import { defaults } from '../router.js'
import { run, scratch, streamArgs, checkCustomizations, identifyBinary } from '../cli.js'
import builds from '../builds.json' with {type:'json'}
import { defaultModel } from '../policy.js'

export async function verify(ctx, req, mode, signal) {
  assert(['host','smoke','blocked','--live-compat-two'].includes(mode))
  await ctx.plugin(req('@deepseek-ai/dsh-system-prompt').default)
  await ctx.plugin(req('@deepseek-ai/dsh-tools').default)
  await ctx.plugin(req('@deepseek-ai/dsh-commands').default)
  await ctx.plugin(req('@deepseek-ai/dsh-tool-registry-native'))
  let policy = 'read-only'
  let presentations=0
  ctx.provide('settings',{configure(){presentations++;return ()=>{presentations--}}})
  ctx.provide('sandboxPolicy',{resolve:()=>({mode:policy})})
  ctx.provide('workingDirectory',{get:()=>process.cwd(),host:()=>undefined,ensure:async()=>process.cwd()})
  ctx.provide('sessionProjections',{register(def){return {stateOf:()=>def.stateSchema.parse(def.init({},0))}}})
  await ctx.plugin(req('@deepseek-ai/dsh-subagent').SubagentRuntime)
  assert.deepEqual(Object.fromEntries(Object.entries(plugin.Config({})).map(([k,v])=>[k,v.get()])),defaults)
  const fiber = ctx.plugin(plugin)
  await fiber
  const schemas = ctx.tools.getAll()
  assert.equal(presentations,1)
  console.log('registered',schemas.map(s=>s.name));assert.equal(schemas.length,9)
  assert(ctx.subagents.getProvider('agy-assistant'))
  const agent = { session:{id:'synthetic',append(){}}, options:{subagentDepth:0} }
  const command = async (line='/agy-usage') => (await ctx.commands.execute(agent,line,[],signal))?.result
  assert.equal((await command()).kind,'error')
  assert.equal((await command('/agy-compat')).kind,'error')
  const invoke = (name, args={}) => ctx.tools.get(name).execute(args,{agent,signal})
  await assert.rejects(invoke('agy_usage'),/会话策略/)
  policy = 'danger-full-access'
  // Only in a dedicated test process: REMOVE trust for the pinned build, never add any.
  if(mode==='--live-compat-two') {
    const pinned=await identifyBinary(signal)
    assert.equal(pinned.version,'1.6.4')
    const index=builds.findIndex(b=>b.sha256===pinned.sha256)
    assert.ok(index>=0);builds.splice(index,1)
    assert.equal((await identifyBinary(signal)).version,undefined)
    for(const transition of ['basic → delegate','delegate → full']) {
      const preview=await command('/agy-compat')
      assert.ok(preview.kind==='success' && preview.text.includes(pinned.sha256) && preview.text.includes(transition))
      const confirmation=preview.text.match(/\/agy-compat send [0-9a-f]{16}/)?.[0]
      assert.ok(confirmation)
      const result=await command(confirmation)
      console.log(transition,result.kind,await invoke('agy_stats'))
      assert.ok(result.kind==='success' && result.text.includes(transition+' 验证通过'))
    }
    assert.ok((await command('/agy-compat')).text.includes(' · full'))
    await fiber.dispose();return
  }
  assert.match(await invoke('agy_stats'),/暂无/)
  await assert.rejects(invoke('agy_delegate',{material:'test',cwd:'C:\\'}),/参数/)
  await assert.rejects(invoke('agy_review',{material:'password=synthetic'}),/脱敏/)
  if (mode==='blocked') {
    await assert.rejects(checkCustomizations(),/检测到自定义/)
    await assert.rejects(invoke('agy_usage'),/检测到自定义/)
    await fiber.dispose()
    assert.equal(ctx.tools.getAll().length,0);assert.equal(presentations,0)
    const previewFiber=ctx.plugin(plugin,{mode:'preview',workspace:process.cwd()});await previewFiber
    await assert.rejects(invoke('agy_preview',{difficulty:4}),/检测到自定义/)
    assert.match(await invoke('agy_stats'),/暂无/)
    await previewFiber.dispose()
    assert.equal(ctx.tools.getAll().length,0);assert.equal(presentations,0)
    assert.equal(ctx.subagents.getProvider('agy-assistant'),undefined)
    assert(!(await ctx.systemPrompt.assemble()).sections.some(s=>s.name==='local-agy-assistant'))
    console.log('Blocked environment only: refused usage and preview; local stats, unload and reload OK')
    return
  }
  const status=await command('/agy-compat')
  assert.equal(status.kind,'success');assert.match(status.text,/ · verified/)
  console.log('verified build via /agy-compat')
  console.log('quota', await invoke('agy_usage'))
  assert.equal((await command('/agy-usage unexpected')).kind,'error')
  const panel=await command()
  assert.equal(panel.kind,'success'); assert.match(panel.text,/^Gemini 剩余：.*\nClaude\/GPT 剩余：/)
  console.log('settings command:',panel.text)
  console.log('models', (await invoke('agy_models')).split('\n').length - 1)
  await scratch(async cwd => {
    const ac = new AbortController(); let ready = false
    const capture = {line(raw) {
      const event=JSON.parse(raw)
      assert.equal(event.event,'init');assert.equal(event.init.model,defaultModel)
      assert.equal(event.init.permission_mode,'request-review');assert.equal(event.init.cwd,cwd)
      ready=true; ac.abort()
    }, result(){throw Error('unexpected normal completion')} }
    await assert.rejects(run(ctx.subprocess,cwd,streamArgs(defaultModel),ac.signal,capture), {name:'AbortError'})
    assert(ready); console.log('cancel after init, no prompt: OK')
  })
  if(mode==='smoke') {
    const result = await invoke('agy_review', {material:'请中文简答：// 编号从 1 开始，最多有 n 条。function allowed(id,n){return id>=1 && id<n}。给出一个边界反例和一行修正。'})
    console.log(result.slice(0,760));assert.match(result,/<=|≤/)
    console.log('after',await invoke('agy_usage'))
  }
  await fiber.dispose(); assert.equal(ctx.tools.getAll().length,0)
  assert.equal(await command(),undefined)
  assert.equal(presentations,0)
  assert.equal(ctx.subagents.getProvider('agy-assistant'),undefined)
  const again=ctx.plugin(plugin,{mode:'preview',workspace:process.cwd()}); await again
  const preview=await invoke('agy_preview',{difficulty:5})
  assert.match(preview,/未发送材料/);console.log(preview)
  assert.match(await invoke('agy_stats'),/暂无/)
  await assert.rejects(invoke('agy_assist',{difficulty:5,kind:'review',material:'test'}),/只预览/)
  await again.dispose(); assert.equal(ctx.tools.getAll().length,0);assert.equal(presentations,0)
  const after=await ctx.systemPrompt.assemble()
  assert(!after.sections.some(s=>s.name==='local-agy-assistant'))
  assert(!after.tools.some(t=>t.name.startsWith('agy_')))
  console.log('unload, reload, preview and prompt removal OK')
}
