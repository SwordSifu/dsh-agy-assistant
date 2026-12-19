import test from 'node:test'
import assert from 'node:assert/strict'
import { defaults, route, validateSettings } from '../router.js'
import { catalog, usage } from '../policy.js'

const claude = 'claude-sonnet-5-5-high'
const models = catalog([...defaults.allowed.split(','), claude].join('\n'))
const quota = (short, week = 1) => ({ Gemini: { '5h': short, weekly: week } })
const settings = { mode: 'balanced', workspace: 'D:\\example' }
const auto = (difficulty, n, options = {}, input = {}) => route({
  automatic: true, settings: { ...settings, ...options }, models, quotas: { Gemini: { '5h': 1, weekly: n } }, difficulty, ...input,
})

test('defaults and normalized flat settings', () => {
  assert.deepEqual(validateSettings(), defaults)
  assert.equal(models.length, 16)
  const id = defaults.defaultModel
  const config = validateSettings({ ...settings, workspace: ' D:/example ', allowed: ` ${id}, ${id}` })
  assert.equal(config.workspace, settings.workspace)
  assert.equal(config.allowed, id)
  validateSettings({ ...settings, workspace: '\\\\host\\share\\dir' })
  validateSettings({ ...settings, workspace: 'D:\\', stopPercent: 50, savePercent: 59 })
})

test('invalid workspaces, thresholds, allowlists and defaults fail closed', () => {
  for (const workspace of ['', 'D:foo', '/tmp', '\\foo', 'D:/dir/**', 'D:/../foo', '\\\\host', '\\\\?\\C:\\foo']) {
    assert.throws(() => validateSettings({ mode: 'preview', workspace }), /工作区/)
  }
  for (const bad of [null, [], { mode: 'auto' }, { adaptive: 'false' }, { stopPercent: 9 },
    { stopPercent: 51, savePercent: 55 }, { savePercent: 10 }, { savePercent: 60 },
    { savePercent: 29.5 }, { stopPercent: '10' }, { defaultModel: claude }, { allowed: '' },
    { allowed: `${defaults.allowed},${claude}` }, { allowed: 'gemini-4-carbon-xhigh' }, { allowed: models[0] }]) {
    assert.throws(() => validateSettings(bad))
  }
})

test('manual requests pin exact IDs and use only their own quota group', () => {
  const input = { models, quotas: quota(0.11) }
  assert.equal(route(input).model, defaults.defaultModel)
  assert.equal(route({ ...input, model: models[10] }).model, models[10])
  assert.throws(() => route({ ...input, model: claude }), /Claude\/GPT/)
  const quotas = usage(JSON.stringify({ status: 'SUCCESS', command: { data: { groups: [{
    buckets: ['weekly', '5h'].map(window => ({ id: `3p-${window}`, window, remaining_fraction: 0.9 })),
  }] } } }))
  const request = { models, quotas, settings: { allowed: defaults.defaultModel } }
  assert.equal(route({ ...request, model: claude }).model, claude)
  assert.throws(() => route(request), /Gemini/)
  assert.throws(() => route({ ...request, model: models[0] }), /白名单/)
  for (const model of [null, '', 'unknown', 'claude-opus-5-5-high']) {
    assert.throws(() => route({ ...input, model }), /不可用/)
  }
})

test('unknown or depleted window blocks both paths, even with custom thresholds', () => {
  for (const n of [undefined, null, '1', NaN, Infinity, -1, 1.01, 0, 0.1]) {
    assert.throws(() => route({ models, quotas: quota(n) }), /额度/)
    assert.throws(() => auto(5, n), /额度/)
  }
  const custom = { stopPercent: 29, savePercent: 55 }
  assert.throws(() => auto(5, 0.29, custom), /29%/)
  assert.equal(auto(5, 0.55, custom).band, 'save')
  assert.equal(auto(5, 0.55001, custom).band, 'normal')
})

