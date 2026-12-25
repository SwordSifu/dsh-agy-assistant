import { win32 } from 'node:path'
import { checkCustomizations, deadlines, QueryError, queryToolMs, run, scratch, streamArgs, turn } from './cli.js'
import { buildTask, catalog, report, usage } from './policy.js'
import { defaults, route, validateSettings } from './router.js'
import { registerProvider } from './provider.js'
import { createStatistics } from './statistics.js'
import { QuotaStop } from './router.js'
import { researchCommand, evidenceSchema, reportEvidence, selectionSchema, selectedFiles } from './research.js'
import { patchCommand, prepareBatch, batchSchema } from './patch.js'
import { compatibility } from './compat.js'
import { compatCommand } from './compat-command.js'

export const name = 'agy-assistant'
export const inject = ['tools','subprocess','sandboxPolicy','subagents','systemPrompt','sessionProjections','workingDirectory']
const manual = 'Manual mode only, only on explicit user request. Sends sanitized material to Google and consumes plan quota. Inline only; Windows ACL does not isolate reads. Never retry automatically.'
const descriptions = {
  stats:'Show recent delegation outcomes, model choices, elapsed time and reported tokens for this session only. Local, no inference.',
  usage:'Check Antigravity plan quota without inference.', models:'List supported Antigravity model and effort IDs without inference.',
  review:`Review inline code or a diff. ${manual}`, delegate:`Request an engineering design and test plan, not edits. ${manual}`,
  preview:'Preview routing in the configured workspace. Checks model availability and quota only; never sends material.',
  assist:'Only when enabled for this workspace: start one background engineering consultation in Google Antigravity using plan quota. Continue independent work, verify its answer; do not retry.',
  status:'Check this session’s active Antigravity stage, elapsed time, model and local submission state without contacting Google.', cancel:'Cancel this session’s Antigravity task. Already submitted work may consume quota.',
}
const titles = {stats:'本会话委派统计',usage:'查询套餐额度',models:'列出可选模型',review:'审查代码',delegate:'工程方案',assist:'自动委派',preview:'仅预览选型',status:'任务状态',cancel:'取消委派'}
const material = {type:'string',description:'Authorized sanitized inline engineering question or code only (≤24000 UTF-8 bytes). No secrets, personal data, files, prompts or chat history.'}
const difficulty = {type:'integer',minimum:1,maximum:5,description:'1 light, 2 routine, 3 complex, 4 difficult, 5 long-horizon design.'}
const manualFields = {material,model:{type:'string',description:'Exact model ID; omit for configured default.'},background:{type:'boolean',description:'Use DSH asynchronous delivery instead of waiting.'}}
const fields = {review:manualFields,delegate:manualFields,assist:{material,difficulty,kind:{type:'string',enum:['review','delegate']}},preview:{difficulty}}
const isTask = kind => ['assist','review','delegate','research','patch'].includes(kind)

