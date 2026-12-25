import { queryMessages } from './cli.js'

// Only bounded, session-local metadata. Never keep the job, task text, response or error.
const limit = 50
const stages = {
  ...queryMessages,
  selection:'候选编号校验',
  baseline:'补丁基线复核', patch:'候选补丁校验', patchSize:'补丁回传超过 12000 字节，请缩小范围',
  protocol:'CLI 事件格式异常', unexpectedTool:'意外工具调用', cliExit:'CLI 非零退出',
  missingResult:'缺少最终事件', cliStatus:'CLI 未返回成功状态', turnCount:'轮数异常',
  emptyResponse:'缺少回答文本', missingSchema:'缺少结构化结果',
  low:'额度已达停止阈值', unknown:'额度未知', saving:'节约期难度不足', cap:'固定模型超过额度限制',
  admission:'后台接纳', authorization:'授权复核', preflight:'CLI 环境检查',
  catalog:'模型目录', quota:'额度查询', routing:'额度或选型限制', handshake:'CLI 启动或握手',
  submit:'尝试提交 CLI', response:'等待 CLI 结果', evidence:'快照引文校验', cleanup:'资源清理',
}

export function createStatistics() {
  const sessions = new WeakMap()
  function begin(session, kind, automatic, difficulty) {
    const started = performance.now()
    const item = {type:`${automatic?'自动':'手动'}${kind==='compat'?'兼容验证':kind==='patch'?'候选补丁':kind==='selection'?'清单选读':kind==='research'?'快照研究':kind==='review'?'审查':'方案'}`, stage:'admission',
      level:automatic?difficulty:undefined, submitted:false, model:null, tokens:null}
    let finished = false
    const submission=()=>item.submitted?'已交给本地 CLI，服务端消耗未知':item.stage==='submit'?'提交状态未知':'未提交材料'
    return {
      progress() {
        const route=item.model?`${item.model} · ${item.reason} · ${item.band}`:'尚未选定模型'
        return `${item.type} · ${stages[item.stage]} · ${submission()} · ${route} · 已用 ${Math.floor((performance.now()-started)/1000)} 秒`
      },
      stage(key) { item.stage = key },
      select({model,band,reason}) { Object.assign(item,{model,band,reason}) },
      submitted() { item.submitted=true; item.stage='response' },
      tokens(n) { if (Number.isSafeInteger(n) && n>=0) item.tokens=n },
      diagnostic() {
        const where = stages[item.stage] ?? '委派'
        return `Antigravity · 已停止：${where} · ${submission()}。主助手请继续，不自动重试。`
      },
      finish(outcome) {
        if (finished) return
        finished=true
        const rows = sessions.get(session) ?? []
        rows.unshift({...item,outcome,ms:Math.round(performance.now()-started),time:new Date().toISOString()})
        if (rows.length>limit) rows.pop()
        sessions.set(session,rows)
      },
    }
  }
  function report(session) {
    const rows=sessions.get(session) ?? []
    if (!rows.length) return '本会话暂无已结束的委派。预览、查询和接单前的拒绝不计入。'
    const count = outcome=>rows.filter(r=>r.outcome===outcome).length
    const lines=[`本会话最近 ${rows.length} 次委派（最多 ${limit} 次） · 成功 ${count('成功')} · 额度保护 ${count('额度保护')} · 失败 ${count('失败')} · 取消 ${count('取消')}`]
    const groups=Map.groupBy(rows.filter(r=>r.submitted),r=>r.model)
    for (const [model,group] of groups) {
      const known=group.filter(r=>r.tokens!==null)
      const tokens=known.length?`${known.reduce((sum,r)=>sum+BigInt(r.tokens),0n)} tokens（${known.length} 次有读数）`:'tokens 未知'
      const avg=Math.round(group.reduce((sum,r)=>sum+r.ms,0)/group.length)
      lines.push(`${model} · 交给 CLI ${group.length} 次 · 成功 ${group.filter(r=>r.outcome==='成功').length} 次 · 平均 ${avg} ms · ${tokens}`)
    }
    lines.push('最近记录（UTC；交给本地 CLI 不等于服务端已计费）')
    for (const r of rows.slice(0,8)) {
      const route=r.model?`${r.model} / ${r.band} / ${r.reason}`:'未选定模型'
      const stage=r.outcome==='成功'?'':` · ${stages[r.stage]}`
      const submission=r.submitted?'已交给 CLI':r.stage==='submit'?'提交状态未知':'未提交材料'
      lines.push(`${r.time} · ${r.type}${r.level?` L${r.level}`:''} · ${r.outcome}${stage} · ${submission} · ${route} · ${r.ms} ms · ${r.tokens??'?'} tokens`)
    }
    return lines.join('\n')
  }
  return {begin,report}
}