test('no automatic overrides or invalid difficulty', () => {
  assert.throws(() => auto(5, 1, { mode: 'manual' }), /手动/)
  for (const model of [claude, models[1]]) assert.throws(() => auto(5, 1, {}, { model }), /指定/)
  for (const value of [undefined, 0, -1, 2.1, '3', 6]) assert.throws(() => auto(value, 1), /难度/)
})

test('saving caps Helium High; normal allows Carbon only at difficulty 5', () => {
  for (const d of [1, 2]) assert.throws(() => auto(d, 0.3), /节约/)
  for (const d of [3, 4, 5]) assert.equal(auto(d, 0.3).model, defaults.defaultModel)
  const fast = { mode: 'performance' }
  assert.equal(auto(4, 0.6, fast).model, 'gemini-4-neon-xhigh')
  assert.equal(auto(5, 0.6, fast).model, 'gemini-4-carbon-high')
  assert.equal(auto(4, 0.60001, fast).model, 'gemini-4-carbon-medium')
})

test('preview simulates balanced; policy modes differ and only adaptive may step down', () => {
  for (let d = 1; d <= 5; d++) assert.deepEqual(auto(d, 1, { mode: 'preview' }), auto(d, 1))
  assert.equal(auto(5, 1, { mode: 'economy' }).model, 'gemini-4-neon-high')
  assert.equal(auto(5, 1).model, 'gemini-4-carbon-medium')
  const limited = auto(5, 1, { allowed: defaults.defaultModel })
  assert.equal(limited.model, defaults.defaultModel)
  assert.match(limited.reason, /降档/)
  assert.throws(() => auto(1, 1, {}, { models: [claude, models[10]] }), /可用/)
  const fixed = { adaptive: false, defaultModel: 'gemini-4-carbon-high' }
  assert.equal(auto(4, 1, fixed).model, fixed.defaultModel)
  assert.throws(() => auto(4, 0.6, fixed), /超过/)
  assert.throws(() => auto(5, 0.3, fixed), /超过/)
  assert.throws(() => auto(5, 1, fixed, { models: models.slice(0, 10) }), /不可用/)
})

test('exact Helium IDs and three routing tables retain all upper ranks', () => {
  const h = ['low','medium','high','xhigh'].map(e => `gemini-helium-${e}`)
  assert.deepEqual(catalog([...h,'gemini-4-helium-high','gemini-helium-max','gemini-pro-orchestrator'].join('\n')), h)
  assert.equal(defaults.defaultModel, h[2])
  for (const [mode, expected] of Object.entries({
    economy: [...h,'gemini-4-neon-high'],
    balanced: [h[0],h[2],'gemini-4-neon-medium','gemini-4-neon-high','gemini-4-carbon-medium'],
    performance: [h[1],h[3],'gemini-4-neon-high','gemini-4-carbon-medium','gemini-4-carbon-high'],
  })) assert.deepEqual(expected.map((_, i) => auto(i+1, 1, {mode}).model), expected)
})

test('Hydrogen is a same-rank alternative only for adaptive selection', () => {
  const old = 'gemini-4-hydrogen-high'
  const missing = models.filter(id => id !== defaults.defaultModel)
  assert.equal(auto(2, 1, {}, {models:missing}).model, old)
  assert.equal(auto(2, 1, {allowed:old, defaultModel:old}).model, old)
  assert.equal(auto(2, 1, {allowed:defaults.defaultModel+',gemini-helium-medium'}, {models:missing}).model, 'gemini-helium-medium')
  assert.throws(() => auto(2, 1, {adaptive:false}, {models:missing}), /不可用/)
  assert.throws(() => route({models:missing,quotas:quota(1)}), /不可用/)
  assert.equal(auto(3, .3, {adaptive:false,defaultModel:old}).model, old)
  for (const defaultModel of ['gemini-helium-xhigh','gemini-4-hydrogen-xhigh'])
    assert.throws(() => auto(3, .3, {adaptive:false,defaultModel}), /超过/)
})
