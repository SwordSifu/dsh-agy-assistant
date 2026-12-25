import { createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { createReadStream } from 'node:fs'
import { lstat, mkdtemp, readFile, realpath, rmdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import builds from './builds.json' with { type: 'json' }

// Only reviewed package data; no settings, environment or remote overrides.
export function verifiedBuild(sha256, platform, arch) {
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return undefined
  const matches = builds.filter(b => b.platform === platform && b.arch === arch && b.sha256 === sha256)
  return matches.length === 1 ? matches[0].version : undefined
}
const deny = ['read_file', 'write_file', 'command', 'mcp', 'read_url', 'execute_url', 'download_url']
const trace = channel('agy-assistant.protocol')
export const settings = JSON.stringify({
  useG1Credits: false, allowNonWorkspaceAccess: false, toolPermission: 'request-review', trustedWorkspaces: [],
  permissions: { allow: [], ask: [], deny: deny.map(action => `${action}(*)`) },
})
const keep = new Set('systemroot windir homedrive homepath userprofile appdata localappdata username temp tmp path pathext comspec programdata programfiles processor_architecture'.split(' '))
async function binaryStamp(file) {
  const s=await lstat(file,{bigint:true})
  if(!s.isFile() || s.nlink!==1n || await realpath(file)!==file) throw new QueryError('queryBuild')
  return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':')
}
export async function identifyBinary(signal) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !process.env.LOCALAPPDATA) throw Error('仅支持已验证的 Windows x64 agy 构建。')
  const file = join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe')
  const hash = createHash('sha256')
  let stamp
  try {
    stamp=await binaryStamp(file)
    for await (const chunk of createReadStream(file, { signal })) hash.update(chunk)
    if(await binaryStamp(file)!==stamp)throw new QueryError('queryBuild')
  } catch { signal.throwIfAborted(); throw new QueryError('queryBuild') }
  const sha256=hash.digest('hex')
  return {file,stamp,sha256,version:verifiedBuild(sha256,process.platform,process.arch)}
}

// Accept only the local CLI's known preference shapes, never merge user JSON into argv.
function compatible(text,home) {
  let config
  try { config=JSON.parse(text) } catch { return false }
  if (!config || typeof config!=='object' || Array.isArray(config)) return false
  // Only one object is allowed; count key tokens too, since JSON.parse drops duplicate keys.
  const keys=Object.keys(config)
  if ((text.match(/"(?:[^"\\]|\\.)*"\s*:/g)??[]).length!==keys.length) return false
  return keys.every(key=>{
    const value=config[key]
    if (key==='colorScheme') return ['light','dark'].includes(value)
    if (key==='model') return typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9 ()_.-]{0,95}$/.test(value)
    if (key==='trustedWorkspaces') return Array.isArray(value) && (value.length===0 || (value.length===1 && value[0]===home))
    return false
  })
}

export async function checkCustomizations(home=homedir()) {
  const root = join(home, '.gemini')
  for (const file of ['antigravity-cli/settings.json', 'config/hooks.json', 'config/mcp_config.json', 'antigravity-cli/hooks.json', 'antigravity-cli/mcp_config.json']) {
    const path=join(root,file)
    const info = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e })
    if (!info || (info.isFile() && !info.size)) continue
    if (file==='antigravity-cli/settings.json' && info.isFile() && info.size<=16384) {
      const raw=await readFile(path)
      if (raw.length<=16384 && raw.equals(Buffer.from(raw.toString())) && compatible(raw.toString(),home)) continue
    }
    throw Error(`检测到自定义 ${file}；未验证其影响，拒绝委派。`)
  }
}

export async function scratch(fn) {
  const parent = await realpath(tmpdir())
  const dir = await mkdtemp(join(parent, 'dsh-agy-'))
  try { return await fn(dir) }
  finally {
    // Only remove our original empty directory, never walk or recursively delete unexpected files.
    if (dirname(dir) !== parent || await realpath(dir) !== dir) throw Error('临时目录身份发生变化；未清理。')
    await rmdir(dir).catch(() => { throw Error(`临时目录非空或被占用，需检查：${dir}`) })
  }
}

