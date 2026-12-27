window.__ModuleLoader__.load({
  id: '@local/dsh-agy-assistant',
  factory(require) {
    const React = require('react')
    const locale = 'localAgyAssistant'
    const name = 'plugins.row.config'
    const key = '@local/dsh-agy-assistant#local-agy-assistant'
    const modes = ['manual', 'preview', 'balanced', 'economy', 'performance']
    const automatic = mode => modes.slice(2).includes(mode)
    const families = ['Helium', 'Hydrogen', 'Neon', 'Carbon']
    const tiers = families.map(family => ['low', 'medium', 'high', 'xhigh']
      .slice(0, family === 'Carbon' ? 3 : 4).map(effort => family === 'Helium' ? `gemini-helium-${effort}` : `gemini-4-${family.toLowerCase()}-${effort}`))
    const models = tiers.flat()
    const defaults = {
      mode: 'manual', workspace: '', allowed: models.join(','), defaultModel: 'gemini-helium-high',
      adaptive: true, stopPercent: 10, savePercent: 30, workspaceAuto: false,
    }
    const zh = {
      balance:'套餐剩余', refresh:'刷新额度', updating:'查询中（可等待 60 秒）…', updated:'更新于 ', hours:'5 小时', week:'每周', unknown:'未知',
      noSession:'请先打开一个本地会话，再返回此页。', restricted:'需要本地会话；受限模式还需可用的 Windows 沙箱。',
      quotaError:'未能更新额度。请在本地会话中输入 /agy-usage 检查。',
      queryTimeout:'查询超时。请检查网络或代理后再刷新。', queryLogin:'请在官方 agy CLI 重新登录。',
      queryDenied:'查询被拒绝。请检查会话权限、沙箱和账号访问权限。', queryNetwork:'连接失败。请检查网络、代理和证书。',
      queryFailed:'查询失败。请检查官方 CLI 版本和本地配置。',
      queryBuild:'请在本地完全访问主会话运行 /agy-compat 核验 CLI 构建。',
      workspaceAuto:'也允许在「工作区内修改」模式自动委派',
      sandboxHint:'将脱敏片段发送给 Google 并消耗额度。Windows ACL 仅部分限制写入，不隔离读取。只读会话不发起推理。',
      fullOnly:'自动委派仅限完全访问。', bothModes:'自动委派已覆盖完全访问和工作区内修改。',
      stale: '刷新失败，显示上次查询结果。',
      summary: '查看剩余额度、设置委派方式与 Gemini 档位', mode: '委派方式', workspace: '工作区绝对路径',
      manual: '仅手动', preview: '只预览', balanced: '自动 · 均衡', economy: '自动 · 节约', performance: '自动 · 性能优先',
      manualHint: '仅在明确要求时使用 agy_review 或 agy_delegate。工作区可留空。', previewHint: '用 agy_preview 指定难度（1–5）预览均衡策略，不发送工程材料。',
      scope: '仅匹配此工作区，不含子目录。最多同时运行 1 个任务，每轮最多自动委派 1 次。',
      consent: '我授权在以下工作区自动向 Google 发送脱敏工程问题和代码片段，并消耗套餐额度：',
      current: '已保存的委派方式：', active: '此工作区已获自动外发授权。改为「仅手动」并保存可关闭。',
      limitHint: '节约期仅自动委派难度 ≥3 的任务，最高 Helium / Hydrogen High；固定模型超限时不委派。',
      model: '默认模型', adaptive: '自动委派时按难度选档（关闭后固定使用默认模型）',
      allowed: '允许的 Gemini 档位', modelHint: '默认模型必须勾选。自动选档时同档优先 Helium，发送后不重试。Claude 仅限手动指定。',
      stop: '停止阈值 (%)', saveBand: '节约阈值 (%)',
      quota: '按 5 小时和每周剩余额度的较低值判断。达到节约阈值时限制自动委派，达到停止阈值或额度未知时不委派。可在顶部刷新额度，或在会话中用 agy_usage 查询。',
      invalidPath: '请输入精确的 Windows 绝对路径，不可包含通配符或相对路径段。',
      invalidModel: '请勾选至少一个受支持的 Gemini 档位，并从中选择默认模型。',
      invalidBand: '阈值须为整数：停止 10–50，节约高于停止且低于 60。', invalid: '配置无效，请重置后再试。',
      loading: '正在读取配置…', unavailable: '配置不可用。请确认插件已启用，再重新打开配置页。',
      readonly: '当前配置只读。', conflict: '配置已在其他位置更改。请放弃草稿后查看最新配置。',
      refused: '主机未接受更改。请检查配置或放弃草稿。', failed: '未能确认保存结果，请重新打开配置页核对。',
      reset: '恢复默认值', discard: '放弃草稿', dirty: '尚未保存', saving: '正在保存…', saved: '已保存', save: '保存',
    }
    const en = {
      balance:'Plan remaining', refresh:'Refresh quota', updating:'Checking (up to 60s)…', updated:'Updated ', hours:'5 hours', week:'Weekly', unknown:'Unknown',
      noSession:'Open a local session first, then return here.', restricted:'Use a local session. Restricted sessions require a Windows sandbox.',
      quotaError:'Could not update quota. Run /agy-usage in a local session.',
      queryTimeout:'Query timed out. Check your network or proxy before refreshing.', queryLogin:'Sign in again using the official agy CLI.',
      queryDenied:'Query denied. Check the session policy, sandbox and account permissions.', queryNetwork:'Connection failed. Check network, proxy and certificates.',
      queryFailed:'Query failed. Check the official CLI build and local configuration.',
      queryBuild:'Run /agy-compat in a local full-access main session to check this CLI build.',
      workspaceAuto:'Also allow automatic delegation in workspace-write sessions',
      sandboxHint:'Sends sanitized snippets to Google and uses quota. Windows ACL partially limits writes but does not isolate reads. Read-only sessions never run inference.',
      fullOnly:'Automatic delegation requires full access.', bothModes:'Automatic delegation covers full access and workspace-write.',
      stale: 'Refresh failed. Showing the previous result.',
      summary: 'Remaining quota, delegation and Gemini tiers', mode: 'Delegation', workspace: 'Absolute workspace path',
      manual: 'Manual only', preview: 'Preview only', balanced: 'Auto · Balanced', economy: 'Auto · Economy', performance: 'Auto · Performance',
      manualHint: 'Use agy_review or agy_delegate on explicit request only. The workspace is optional.', previewHint: 'Use agy_preview with a difficulty of 1–5 to preview balanced routing without sending project material.',
      scope: 'Exact workspace only, excluding subfolders. One task at a time, at most one automatic delegation per turn.',
      consent: 'I authorize automatic sharing of sanitized engineering questions and code snippets with Google, using plan quota, for this workspace:',
      current: 'Saved mode: ', active: 'Automatic sharing is authorized here. Select Manual only and save to stop it.',
      limitHint: 'Conservation allows only automatic tasks at difficulty 3+ up to Helium / Hydrogen High. A fixed model above the cap is refused.',
      model: 'Default model', adaptive: 'Choose a tier by difficulty for automatic tasks (off: use the default model)',
      allowed: 'Allowed Gemini tiers', modelHint: 'Include the default model. Adaptive routing prefers Helium at equal effort. No retries. Claude requires explicit manual selection.',
      stop: 'Stop at (%)', saveBand: 'Conserve at (%)',
      quota: 'The lower of the 5-hour and weekly balances determines when to limit automatic tasks or stop delegation. Unknown quota stops delegation. Use agy_usage for live balances.',
      invalidPath: 'Enter an exact absolute Windows path without wildcards or relative segments.',
      invalidModel: 'Allow at least one supported Gemini tier and pick an allowed default model.',
      invalidBand: 'Use integers: stop at 10–50, conserve above the stop threshold and below 60.', invalid: 'Invalid settings. Restore defaults and try again.',
      loading: 'Loading settings…', unavailable: 'Settings unavailable. Check that the plugin is enabled and reopen this page.',
      readonly: 'Settings are read-only.', conflict: 'Settings changed elsewhere. Discard this draft to see the latest settings.',
      refused: 'The host refused these changes. Check your settings or discard the draft.', failed: 'Save outcome unknown. Reopen this page to verify.',
      reset: 'Restore defaults', discard: 'Discard draft', dirty: 'Unsaved changes', saving: 'Saving…', saved: 'Saved', save: 'Save',
    }

    // This browser script cannot import the Host router. Keep validation in sync via contract tests.
    function validate({ mode, workspace, allowed, defaultModel, adaptive, stopPercent, savePercent, workspaceAuto }) {
      if (!modes.includes(mode) || typeof adaptive !== 'boolean' || typeof workspaceAuto !== 'boolean') return 'invalid'
      const path = workspace.trim().replaceAll('/', '\\')
      if (path || mode !== 'manual') {
        const drive = /^[A-Za-z]:\\/.test(path)
        const parts = path.slice(drive ? 3 : 2).split('\\')
        if (parts.at(-1) === '') parts.pop()
        if ((!drive && !(path.startsWith('\\\\') && parts.length >= 2)) ||
            parts.some(p => !p || /[<>:"|?*\x00-\x1f]|[. ]$/.test(p))) return 'invalidPath'
      }
      const ids = allowed.split(',').map(id => id.trim())
      if (!ids.includes(defaultModel) || ids.some(id => !models.includes(id))) return 'invalidModel'
      if (!Number.isInteger(stopPercent) || stopPercent < 10 || stopPercent > 50 ||
          !Number.isInteger(savePercent) || savePercent <= stopPercent || savePercent >= 60) return 'invalidBand'
    }

    function plan(state, draft) {
      const current = { ...defaults, ...state.value }
      const value = draft?.value ?? current
      const error = state.status !== 'ready' || !state.value ? 'unavailable'
        : !state.writable || !Number.isInteger(state.revision) ? 'readonly'
        : draft && draft.revision !== state.revision ? 'conflict' : validate(value)
      const consent = automatic(value.mode) && (!automatic(current.mode) || current.workspace !== value.workspace || (value.workspaceAuto && !current.workspaceAuto))
      const ops = Object.keys(defaults).filter(field => current[field] !== value[field])
        .map(field => ({ op: 'set', path: [field], value: value[field] }))
      const ready = !error && ops.length > 0 && (!consent || draft?.approved === value.workspace)
      return { value, error, consent, ops, ready }
    }

    async function save(form, draft) {
      const { ready, ops, error } = plan(form.state, draft)
      if (!ready) return error || 'refused'
      try {
        return await form.mutate(ops, draft.revision) === true ? 'saved' : 'refused'
      } catch {
        return 'failed'
      }
    }

    function parseBalances(text) {
      const rows = text.split('\n')
      if (rows.length !== 2) throw Error('quotaError')
      return ['Gemini','Claude/GPT'].map((group,i) => {
        const m = /^(Gemini|Claude\/GPT) 剩余：5 小时 (未知|\d{1,3}\.\d{2}%)，每周 (未知|\d{1,3}\.\d{2}%)$/.exec(rows[i])
        if (m?.[1] !== group) throw Error('quotaError')
        const values = m.slice(2).map(v => v === '未知' ? null : Number(v.slice(0,-1)))
        if (values.some(v => v > 100)) throw Error('quotaError')
        return { group, values }
      })
    }

    const errorKeys = ['queryTimeout','queryLogin','queryDenied','queryNetwork','queryFailed','queryBuild','restricted']
    async function queryQuota(remote, id, signal) {
      const response = await remote.commands.execute(id, '/agy-usage', [], signal)
      const result = response.ok && response.value?.result
      if (result?.kind !== 'success') {
        const text=typeof result?.text==='string'?result.text:''
        if (text.startsWith('请使用本地完全访问会话')) throw Error('restricted')
        throw Error(errorKeys.find(key=>text.startsWith(`[${key}]`)) ?? 'quotaError')
      }
      return parseBalances(result.text)
    }

    function Quota({ t, id, load }) {
      const { createElement:h, useRef, useState, useEffect } = React
      const pending = useRef(null)
      const [state,set] = useState({})
      async function refresh() {
        if (!id || pending.current) return
        const controller = pending.current = new AbortController()
        set(prev => ({ rows:prev.rows, time:prev.time, busy:true }))
        try {
          const rows = await load(id,controller.signal)
          if (!controller.signal.aborted) set({ rows, time:new Date().toLocaleString() })
        } catch (error) {
          const key=errorKeys.includes(error?.message)?error.message:'quotaError'
          if (!controller.signal.aborted) set(prev => key==='restricted' ? {error:key}
            : {rows:prev.rows,time:prev.time,error:key})
        } finally { if (pending.current === controller) pending.current = null }
      }
      useEffect(() => {
        const timer = setTimeout(refresh, 100)
        return () => { clearTimeout(timer); pending.current?.abort(); pending.current = null }
      }, [id,load])
      return h('fieldset', { 'aria-label':t('balance'), 'aria-busy':!!state.busy },
        h('div',{className:'agy-flex'},h('strong',null,t('balance')),
          state.time && h('small',{role:'status'},t('updated'),state.time),
          h('button',{type:'button',disabled:!id || state.busy,onClick:refresh},t(state.busy?'updating':'refresh'))),
        state.busy && !state.rows && h('progress',{'aria-label':t('updating')}),
        (!id || state.error) && h('small',{role:'status'},t(id ? state.error : 'noSession'),state.rows && ` ${t('stale')}`),
        state.rows && h('div',{className:'agy-grid'},...state.rows.map(({group,values}) =>
          h('div',{key:group},h('strong',null,group),...values.map((value,i) => {
            const label = t(i ? 'week' : 'hours')
            return h('div',{key:i,className:'agy-meter'},label,
              value === null ? h('span') : h('progress',{max:100,value,'aria-label':`${group} ${label}`}),
              h('span',null,value === null ? t('unknown') : value.toFixed(2)+'%'))
          })))))
    }

    const css = `
      .agy-settings .agy-meter {display:grid; grid-template-columns:auto 1fr 4.8em; align-items:center; gap:8px; margin-top:6px; font-size:13px; font-variant-numeric:tabular-nums}
      .agy-settings .agy-meter span {text-align:end}
      .agy-settings progress {display:block; min-width:0; width:100%; height:8px; accent-color:var(--dsw-alias-brand-primary)}
      .agy-settings {display:grid; gap:12px; font-size:14px; line-height:1.5; overflow-wrap:anywhere; color:var(--dsw-alias-label-primary)}
      .agy-settings .agy-grid {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr)); gap:12px}
      .agy-settings :is(fieldset,details) {min-width:0; margin:0; padding:12px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px}
      .agy-settings fieldset {display:grid; gap:10px}
      .agy-settings :is(select,input:not([type=checkbox]),button) {font:inherit; min-height:34px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); padding:4px 9px; background:var(--dsw-alias-bg-layer-1); color:inherit}
      .agy-settings :is(select,input:not([type=checkbox])) {display:block; box-sizing:border-box; margin-top:4px; width:100%; min-width:0}
      .agy-settings :is(summary,button:enabled,input[type=checkbox]:enabled) {cursor:pointer}
      .agy-settings input[type=checkbox] {accent-color:var(--dsw-alias-brand-primary); margin:0 5px 0 0; vertical-align:middle}
      .agy-settings :is(small,.agy-status) {display:block; font-size:13px; color:var(--dsw-alias-label-secondary)}
      .agy-settings .agy-flex {display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px}
      .agy-settings .agy-flex strong {min-width:86px}
      .agy-settings details > div {margin:8px 0}
      .agy-settings .agy-consent {padding:10px; border:1px solid var(--dsw-alias-state-warn-primary); border-radius:8px}
      .agy-settings code {display:block; white-space:pre-wrap; user-select:text}
      .agy-settings [role=alert] {color:var(--dsw-alias-state-error-primary)}
      .agy-settings button:disabled {opacity:.55}
      .agy-settings button:enabled:hover {background:var(--dsw-alias-bg-layer-2)}
      .agy-settings button:last-child {margin-inline-start:auto; border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary)}
    `

    // Only the quota widget depends on session state. Never let a failed hook
    // cause the host to deactivate the entire keyed settings entry.
    class QuotaBoundary extends React.Component {
      state = { failed:false }
      static getDerivedStateFromError() { return { failed:true } }
      render() { return this.state.failed ? this.props.fallback : this.props.children }
    }

    function currentSession(list) {
      return Object.values(list?.byId ?? {}).find(row => row?.retainedBy?.mainView > 0)?.id
    }

    function BalancePanel({ t, useSessions, load }) {
      const id = useSessions(currentSession)
      return React.createElement(Quota, { key:id, t, id, load })
    }

    function Settings({ t, view, form, useSessions, load }) {
      const { createElement: h, useState, useRef } = React
      const [draft, setDraft] = useState(null)
      const [notice, setNotice] = useState('')
      const lock = useRef(false)
      if (view === 'summary') return t('summary')
      const state = form?.state
      if (state?.status !== 'ready' || !state.value) return h('div', { role: 'status' }, t(state?.status === 'loading' ? 'loading' : 'unavailable'))
      const { value, error, consent, ready, ops } = plan(state, draft)
      const busy = notice === 'saving'
      const disabled = busy || error === 'readonly' || error === 'conflict'
      const ids = value.allowed.split(',').map(id => id.trim())
      function edit(patch, approved) {
        if (patch.workspace !== undefined || (patch.mode && !automatic(patch.mode))) patch={...patch,workspaceAuto:false}
        setDraft({ revision: draft?.revision ?? state.revision, value: { ...value, ...patch }, approved })
        setNotice('')
      }
      async function submit() {
        if (lock.current || !ready) return
        lock.current = true
        setNotice('saving')
        const result = await save(form, draft)
        if (result === 'saved') setDraft(null)
        setNotice(result)
        lock.current = false
      }
      const select = (field, label, items) => h('label', null, t(label), h('select', {
        value: value[field], onChange: e => edit({ [field]: e.target.value }),
      }, items.map(id => h('option', { key: id, value: id }, field === 'mode' ? t(id) : id))))
      const threshold = (field, label, min, max) => h('label', null, t(label), h('input', {
        type: 'number', min, max, step: 1, value: value[field],
        onChange: e => edit({ [field]: e.target.value === '' ? '' : Number(e.target.value) }),
      }))
      const checkbox = (checked, change) => h('input', { type: 'checkbox', checked, onChange: e => change(e.target.checked) })
      const message = busy ? notice : error || notice || (ops.length ? 'dirty' : '')
      return h('section', { className: 'agy-settings', 'aria-label': t('summary'), 'aria-busy': busy },
        h('style', null, css),
        h(QuotaBoundary, { fallback:h('small',{role:'status'},t('quotaError')) },
          h(BalancePanel, { t, useSessions, load })),
        h('div', { role: 'status' }, t('current'), t(state.value.mode),
          automatic(state.value.mode) && h('small', null, t('active'), h('code', { dir: 'ltr' }, state.value.workspace),t(state.value.workspaceAuto?'bothModes':'fullOnly'))),
        h('fieldset', { disabled },
          h('div', { className: 'agy-grid' }, select('mode', 'mode', modes),
            h('label', null, t('workspace'), h('input', { value: value.workspace, placeholder: 'D:\\projects\\app',
              spellCheck: false, onChange: e => edit({ workspace: e.target.value }) }))),
          h('small', null, t(value.mode === 'manual' ? 'manualHint' : 'scope')),
          automatic(value.mode) && h('label',null,checkbox(value.workspaceAuto,workspaceAuto=>edit({workspaceAuto})),t('workspaceAuto'),h('small',null,t('sandboxHint'))),
          value.mode === 'preview' && h('small', null, t('previewHint'))),
        h('fieldset', { disabled },
          select('defaultModel', 'model', models.filter(id => ids.includes(id) || id === value.defaultModel)),
          h('label', null, checkbox(value.adaptive, adaptive => edit({ adaptive })), t('adaptive')),
          h('details', { open: error === 'invalidModel' ? true : undefined }, h('summary', null, t('allowed'), ` · ${models.filter(id => ids.includes(id)).length}/${models.length}`),
            ...tiers.map((group, i) => h('div', { key: families[i], className: 'agy-flex' }, h('strong', null, families[i]),
              ...group.map(id => h('label', { key: id, title: id }, checkbox(ids.includes(id), checked => {
                edit({ allowed: models.filter(m => m === id ? checked : ids.includes(m)).join(',') })
              }), id.split('-').at(-1))))), h('small', null, t('modelHint')))),
        h('fieldset', { disabled }, h('div', { className: 'agy-grid' }, threshold('stopPercent', 'stop', 10, 50),
          threshold('savePercent', 'saveBand', Number(value.stopPercent) + 1, 59)), h('small', null, t('quota')), h('small', null, t('limitHint'))),
        consent && !error && h('label', { className: 'agy-consent' }, h('input', {
          type: 'checkbox', disabled, checked: draft?.approved === value.workspace,
          onChange: e => edit({}, e.target.checked ? value.workspace : undefined),
        }), t('consent'), h('code', { dir: 'ltr' }, value.workspace)),
        message && h('div', { className: 'agy-status', role: !busy && (error || ['refused', 'failed'].includes(message)) ? 'alert' : 'status' }, t(message)),
        h('div', { className: 'agy-flex' },
          h('button', { type: 'button', disabled, onClick: () => edit(defaults) }, t('reset')),
          draft && h('button', { type: 'button', disabled: busy, onClick() { setDraft(null); setNotice('') } }, t('discard')),
          h('button', { type: 'button', disabled: busy || !ready, onClick: submit }, t('save'))))
    }

    return {
      // Cordis 0.4 normalizes this to remote:commands; DSH 0.3 needs the dotted key.
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
      editor: { defaults, plan, save, queryQuota, parseBalances, currentSession },
      apply(ctx) {
        for (const [id, dict] of Object.entries({ zh, en })) ctx.effect(() => ctx.locale.register(locale, id, dict))
        // Keep the Cordis proxy out of React props; resolve it inside the guarded request.
        const load = (id, signal) => queryQuota(ctx.remote, id, signal)
        ctx.slots.inject(name, () => ctx.slots.register({ name, key, locale },
          ({ t, view, form, useSessions }) => React.createElement(Settings, { t, view, form, useSessions, load })))
      },
    }
  },
})
