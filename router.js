// Ordered policy preferences, not a claim about measured price or latency.
const efforts = ['low', 'medium', 'high', 'xhigh']
const family = (prefix, count = 4) => efforts.slice(0, count).map(effort => `${prefix}-${effort}`)
const helium = family('gemini-helium')
const hydrogen = family('gemini-4-hydrogen')
const upper = [...family('gemini-4-neon'), ...family('gemini-4-carbon', 3)]
const tiers = [...helium, ...hydrogen, ...upper]
// One quota rank per effort, not per model. Resolve alternatives before submission only.
const ranks = [...helium.map((id, i) => [id, hydrogen[i]]), ...upper.map(id => [id])]
const claude = /^claude-(?:opus|sonnet)-5-5-(?:low|medium|high|xhigh)$/
const targets = {
  economy:     [0, 1, 2, 3, 6],
  balanced:    [0, 2, 5, 6, 9],
  performance: [1, 3, 6, 9, 10],
}

export const defaults = Object.freeze({
  mode: 'manual', workspace: '', allowed: tiers.join(','), defaultModel: 'gemini-helium-high',
  adaptive: true, stopPercent: 10, savePercent: 30, workspaceAuto: false,
})

function workspacePath(value) {
  if (typeof value !== 'string') throw Error('工作区必须是字符串。')
  const path = value.trim().replaceAll('/', '\\')
  if (!path) return ''
  const drive = /^[A-Za-z]:\\/.test(path)
  const unc = path.startsWith('\\\\')
  const parts = path.slice(drive ? 3 : 2).split('\\')
  if (parts.at(-1) === '') parts.pop()
  if ((!drive && !unc) || (unc && parts.length < 2) ||
      parts.some(p => !p || /[<>:"|?*\x00-\x1f]|[. ]$/.test(p))) {
    throw Error('工作区必须是精确的 Windows 绝对路径，不允许通配符或相对路径段。')
  }
  return path
}

export function validateSettings(settings = {}) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error('路由设置必须是对象。')
  const { mode, workspace, allowed, defaultModel, adaptive, stopPercent, savePercent, workspaceAuto } = { ...defaults, ...settings }
  if (typeof workspaceAuto !== 'boolean') throw Error('工作区自动委派授权必须是布尔值。')
  if (!['manual', 'preview', 'balanced', 'economy', 'performance'].includes(mode)) throw Error('路由模式无效。')
  const path = workspacePath(workspace)
  if (mode !== 'manual' && !path) throw Error('请指定自动委派或预览的工作区绝对路径。')
  if (typeof allowed !== 'string') throw Error('白名单必须是逗号分隔的 Gemini 模型 ID。')
  const ids = [...new Set(allowed.split(',').map(id => id.trim()))]
  if (ids.some(id => !tiers.includes(id))) throw Error('白名单只能包含受支持的完整 Gemini 档位 ID。')
  if (!ids.includes(defaultModel)) throw Error('默认模型须为白名单中的 Gemini 档位。')
  if (typeof adaptive !== 'boolean') throw Error('自动选档必须是布尔值。')
  if (!Number.isInteger(stopPercent) || stopPercent < 10 || stopPercent > 50 ||
      !Number.isInteger(savePercent) || savePercent <= stopPercent || savePercent >= 60) {
    throw Error('停止阈值必须是 10–50 的整数，节约阈值必须是大于停止阈值且小于 60 的整数。')
  }
  return { mode, workspace: path, allowed: ids.join(','), defaultModel, adaptive, stopPercent, savePercent, workspaceAuto }
}

export class QuotaStop extends Error {
  constructor(stage,message) { super(message); this.stage=stage }
}

function quotaBand(quotas, group, { stopPercent, savePercent }) {
  const windows = ['5h', 'weekly'].map(key => quotas?.[group]?.[key])
  if (windows.some(n => !Number.isFinite(n) || n < 0 || n > 1)) throw new QuotaStop('unknown',`${group} 额度未知，未委派。`)
  const remaining = Math.min(...windows)
  if (remaining <= stopPercent / 100) throw new QuotaStop('low',`${group} 剩余额度不超过 ${stopPercent}%，未委派。`)
  return remaining <= savePercent / 100 ? 'save' : remaining <= 0.6 ? 'normal' : 'ample'
}

export function route({ settings, models, quotas, difficulty, model, automatic = false } = {}) {
  const config = validateSettings(settings)
  if (typeof automatic !== 'boolean') throw Error('自动委派标记无效。')
  if (automatic && config.mode === 'manual') throw Error('手动模式不允许自动委派。')
  if (automatic && model !== undefined) throw Error('自动委派不允许指定模型。')
  if (automatic || difficulty !== undefined) {
    if (!Number.isInteger(difficulty) || difficulty < 0 || difficulty > 5) throw Error('任务难度必须是 0–5 的整数。')
    if (!difficulty) throw Error('难度为 0，不委派。')
  }
  const ids = config.allowed.split(',')
  const available = id => Array.isArray(models) && models.includes(id)
  if (!automatic) {
    const id = model === undefined ? config.defaultModel : model
    if (typeof id !== 'string' || !available(id)) throw Error('指定模型不可用，未委派。')
    const thirdParty = claude.test(id)
    if (!thirdParty && !ids.includes(id)) throw Error('指定模型不在 Gemini 白名单内。')
    const band = quotaBand(quotas, thirdParty ? 'Claude/GPT' : 'Gemini', config)
    return { model: id, reason: model === undefined ? '手动委派，使用默认模型' : '手动指定模型', band }
  }

  const band = quotaBand(quotas, 'Gemini', config)
  if (band === 'save' && difficulty < 3) throw new QuotaStop('saving','节约额度期间仅自动委派难度 ≥3 的任务。')
  const cap = band === 'save' ? 2 : band === 'normal' && difficulty < 5 ? 7 : ranks.length - 1
  if (!config.adaptive) {
    if (ranks.findIndex(group => group.includes(config.defaultModel)) > cap) throw new QuotaStop('cap','固定模型超过当前额度允许的档位，未委派。')
    if (!available(config.defaultModel)) throw Error('固定模型不可用，未委派。')
    return { model: config.defaultModel, reason: '关闭自动选档，使用固定模型', band }
  }
  const mode = config.mode === 'preview' ? 'balanced' : config.mode
  const target = targets[mode][difficulty - 1]
  const ceiling = Math.min(target, cap)
  for (let rank = ceiling; rank >= 0; rank--) {
    const selected = ranks[rank].find(id => ids.includes(id) && available(id))
    if (!selected) continue
    const reason = `${mode} 难度 ${difficulty}` + (target > cap ? '，额度限档' : '') +
      (rank < ceiling ? '，按白名单和可用目录降档' : '') +
      (selected !== ranks[rank][0] ? '，同档备选 Hydrogen' : '')
    return { model: selected, reason, band }
  }
  throw Error('白名单中没有符合难度和额度限制的可用模型。')
}