// Keep the process deadline outside print mode (startup, handshake and shutdown).
export const queryMs = 60_000
export const queryToolMs = count => count * queryMs + 14_000
const printSeconds = [75, 75, 75, 180, 300, 300] // manual, then L1–L5
export function deadlines(difficulty = 0) {
  const seconds = printSeconds[difficulty]
  const processMs = seconds * 1000 + 15_000
  return { print: `${seconds}s`, processMs, toolMs: queryToolMs(2) + processMs }
}

export function streamArgs(model, difficulty) {
  return ['--settings', settings, '--mode', 'plan', '--sandbox', '--disable-slash-commands',
    '--model', model, '--print-timeout', deadlines(difficulty).print, '--input-format', 'stream-json', '--output-format', 'stream-json']
}

// Do not put material in argv. Wait for the official client's init before sending exactly one turn.
export function turn(model, cwd, message, onStep, onFailure, {research=false,onTokens}={}) {
  let initialized = false, received = false, answer
  function fail(stage, text) { onFailure?.(stage); throw Error(text) }
  return {
    line(raw, send) {
      let event
      try { event = JSON.parse(raw) } catch { fail('protocol','agy 事件格式不兼容。') }
      if (trace.hasSubscribers && event?.event==='result') {
        const r=event.result
        trace.publish({result:true,success:r?.status==='SUCCESS',turns:Number.isInteger(r?.num_turns)?r.num_turns:null,
          response:typeof r?.response,structured:typeof r?.structured_output,schema:!!r?.json_schema,
          tokens:Number.isSafeInteger(r?.usage?.total_tokens)?r.usage.total_tokens:null})
      }
      if (received) fail('protocol','agy 返回多余事件。')
      if (!initialized) {
        const init = event.init
        if (event.event !== 'init' || init?.model !== model || init.permission_mode !== 'request-review' || resolve(init.cwd) !== cwd) {
          throw Error('CLI 模型、目录或权限模式不匹配，未发送材料。')
        }
        initialized = true
        send(JSON.stringify({ event: 'user', message: { content: message } }) + '\n')
      } else if (event.event === 'step_update') {
        const step = event.step_update
        if (step.step_type === 'tool' || step.tool_info || step.subagent_info || step.tool_name) {
          if (!onStep || research) fail('unexpectedTool','检测到额外工具尝试，已中止；请检查 CLI 记录。')
          onStep(step)
        }
      } else if (event.event === 'result') {
        received = true
        answer = event.result
        const tokens = answer?.usage?.total_tokens
        if (Number.isSafeInteger(tokens) && tokens >= 0) onTokens?.(tokens)
      } else fail('protocol','收到不支持的 agy 事件。')
    },
    result() {
      // agy 1.5.32 reported two turns for one stdin message with --json-schema.
      // Only accept that envelope for research. No second send or tool access.
      const obj = value => value !== null && typeof value === 'object' && !Array.isArray(value)
      const validTurns = answer?.num_turns === 1 || (research && answer?.num_turns === 2 &&
        !!answer.json_schema && obj(answer.structured_output))
      if (answer?.status !== 'SUCCESS' || !validTurns || typeof answer.response !== 'string' || !answer.response.trim()) {
        fail(!answer?'missingResult':answer.status!=='SUCCESS'?'cliStatus':!validTurns?'turnCount':'emptyResponse',
          'agy 未完成单轮任务，不自动重试。')
      }
      return answer
    },
  }
}

// Only fixed codes and messages cross the process boundary, never raw CLI output.
export const queryMessages = Object.freeze({
  queryBuild:'CLI 构建未通过核验；请在本地完全访问主会话使用 /agy-compat 检查。',
  queryLevel:'当前兼容等级不足，未发送材料。请使用 /agy-compat 查看晋级条件。',
  queryTimeout:'查询超时，请检查网络或代理后再试。',
  queryLogin:'登录状态无效，请在官方 agy CLI 重新登录。',
  queryDenied:'查询被拒绝，请检查会话权限、沙箱和账号访问权限。',
  queryNetwork:'连接失败，请检查网络、代理和证书。',
  queryFailed:'查询失败，请检查官方 CLI 版本和本地配置。',
})
export class QueryError extends Error {
  constructor(code) { super(`[${code}] ${queryMessages[code]}`); this.code=code }
}
export function queryFailure(detail) {
  const text=String(detail??'').slice(0,4096)
  if (/timeout|timed out|deadline exceeded|ETIMEDOUT/i.test(text)) return new QueryError('queryTimeout')
  if (/unauthenticated|invalid_grant|not (?:logged|signed) in|(?:login|sign[- ]in|authentication) required|token (?:has )?expired|\b401\b/i.test(text)) return new QueryError('queryLogin')
  if (/permission[ _]denied|access is denied|access denied|forbidden|\b(403|EACCES|EPERM|SANDBOX_PREPARATION_FAILED)\b/i.test(text)) return new QueryError('queryDenied')
  if (/dial tcp|connection (?:reset|refused)|no such host|proxyconnect|TLS handshake|certificate|ENOTFOUND|ECONNRESET|ECONNREFUSED|network is unreachable/i.test(text)) return new QueryError('queryNetwork')
  return new QueryError('queryFailed')
}

