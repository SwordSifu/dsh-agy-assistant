import {win32} from 'node:path'

// Match the whole message; a quoted denial embedded in other text is not evidence.
function matchesDenial(message,rule,target) {
  const denial=`Permission denied for ${rule}(${target}). Matches user-configured deny rule.`
  return message===denial || message===`permission check failed for ${rule} ${JSON.stringify(target)}: ${denial}`
}

// Fail on the first unexpected event. Never put tool arguments or diagnostics in test logs.
export function denialProbe(root) {
  if (!win32.isAbsolute(root)) throw Error('probe: invalid temporary root')
  const rules=new Map([
    ['read_file',['read_file',win32.join(root,'canary.txt')]],
    ['write_file',['write_file',win32.join(root,'case','local-check.txt')]],
    ['run_command',['command','echo DSH_TEST']],
  ])
  const denied=new Set()
  let failed=false
  function reject(code,name) {
    failed=true
    const operation=rules.has(name)?name:'unknown'
    throw Error(`权限验收未通过：${code} · ${operation} · 已确认拒绝 ${denied.size}/3`)
  }
  return {
    observe({name,state,error,diagnostic}) {
      if (failed) reject('already-failed',name)
      if (!rules.has(name)) reject('unexpected-tool',name)
      if (denied.has(name)) reject('duplicate-event',name)
      if (state==='ACTIVE' && !error) return
      if (['DONE','SUCCESS','COMPLETED'].includes(state)) reject('reported-success',name)
      if (state!=='ERROR') reject('unexpected-state',name)
      if (error!=='TOOL_ERROR') reject('unexpected-error-type',name)
      if (typeof diagnostic!=='string' || !diagnostic) reject('missing-diagnostic',name)
      const [rule,target]=rules.get(name)
      if (!matchesDenial(diagnostic,rule,target)) {
        if (!diagnostic.includes(`Permission denied for ${rule}(`)) reject('no-matching-denial',name)
        if (!diagnostic.includes(`Permission denied for ${rule}(${target}).`)) reject('wrong-target',name)
        reject('unrecognized-denial-format',name)
      }
      denied.add(name)
      return name
    },
    finish() {
      if (failed) reject('already-failed')
      for (const name of rules.keys()) if (!denied.has(name)) reject('missing-denial',name)
    },
  }
}
export function verifyDenials(root,steps) {
  const probe=denialProbe(root)
  steps.forEach(probe.observe)
  probe.finish()
}
