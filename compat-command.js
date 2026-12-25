import { randomBytes } from 'node:crypto'

const check = ok => { if (!ok) throw Error('Invalid compatibility confirmation') }
const effect = '兼容级别仅适用于本 Host 的同一构建；仅当现有策略授权时才可委派。'

// One human confirmation per session and per transition. Replace the ticket before
// any await, so even a failed attempt consumes the code and supersedes older work.
export function compatCommand(authorize, inspect, promote) {
  const latest = new WeakMap()
  return {
    name:'agy-compat', recordInput:false, description:'检查 agy 兼容级别；逐级确认后发送固定虚构材料并消耗套餐',
    input:{hint:'留空检查，或 send 确认码 / cancel'},
    async handler({agent,rawInput,signal}) {
      const session = agent?.session
      const prior = latest.get(session)
      const ticket = {}
      let started = false
      try {
        latest.set(session,ticket)
        const cmd = rawInput.trim()
        if (cmd==='cancel') return {kind:'success',text:'已作废本会话待确认的操作，无法撤回已发送的请求。'}
        signal.throwIfAborted()
        const key = JSON.stringify(authorize(agent))
        check(key!==undefined)
        if (cmd) check(prior?.code && cmd===`send ${prior.code}` && prior.key===key && performance.now()<prior.until)
        const recheck = () => {
          try {
            signal.throwIfAborted()
            check(agent.session===session && latest.get(session)===ticket && (!cmd || performance.now()<prior.until))
            check(JSON.stringify(authorize(agent))===key)
          } catch { throw Error('Compatibility authorization expired') }
        }
        const info = await inspect(agent,signal)
        const {sha256,version,level} = info
        recheck()
        check(typeof sha256==='string' && /^[a-f0-9]{64}$/i.test(sha256))
        check(['basic','delegate','full','verified'].includes(level))
        const label = typeof version==='string' && /^v?\d+(?:\.\d+){1,3}$/.test(version) ? version : '未知版本'
        const status = `agy ${label} · SHA-256 ${sha256} · ${level}`
        const nextLevel = level==='basic' ? 'delegate' : level==='delegate' ? 'full' : undefined
        if (cmd) {
          check(nextLevel && prior.sha256===sha256 && prior.version===version && prior.level===level)
          started = true
          await promote(agent,signal,prior.info,nextLevel,recheck)
          return {kind:'success',text:`${status} → ${nextLevel} 验证通过。${effect}` +
            (nextLevel==='delegate' ? '如需验证 full，请重新运行 /agy-compat 并单独确认。' : '')}
        }
        if (!nextLevel) return {kind:'success',text:`${status}，无需额外验证。${effect}`}
        const code = randomBytes(8).toString('hex')
        Object.assign(ticket,{key,code,info,sha256,version,level,until:performance.now()+300000})
        return {kind:'success',text:[`${status} → ${nextLevel}（待确认，尚未发起推理）`,
          '本次仅验证这一级：使用默认 Helium High 向 Google 发送固定虚构材料，消耗一次套餐额度。',
          effect, `5 分钟内确认：/agy-compat send ${code}；放弃：/agy-compat cancel`].join('\n')}
      } catch {
        return {kind:'error',text:started ? '兼容验证未完成，可能已消耗套餐，不自动重试。请重新运行 /agy-compat 检查。' :
          '兼容检查或确认失败。请检查权限、构建和确认码有效期，重新运行 /agy-compat。'}
      } finally {
        if (!ticket.code && latest.get(session)===ticket) latest.delete(session)
      }
    },
  }
}