// Keep no message content. Replay of the current turn also enforces the limit across plugin reloads.
export const initialTurn = () => ({turn:null,user:false,first:null})
export function foldTurn(state, event) {
  if (event.type === 'turn/start') return {...initialTurn(),turn:event.data.turn}
  if (event.type === 'turn/end') return initialTurn()
  if (state.turn === null) return state
  if (event.type === 'user/message' && event.data.source?.kind === 'user' && !state.user) return {...state,user:true}
  if (event.type === 'tool/call' && event.data.name === 'agy_assist' && !state.first) return {...state,first:event.data.callId}
  return state
}
function validate(kind,args) {
  // Not registered as a model tool. Only the human command creates this payload.
  if (kind==='research') return args.input.message
  if (kind==='patch') {
    if (!args?.spec || !/^[a-f0-9]{64}$/.test(args.receipt) || !args.background) throw Error('无效补丁任务。')
    return
  }
  if (!Object.hasOwn(descriptions,kind) || !args || typeof args !== 'object' || Array.isArray(args) ||
    Object.keys(args).some(k=>!Object.hasOwn(fields[kind] ?? {},k)) ||
    (args.background !== undefined && typeof args.background !== 'boolean') ||
    (kind === 'assist' && !['review','delegate'].includes(args.kind)) ||
    (['assist','preview'].includes(kind) && (!Number.isInteger(args.difficulty) || args.difficulty < 1 || args.difficulty > 5))) throw Error('不支持的 agy 参数。')
  if (isTask(kind)) return buildTask(kind === 'assist' ? args.kind : kind,args.material)
}
function readSettings(config) {
  return validateSettings(Object.fromEntries(Object.keys(defaults).map(key => {
    const field = config[key]
    return [key, field === undefined ? defaults[key] : typeof field?.get === 'function' ? field.get() : field]
  })))
}
function matchesWorkspace(cwd,workspace) {
  const clean = path => win32.normalize(path).replace(/\\$/, '')
  return typeof cwd === 'string' && win32.isAbsolute(cwd) && clean(cwd) === clean(workspace)
}
function inScope(ctx,session,settings) {
  if (!session || !settings.workspace || ctx.workingDirectory.host(session)) return false
  const cwd = ctx.workingDirectory.get(session)
  // No prefix matching, globbing, case folding, junction expansion or filesystem access.
  return matchesWorkspace(cwd,settings.workspace)
}
function guard(ctx,session,kind) {
  const policy = session && ctx.sandboxPolicy.resolve({session})
  const mode = policy?.mode
  const localControl = kind==='stats' || kind==='status' || kind==='cancel'
  const eligible = ['models','usage','preview'].includes(kind) || (mode==='workspace-write' && ['review','delegate','assist'].includes(kind))
  const query = mode!=='danger-full-access' && eligible && session?.id && policy?.sessionId===session.id && policy.workspaceRoot && ctx.get?.('sandbox')
  if (mode !== 'danger-full-access' && !((localControl || query) && (mode==='workspace-write' || mode==='read-only'))) {
    throw Error('当前会话策略不允许此操作。受限查询及工作区委派需要本地沙箱；只读禁止推理，快照研究需要完全访问。')
  }
  if (mode !== 'danger-full-access' && typeof ctx.workingDirectory?.host !== 'function') throw Error('无法确认本地会话。')
  if (ctx.workingDirectory?.host(session)) throw Error('不支持远程工作区。')
  return policy
}

// The router, not argv or the caller, supplies the model after both queries.
export function queryWrapper(ctx,session,kind,initial,recheck=()=>{},selected,difficulty) {
  const {mode,workspaceRoot,sessionId}=initial
  const sandbox=ctx.get('sandbox')
  const job=mode==='workspace-write' && ['review','delegate','assist'].includes(kind)
  const sequence=job?['models','usage','turn']:kind==='preview'?['models','usage']:[kind]
  const check=()=>{
    recheck()
    const now=guard(ctx,session,kind)
    if(now.mode!==mode || now.workspaceRoot!==workspaceRoot || now.sessionId!==sessionId)
      throw Error('会话策略已变更，已停止查询。')
  }
  return async (argv,cwd,signal)=>{
    signal.throwIfAborted()
    check()
    const next=sequence[0]
    const model=next==='turn' && job ? selected?.() : undefined
    const expected=next==='models'?['models']:next==='usage'?['usage','--json']:
      typeof model==='string' && model ? streamArgs(model,difficulty) : null
    if(!expected || JSON.stringify(argv.slice(1))!==JSON.stringify(expected)) throw Error('仅允许固定查询。')
    sequence.shift()
    const backend=await sandbox.describe(signal)
    signal.throwIfAborted()
    check()
    if(backend?.runner!=='windows-acl') throw new QueryError('queryDenied')
    const result=await sandbox.confine([...argv],{mode:'read-only',workspaceRoot,sessionId},signal)
    signal.throwIfAborted()
    check()
    const wrapped=result?.argv
    if(!['partial','full'].includes(result?.enforcement) || result.enforcement!==backend.enforcement ||
       !Array.isArray(wrapped) || wrapped.length<2 || wrapped[0]!==process.execPath || wrapped[0]===argv[0] ||
       wrapped.some(a=>typeof a!=='string')) throw new QueryError('queryDenied')
    return wrapped
  }
}
function checkAutomatic(policy,settings) {
  if (policy.mode==='workspace-write' && (!settings.workspaceAuto || !matchesWorkspace(policy.workspaceRoot,settings.workspace)))
    throw Error('当前会话策略需要为此工作区单独开启「工作区内修改」自动委派，且沙箱根目录必须匹配。')
}
function permission(ctx,agent,kind,settings) {
  const session = agent?.session
  const policy=guard(ctx,session,kind)
  if (agent.options?.subagentDepth > 0 || session.header?.delegationDepth > 0 || session.header?.origin === 'subagent') throw Error('请由主会话发起委派。')
  if (kind === 'assist' || kind === 'preview') {
    if (settings.mode === 'manual' || !inScope(ctx,session,settings)) throw Error('当前工作区未启用此方式。')
    if (kind === 'assist' && settings.mode === 'preview') throw Error('只预览模式不发送材料，请使用 agy_preview。')
    if (kind === 'assist') checkAutomatic(policy,settings)
  } else if (settings.mode !== 'manual') throw Error('仅手动模式允许直接指定委派。')
  return policy
}

