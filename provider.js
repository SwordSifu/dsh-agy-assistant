import { randomUUID } from 'node:crypto'

const NAME = 'agy-assistant'

// DSH may dispose a handle while rolling back admission, *before* returning
// the activation receipt. Cancellation must also release that unopened gate.
function createRun(ticket, signal) {
  const stop = new AbortController()
  const cancellation = AbortSignal.any([signal, ticket.lifetime, stop.signal])
  const { promise: admitted, resolve: release } = Promise.withResolvers()
  ticket.admit = release
  cancellation.addEventListener('abort', release, { once: true })

  const result = admitted.then(async () => {
    cancellation.removeEventListener('abort', release)
    try {
      cancellation.throwIfAborted()
      const text = await ticket.execute(ticket.agent, ticket.payload, cancellation)
      cancellation.throwIfAborted()
      if (typeof text === 'string' && text.trim()) {
        return { stopReason: 'completed', output: [{ type: 'text', text }] }
      }
    } catch {
      // Never relay raw CLI errors, environment values or abort reasons.
      if (cancellation.aborted) return { stopReason: 'aborted', output: [] }
    }
    return { stopReason: 'error', output: [], diagnostic: ticket.payload.record?.diagnostic() ?? 'Antigravity failed to return an answer. No automatic retry was made.' }
  })
  return {
    id: ticket.id,
    result,
    async dispose() {
      stop.abort()
      await result
    },
  }
}

export function registerProvider(ctx, execute) {
  const service = ctx.subagents
  const lifetime = new AbortController()
  const pending = new WeakMap()
  const active = new Set()
  let disposal

  const unregister = service.registerProvider({
    name: NAME,
    inheritsParentContext: false,
    capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
    async start(request) {
      // 0.3.0-rc.1 shallow-copies the activation spec. The exact prompt array
      // is a one-use capability; neither its text nor a parent id authorizes work.
      const ticket = pending.get(request.prompt)
      if (!ticket || ticket.agent !== request.parent || lifetime.signal.aborted) {
        throw new Error('Unauthorized Antigravity activation.')
      }
      pending.delete(request.prompt)
      request.signal.throwIfAborted()
      ticket.run = createRun(ticket, request.signal)
      return ticket.run
    },
  })

  async function start(agent, payload, signal, onFinish = () => {}, taskSignal = lifetime.signal) {
    if (lifetime.signal.aborted || signal.aborted) throw new Error('Antigravity start cancelled.')
    const label = payload.kind === 'patch' ? 'Antigravity candidate patch' :
      payload.kind === 'research' ? 'Antigravity snapshot research' :
      (payload.args?.kind ?? payload.kind) === 'review' ? 'Antigravity review' : 'Antigravity delegation'
    const prompt = [{ type: 'text', text: label }]
    const ticket = { id: randomUUID(), agent, payload: { ...payload }, execute, lifetime: AbortSignal.any([lifetime.signal,taskSignal]) }
    pending.set(prompt, ticket)
    const { promise, resolve } = Promise.withResolvers()
    active.add(promise)
    const finish = terminal => { if (active.delete(promise)) { resolve(); onFinish(terminal) } }
    try {
      const activation = await service.startActivation({
        provider: NAME, parent: agent, delivery: 'parent', label, prompt,
        signal: AbortSignal.any([signal, lifetime.signal]),
      })
      if (!ticket.run || activation.childId !== ticket.id) {
        await ticket.run?.dispose()
        await activation.dispose()
        throw new Error('Invalid Antigravity receipt.')
      }
      // The manager owns final delivery and run disposal. Never send a second
      // message or retry on delivery failure. The tool signal owns startup only.
      activation.result.then(finish, () => finish())
      ticket.admit()
      return `${label} started as ${activation.name}. DSH will notify you on completion if you remain online. Do not resubmit this task.`
    } catch {
      await ticket.run?.dispose()
      finish()
      throw new Error('Antigravity could not start the subagent. Check availability and capacity. No automatic retry was made.')
    } finally {
      pending.delete(prompt)
    }
  }

  function dispose() {
    return disposal ??= (async () => {
      lifetime.abort()
      try { unregister() } finally { await Promise.all(active) }
    })()
  }
  return { start, dispose }
}
