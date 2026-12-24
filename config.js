import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { apply as mount, foldTurn, initialTurn } from './index.js'
import { defaults } from './router.js'
export { name, inject } from './index.js'

// A linked package lives outside node_modules. Resolve against Desktop itself,
// not the session's cwd, a profile copy of Cordis, or an npm installation.
if (!process.versions.electron) throw Error('此构建需要 DSH Desktop。')
const host = createRequire(join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json'))
const z = host('@deepseek-ai/schemastery')
const { z: schema } = host('zod')
export const Config = z.object({
  mode: z.union(['manual','preview','economy','balanced','performance']).default(defaults.mode).volatile(),
  workspace: z.string().default('').volatile(),
  workspaceAuto: z.boolean().default(false).volatile(),
  allowed: z.string().default(defaults.allowed).volatile(),
  defaultModel: z.string().default(defaults.defaultModel).volatile(),
  adaptive: z.boolean().default(true).volatile(),
  stopPercent: z.number().step(1).min(10).max(50).default(10).volatile(),
  savePercent: z.number().step(1).min(11).max(59).default(30).volatile(),
})

export async function apply(ctx, config) {
  const projection = await ctx.sessionProjections.register({
    key:'localAgyTurn', stateVersion:1, init: initialTurn, apply: foldTurn,
    stateSchema:schema.object({turn:schema.number().nullable(), user:schema.boolean(), first:schema.string().nullable()}),
  })
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({auto:false}, ctx.fiber))
  })
  mount(ctx, config, {projection})
}