export async function perform(sp,kind,args,signal,{invoke=run,preflight=checkCustomizations,settings=defaults,recheck=()=>{},record,onRoute}={}) {
  const patch=kind==='patch'
  if(patch) { validate(kind,args);recheck();record?.stage('baseline') }
  const batch=patch?await prepareBatch(args.root,args.spec,signal):undefined
  if (patch && batch.receipt!==args.receipt) throw Error('补丁基线变化。')
  if(patch) recheck()
  const message = patch?batch.message:validate(kind,args)
  signal.throwIfAborted()
  record?.stage('preflight')
  await preflight()
  signal.throwIfAborted()
  return scratch(async cwd => {
    const call = (argv,protocol) => { signal.throwIfAborted(); return invoke(sp,cwd,argv,signal,protocol) }
    const quota = async () => usage(await call(['usage','--json']))
    if (kind === 'usage') return report(await quota())
    record?.stage('catalog')
    const models = catalog(await call(['models']))
    if (kind === 'models') return `CLI 可用目录（默认 ${settings.defaultModel}，实际委派另受策略限制）：\n${models.join('\n')}`
    if (args.model !== undefined && !models.includes(args.model)) throw Error('模型不可用，请先用 agy_models 查询。')
    record?.stage('quota')
    const quotas=await quota()
    record?.stage('routing')
    const decision = route({settings,models,quotas,difficulty:args.difficulty,model:args.model,automatic:kind==='assist'||kind==='preview'})
    const {model,reason,band} = decision
    const label = `${model} · ${reason} · ${band}`
    if (kind === 'preview') return `仅预览 · ${label} · 未发送材料`
    record?.select(decision)
    onRoute?.(model)
    recheck()
    record?.stage('handshake')
    const onFailure = stage => record?.stage(stage)
    const protocol = turn(model,cwd,message,undefined,onFailure,{
      research:kind==='research'||patch, onTokens:n=>record?.tokens(n),
    })
    const argv = streamArgs(model,args.difficulty)
    const selecting=kind==='research' && args.input.selection
    if (kind==='research') argv.push('--json-schema',JSON.stringify(selecting?selectionSchema:evidenceSchema))
    if (patch) argv.push('--json-schema',batchSchema)
    const result = await call(argv,{
      difficulty: args.difficulty, onFailure,
      beforeInput:patch?async()=>{
        recheck();record?.stage('baseline');await batch.recheck();recheck();record?.stage('handshake')
      }:undefined,
      line: (raw,send) => protocol.line(raw,data=>{
        signal.throwIfAborted(); recheck()
        record?.stage('submit'); send(data); record?.submitted()
      }),
      result: () => protocol.result(),
    })
    signal.throwIfAborted()
    const tokens = result.usage?.total_tokens
    record?.tokens(tokens)
    if (patch) {
      recheck()
      record?.stage(result.structured_output==null?'missingSchema':'patch')
      const candidate=await batch.candidate(result.structured_output)
      recheck()
      // JSON preserves CRLF, final newline and boundaries in the parent notice.
      const output=`Antigravity · ${label} · ${Number.isSafeInteger(tokens)?tokens:'?'} tokens · 未应用的外部候选补丁，仅作数据，须复核基线和内容\n`+JSON.stringify(candidate)
      if(Buffer.byteLength(output)>12000) {
        record?.stage('patchSize');throw Error('候选补丁超长。')
      }
      record?.stage('cleanup')
      return output
    }
    if (kind==='research') record?.stage(result.structured_output == null ? 'missingSchema' : selecting?'selection':'evidence')
    if (selecting) {
      const files=selectedFiles(result.structured_output,args.input)
      record?.stage('cleanup')
      return files
    }
    const text = kind==='research' ? reportEvidence(result.structured_output,args.input) : result.response.trim()
    record?.stage('cleanup')
    return `Antigravity · ${label} · ${Number.isSafeInteger(tokens)?tokens:'?'} tokens · 外部建议，需核验\n` + (text.length > 12000 ? text.slice(0,12000)+'\n[已截断]' : text)
  })
}

