// Experimental only: not packaged or used by the production CLI.
export async function confinedArgs(ctx,resolve,argv,cwd,signal) {
  signal.throwIfAborted()
  const policy={...resolve()}
  if(policy.mode!=='workspace-write' || !policy.sessionId || policy.workspaceRoot!==cwd || !cwd || policy.additionalWritableRoots?.length) throw Error('Invalid probe policy')
  const result=await ctx.sandbox.confine([...argv],{...policy},signal)
  signal.throwIfAborted()
  if(!['full','partial'].includes(result?.enforcement) || !Array.isArray(result.argv) || !result.argv.length || result.argv.some(a=>typeof a!=='string') || !result.argv[0] || JSON.stringify(result.argv)===JSON.stringify(argv)) throw Error('Invalid sandbox wrapper')
  const current=resolve()
  if(current.mode!==policy.mode || current.workspaceRoot!==cwd || current.sessionId!==policy.sessionId || current.additionalWritableRoots?.length) throw Error('Policy changed')
  return result.argv
}
