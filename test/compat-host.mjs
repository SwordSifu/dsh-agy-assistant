// Treat a pinned binary as unlisted in this isolated process. No inference.
import {createRequire} from 'node:module'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {compatibility} from '../compat.js'
import {identifyBinary,run} from '../cli.js'
const req=createRequire(join(process.env.DSH_INSTALL_DIR,'package.json'))
const ctx=new (req('@deepseek-ai/cordis').Context)()
const signal=AbortSignal.timeout(180000)
try {
  await ctx.plugin(req('@deepseek-ai/dsh-subprocess-local').default)
  const pinned=await identifyBinary(signal)
  assert.ok(pinned.version)
  const calls=[]
  const compat=compatibility(ctx.subprocess,{
    identify:async s=>({...await identifyBinary(s),version:undefined}),
    execute(...args){
      assert.ok(!args[4] && ['--version','models','usage'].includes(args[2][0]))
      calls.push(args[2][0]);return run(...args)
    },
  })
  const info=await compat.inspect(signal,()=>{})
  assert.equal(info.level,'basic');assert.equal(info.version,pinned.version)
  assert.deepEqual(calls,['--version','models','usage'])
  await assert.rejects(compat.invoker()(null,process.cwd(),['--print'],signal,{}),{code:'queryLevel'})
  assert.equal(calls.length,3)
  console.log(info.version,'unlisted path: signature, version, directory, quota OK; turn blocked')
} finally {await ctx.fiber.dispose()}
