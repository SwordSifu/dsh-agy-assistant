import { identifyBinary, run, scratch, checkCustomizations, QueryError } from './cli.js'
import { catalog, usage } from './policy.js'
import { verifyPublisher } from './signature.js'
import { probe } from './promotion.js'

// Never deserialize authority from a file, setting, command argument or model.
// One currently observed binary per mounted plugin; reload and update reset it.
const buildError=()=>new QueryError('queryBuild')
const ensure=ok=>{if(!ok)throw buildError()}
const equal=(a,b)=>a.file===b.file && a.sha256===b.sha256 && a.stamp===b.stamp
const next={basic:'delegate',delegate:'full'}
const isQuery=args=>['["models"]','["usage","--json"]'].includes(JSON.stringify(args))
export function compatibility(sp,{identify=identifyBinary,verify=verifyPublisher,execute=run,
  test=probe,preflight=checkCustomizations,now=()=>performance.now()}={}) {
  let entry, generation=0
  const tickets=new WeakMap()
  async function queries(cwd,signal,guard) {
    const query=args=>execute(sp,cwd,args,signal,undefined,undefined,guard)
    catalog(await query(['models']))
    const q=usage(await query(['usage','--json'])).Gemini
    ensure(Number.isFinite(q['5h']) && Number.isFinite(q.weekly))
    guard(await identify(signal))
  }
  function reset(){entry=undefined;generation++}
  function current(item) {
    ensure(entry===item)
    if(item.level!=='verified' && now()>=item.until){reset();throw buildError()}
  }
  async function resolve(cwd,signal,recheck,restricted=false,refresh=false) {
    signal.throwIfAborted();recheck()
    const binary=await identify(signal)
    signal.throwIfAborted();recheck()
    if(entry && (!equal(entry,binary)||now()>=entry.until))reset()
    if(entry) {
      const item=entry
      if(refresh && item.level!=='verified') {
        try {await queries(cwd,signal,actual=>check(item,actual,signal,recheck))}
        catch(error){if(entry===item && !signal.aborted)reset();throw error}
      }
      return item
    }
    if(binary.version)return entry={...binary,level:'verified',until:Infinity}
    // No unrestricted signature subprocess on behalf of a confined session.
    if(restricted)throw buildError()
    const ticket=generation
    const guard=actual=>{
      signal.throwIfAborted();recheck();ensure(ticket===generation && equal(actual,binary))
    }
    await preflight()
    guard(binary)
    try { ensure(await verify(binary.file,binary.sha256,signal)===true) }
    catch {signal.throwIfAborted();throw buildError()}
    guard(binary)
    const version=(await execute(sp,cwd,['--version'],signal,undefined,undefined,guard)).trim()
    const match=/^1\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.exec(version)
    ensure(match && (+match[1]>6 || (+match[1]===6 && +match[2]>=4)))
    guard(binary)
    await queries(cwd,signal,guard)
    if(entry){ensure(equal(entry,binary)&&entry.version===version);return entry}
    return entry={...binary,version,level:'basic',until:now()+86400000}
  }
  function check(item,actual,signal,recheck) {
    signal.throwIfAborted();recheck();current(item)
    if(!equal(item,actual)){reset();throw buildError()}
  }
  // A whole operation (catalog, usage, then optional turn) pins one identity.
  function invoker(prepare,recheck=()=>{}) {
    let pinned
    return async (_,cwd,args,signal,protocol)=>{
      const item=pinned??=await resolve(cwd,signal,recheck,!!prepare)
      const guard=actual=>{
        check(item,actual,signal,recheck)
        if(item.level==='verified')return
        if(!protocol){ensure(isQuery(args));return}
        if(item.level==='basic'||(args.includes('--json-schema')&&item.level!=='full'))throw new QueryError('queryLevel')
      }
      guard(item)
      try {
        const result=await execute(sp,cwd,args,signal,protocol,prepare,guard)
        guard(item)
        if(item.level!=='verified' && !protocol) {
          if(args[0]==='models')catalog(result)
          else {
            const q=usage(result).Gemini
            ensure(Number.isFinite(q['5h']) && Number.isFinite(q.weekly))
          }
        }
        return result
      } catch(error) {
        if(entry===item && item.level!=='verified' && !signal.aborted)reset()
        throw error
      }
    }
  }
  async function inspect(signal,recheck) {
    return scratch(async cwd=>{
      const item=await resolve(cwd,signal,recheck,false,true)
      const info=Object.freeze({sha256:item.sha256,version:item.version,level:item.level})
      tickets.set(info,item)
      return info
    })
  }
  async function promote(signal,info,level,recheck,settings,record) {
    const item=entry
    ensure(item && tickets.get(info)===item && item.sha256===info.sha256 && item.version===info.version &&
      item.level===info.level && next[item.level]===level && !item.testing)
    tickets.delete(info)
    const guard=actual=>check(item,actual,signal,recheck)
    guard(item);item.testing=true
    let turns=0,submitted=0
    try {
      const invoke=async(cwd,args,protocol)=>{
        guard(item)
        if(!protocol)ensure(isQuery(args))
        else {
          ensure(++turns===1 && args.includes('--json-schema')===(level==='full'))
          const peer=protocol
          protocol={...peer,line:(raw,send)=>peer.line(raw,data=>{
            guard(item);ensure(++submitted===1);record?.stage('submit');send(data);record?.submitted()
          })}
        }
        const result=await execute(sp,cwd,args,signal,protocol,undefined,guard)
        if(protocol)record?.tokens(result?.usage?.total_tokens)
        return result
      }
      ensure(await test(level,invoke,signal,settings,d=>record?.select(d))===true && turns===1 && submitted===1)
      guard(await identify(signal))
      item.level=level
    } finally {item.testing=false}
  }
  return {invoker,inspect,promote,reset}
}