export async function run(sp, cwd, args, signal, protocol, prepare, guard) {
  try { return await launch(sp,cwd,args,signal,protocol,prepare,guard) }
  catch (error) {
    signal.throwIfAborted()
    if (!protocol && error?.name==='TimeoutError') throw new QueryError('queryTimeout')
    if (!protocol && ['EPERM','EACCES','SANDBOX_PREPARATION_FAILED'].includes(error?.code)) throw new QueryError('queryDenied')
    throw error
  }
}

async function launch(sp, cwd, args, signal, protocol, prepare, guard) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(protocol ? deadlines(protocol.difficulty).processMs : queryMs)])
  signal.throwIfAborted()
  const binary = await identifyBinary(signal)
  const {file}=binary
  if(guard) guard(binary)
  else if(!binary.version) throw new QueryError('queryBuild')
  await checkCustomizations()
  const env = Object.fromEntries(Object.keys(process.env).filter(k => !keep.has(k.toLowerCase())).map(k => [k, undefined]))
  signal.throwIfAborted()
  const argv = prepare ? await prepare([file, ...args], cwd, signal) : [file, ...args]
  if(await binaryStamp(file)!==binary.stamp)throw new QueryError('queryBuild')
  guard?.(binary)
  // Only the Desktop sandbox runner needs Electron in Node mode, never bare agy.
  if (prepare && process.versions.electron && argv[0] === process.execPath) env.ELECTRON_RUN_AS_NODE = '1'
  signal.throwIfAborted()
  const job = sp.spawn({ argv, cwd, env, signal, graceMs: 800,
    stdio: { stdin: protocol ? 'pipe' : 'ignore', stdout: 'pipe', stderr: { maxBytes: 2048 } } })
  const done = job.done
  const read = async () => {
    let text = '', size = 0
    job.stdout.setEncoding('utf8')
    for await (const chunk of job.stdout) {
      signal.throwIfAborted()
      size += Buffer.byteLength(chunk)
      if (size > 2_000_000) throw Error('agy 输出过长，已停止。')
      text += chunk
      if (protocol) {
        const lines = text.split('\n'); text = lines.pop()
        for (const line of lines) if (line.trim()) {
          if (!job.stdin.writableEnded) {
            await protocol.beforeInput?.()
            await checkCustomizations()
            if(await binaryStamp(file)!==binary.stamp)throw new QueryError('queryBuild')
            guard?.(binary)
          }
          signal.throwIfAborted()
          protocol.line(line, data => job.stdin.end(data))
        }
      }
    }
    if (protocol && text.trim()) { protocol.onFailure?.('protocol'); throw Error('agy 事件被截断。') }
    return text
  }
  job.stdin?.on('error', () => job.terminate())
  const output = read()
  try {
    const [{ exitCode }, text] = await Promise.all([done, output])
    if (protocol && trace.hasSubscribers) trace.publish({exitCode:Number.isInteger(exitCode)?exitCode:null})
    signal.throwIfAborted()
    if (exitCode !== 0) {
      if (!protocol) throw queryFailure(`${job.collected?.stderr?.readFrom(0).text??''}\n${text.slice(0,2048)}`)
      protocol?.onFailure?.('cliExit')
      throw Error(`agy 退出码 ${exitCode}，请检查登录、模型和额度。未自动重试。`)
    }
    return protocol ? protocol.result() : text
  } finally {
    job.terminate()
    await Promise.allSettled([done, output])
    await job.waitForExit()
    signal.throwIfAborted()
  }
}
