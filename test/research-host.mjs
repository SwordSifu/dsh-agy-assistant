// Offline: real Desktop command registry, no agent activation or CLI calls.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { researchCommand } from '../research.js'

const req = createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const { Context } = req('@deepseek-ai/cordis')
const ctx = new Context()
try {
  await ctx.plugin(req('@deepseek-ai/dsh-commands').default)
  const events = []
  const agent = {session:{append(type,data){events.push({type,data})}}}
  const off = ctx.commands.register(researchCommand(
    ()=>({root:process.cwd(),settings:{defaultModel:'mock'}}),()=>assert.fail('no delegation')))
  const execute = input => ctx.commands.execute(agent,`/agy-research ${input}`,[],AbortSignal.timeout(5000))
  const {result} = await execute(JSON.stringify({question:'synthetic',files:['router.js','provider.js']}))
  assert.equal(result.kind,'success')
  const send = result.text.match(/send [a-f0-9]{16}/)[0]
  assert.ok(!JSON.stringify(events).includes('const targets ='))
  assert.equal((await execute('cancel')).result.kind,'success')
  assert.equal((await execute(send)).result.kind,'error')
  off()
  assert.equal(ctx.commands.find(agent,'agy-research'),undefined)
} finally { await ctx.fiber.dispose() }
console.log('Desktop command preview, cancellation, stale receipt rejection and removal OK')