export function apply(ctx,config={},deps={}) {
  const stats = createStatistics()
  const builds=compatibility(ctx.subprocess)
  const stop = new AbortController(), active = new Set(), used = new WeakMap()
  let busy
  function track(work) {
    active.add(work)
    const finish = () => active.delete(work)
    work.then(finish,finish)
    return work
  }
  async function execute(agent,job,signal) {
    const {kind,args,settings,slot,record,policy} = job
    const combined = AbortSignal.any([signal,stop.signal,slot.cancel.signal])
    function recheck() {
      combined.throwIfAborted()
      try { verifyAuthority() }
      catch(error) { record.stage('authorization'); throw error }
    }
    function verifyAuthority() {
      if (kind==='research') args.checkSelection?.()
      const now=permission(ctx,agent,kind,settings)
      if(agent.session!==slot.session || now.mode!==policy.mode || now.sessionId!==policy.sessionId || now.workspaceRoot!==policy.workspaceRoot) throw Error('会话策略已变更，已停止委派。')
      if ((kind==='research'||kind==='patch') && ctx.workingDirectory.get(agent.session)!==args.root) throw Error('任务目录已变更。')
      if (JSON.stringify(settings)!==JSON.stringify(readSettings(config))) throw Error('设置已变更，未发送材料。')
    }
    try {
      record.stage('authorization')
      recheck()
      const options={invoke:builds.invoker(undefined,recheck),...deps,settings,record,recheck}
      if(policy.mode!=='danger-full-access') {
        let selected
        options.onRoute=model=>{selected=model}
        const prepare=queryWrapper(ctx,slot.session,kind,policy,recheck,()=>selected,args.difficulty)
        options.invoke=builds.invoker(prepare,recheck)
      }
      const text=await track(perform(ctx.subprocess,kind,args,combined,options))
      combined.throwIfAborted()
      if(kind==='patch') recheck()
      record.finish('成功')
      return text
    } catch (error) {
      if (error instanceof QueryError) record.stage(error.code)
      if (error instanceof QuotaStop) record.stage(error.stage)
      record.finish(combined.aborted?'取消':error instanceof QuotaStop?'额度保护':'失败')
      throw error
    }
  }
  const backend = ctx.subagents && registerProvider(ctx,execute)
  ctx.effect(()=>async()=>{
    stop.abort()
    builds.reset()
    try { await backend?.dispose() } finally { await Promise.allSettled([...active]) }
  })
  ctx.systemPrompt?.section({name:'local-agy-assistant',order:825,interpolate:false,text:({session})=>{
    try {
      const settings = readSettings(config)
      if (stop.signal.aborted || settings.mode==='manual' || session?.header?.origin==='subagent' || !inScope(ctx,session,settings)) return ''
      const policy=guard(ctx,session,settings.mode==='preview'?'preview':'assist')
      if (settings.mode==='preview') return 'For a worthwhile independent engineering review, use agy_preview with difficulty only. Do not send material.'
      checkAutomatic(policy,settings)
      return `Antigravity ${settings.mode}: for a new user engineering request, optionally use agy_assist once for independent review or planning if valuable. Only authorized sanitized excerpts from this workspace; skip private, irrelevant or uncertain material, trivial tasks, and user opt-outs. Never send history, credentials or memory. On refusal, quota limits or failure continue independently; never retry or substitute another service.`
    } catch { return '' }
  }})
  async function dispatch(kind,args,exec) {
    const {agent,signal,callId} = exec, session = agent?.session
    stop.signal.throwIfAborted()
    const policy=guard(ctx,session,kind)
    if (kind==='stats') { validate(kind,args); return stats.report(session) }
    if (kind==='cancel'||kind==='status') {
      validate(kind,args)
      if (!busy || busy.session!==session) return '本会话没有运行中的委派。'
      const progress=busy.record.progress()
      if (kind==='status') return `Antigravity · ${busy.cancel.signal.aborted?'取消中 · ':''}${progress}`
      if (busy.cancel.signal.aborted) return `取消中 · ${progress}`
      busy.cancel.abort(); return `已请求取消 · ${progress}。已发生的消耗无法撤回。`
    }
    const settings = readSettings(config)
    if (isTask(kind)||kind==='preview') permission(ctx,agent,kind,settings)
    validate(kind,args)
    if (!isTask(kind)) {
      const checkQuery=()=>{
        if(agent.session!==session || guard(ctx,session,kind).mode!==policy.mode) throw Error('查询授权已变更。')
        if(kind==='preview') {
          permission(ctx,agent,kind,settings)
          if(JSON.stringify(settings)!==JSON.stringify(readSettings(config))) throw Error('设置已变更，已停止预览。')
        }
      }
      const options={invoke:builds.invoker(undefined,checkQuery),...deps,settings}
      if(policy.mode!=='danger-full-access') {
        const prepare=queryWrapper(ctx,session,kind,policy,checkQuery)
        options.invoke=builds.invoker(prepare,checkQuery)
      }
      return perform(ctx.subprocess,kind,args,AbortSignal.any([signal,stop.signal]),options)
    }
    if (busy) throw Error('已有委派，请等待结束或停止已有任务。')
    if (kind==='assist') {
      const state = deps.projection?.stateOf(session)
      if (!state?.user || !callId || state.first!==callId || state.turn===null || used.get(session)===state.turn) throw Error('每个有用户新消息的轮次仅允许首次自动委派。')
      used.set(session,state.turn)
    }
    const record=stats.begin(session,kind==='research' && args.input.selection?'selection':args.kind??kind,kind==='assist',args.difficulty)
    const slot = busy = {session,cancel:new AbortController(),record}
    const release = terminal => {
      record.finish(terminal?.stopReason==='aborted'||slot.cancel.signal.aborted||stop.signal.aborted||signal.aborted?'取消':'失败')
      if (busy===slot) busy=undefined
    }
    const job = {kind,args:{...args},settings,slot,record,policy:{...policy}}
    let handedOff = false
    try {
      if (args.background || kind==='assist') {
        if (!backend) throw Error('当前没有后台委派能力。')
        const receipt = await backend.start(agent,job,AbortSignal.any([signal,stop.signal,slot.cancel.signal]),release,slot.cancel.signal)
        handedOff=true
        return receipt
      }
      return await execute(agent,job,signal)
    } finally { if (!handedOff) release() }
  }
  ctx.inject?.(['commands'], child => {
    const authorize = agent => {
      stop.signal.throwIfAborted()
      if(typeof ctx.workingDirectory?.host!=='function') throw Error('无法确认本地会话。')
      const settings = readSettings(config)
      permission(ctx,agent,'research',settings)
      return {settings,root:ctx.workingDirectory.get(agent.session)}
    }
    const research=researchCommand(authorize,(input,{root},agent,signal,checkSelection)=>dispatch('research',{input,root,background:!input.selection,checkSelection},{agent,signal}))
    const patch=patchCommand(authorize,(args,agent,signal)=>dispatch('patch',{...args,background:true},{agent,signal}))
    function compatScope(agent) {
      stop.signal.throwIfAborted()
      const session=agent.session
      if(typeof ctx.workingDirectory?.host!=='function' || guard(ctx,session,'compat').mode!=='danger-full-access' ||
          agent.options?.subagentDepth>0 || session.header?.delegationDepth>0 || session.header?.origin==='subagent') throw Error('仅限本地主会话。')
      return {root:ctx.workingDirectory.get(session),settings:readSettings(config)}
    }
    const compat=compatCommand(compatScope,(agent,signal)=>{
      const scope=JSON.stringify(compatScope(agent)),session=agent.session
      return builds.inspect(signal,()=>{
        if(agent.session!==session || scope!==JSON.stringify(compatScope(agent))) throw Error('授权变化。')
      })
    },async(agent,signal,info,level,recheck)=>{
      recheck()
      const {settings}=compatScope(agent)
      if(busy || settings.mode==='preview' || !settings.allowed.split(',').includes(defaults.defaultModel)) throw Error('不可验证。')
      const record=stats.begin(agent.session,'compat',false)
      const slot=busy={session:agent.session,cancel:new AbortController(),record}
      const combined=AbortSignal.any([signal,stop.signal,slot.cancel.signal])
      try {
        record.stage('preflight')
        await builds.promote(combined,info,level,recheck,settings,record)
        record.finish('成功')
      } catch(error) {
        record.finish(combined.aborted?'取消':'失败');throw error
      } finally {if(busy===slot)busy=undefined}
    })
    for(const command of [research,patch,compat]) child.commands.register({...command,handler:invocation=>track(command.handler({...invocation,
      signal:AbortSignal.any([invocation.signal,stop.signal])}))})
  })
  // The settings page uses the same local-session guard, preflight and cleanup as agy_usage.
  ctx.inject?.(['commands'], child => child.commands.register({
    name:'agy-usage', description:'查看 Antigravity 剩余额度，不发起推理', recordInput:false,
    async handler({agent,signal,rawInput}) {
      if (rawInput.trim()) return {kind:'error',text:'用法：/agy-usage'}
      try { guard(ctx,agent?.session,'usage') }
      catch { return {kind:'error',text:'请使用本地完全访问会话或可用的受限沙箱。'} }
      try {
        const text=await track(dispatch('usage',{}, {agent,signal}))
        return {kind:'success',text}
      } catch (error) {
        return {kind:'error',text:(error instanceof QueryError ? error : new QueryError('queryFailed')).message}
      }
    },
  }))
  for (const [kind,description] of Object.entries(descriptions)) {
    const task = isTask(kind)
    ctx.tools.register({
      name:`agy_${kind}`,description,
      parameters:{type:'object',additionalProperties:false,properties:fields[kind]??{},required:kind==='assist'?['kind','difficulty','material']:task?['material']:kind==='preview'?['difficulty']:[]},
      output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
      timeoutMs:task ? deadlines(kind==='assist' ? 5 : 0).toolMs
        : kind==='preview' ? queryToolMs(2)
        : ['models','usage'].includes(kind) ? queryToolMs(1) : 45000,
      presentCall() { return {card:'generic',title:`Antigravity · ${titles[kind]}${task?' · 发送至 Google，消耗套餐':''}`,kind:task||kind==='cancel'?'other':'read'} },
      execute(args,exec){return track(dispatch(kind,args,exec))},
    })
  }
}
