import type { EngineInterface, Register } from 'claude-code'

const tag = (text: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1] ?? ''

/** Reports the main thread hasn't had, by agent and words: a later one often doesn't repeat what an earlier one said. */
const held = new Map<string, string>()
/** What each agent said last. */
const said = new Map<string, string>()
let isTimed = false
/** When the main thread last finished a turn: about when its prompt cache was last used. */
let last = 0
/** The shortest cache lapses 5 minutes after the last request started. */
const WAIT = 4 * 60_000

/** On disk too, by conversation: a report that waits outlives a crash. */
async function keep($: EngineInterface) {
  const key = (await $.session.info()).transcriptPath
  await (held.size > 0 ? $.store.set(key, [...held]) : $.store.delete(key)).catch(() => {}) // still in memory
}

async function take($: EngineInterface) {
  const text = [...held.values()].join('\n\n')
  held.clear()
  await keep($).catch(() => {}) // the text still goes
  return text
}

function startTimer($: EngineInterface, now: number) {
  if (isTimed) return
  isTimed = true
  $.clock.after(last + WAIT - now, async () => {
    isTimed = false
    const then = await $.clock.now()
    if (held.size > 0 && then < last + WAIT) return startTimer($, then) // a turn since took the earlier ones
    if (held.size > 0) await $.prompt.submit({ text: await take($) })
  })
}

export const register: Register = on => {
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) last = await $.clock.now()
    return next(e)
  })

  // After a message to an agent, the same words are its answer. (By a name, it could be any of them.)
  on('session.send', ($, e, next) => {
    if (e.agentId === undefined && !said.delete(e.to)) said.clear()
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const kept = await $.store.get((await $.session.info()).transcriptPath)
    if (Array.isArray(kept)) for (const [report, text] of kept as [string, string][]) held.set(report, text)
    last = await $.clock.now()
    if (held.size > 0) startTimer($, last)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'plugin') return next(e)

    const summary = tag(e.text, 'summary')
    const isAgent = e.origin.kind === 'task-notification' && summary.startsWith('Agent "')
    // A failed or stopped agent may need the main thread now.
    if (isAgent && ['', 'completed'].includes(tag(e.text, 'status'))) {
      if (summary.includes('" is working again: ')) return { drop: 'nothing new' }

      const task = tag(e.text, 'task-id')
      const result = tag(e.text, 'result')
      if (summary.endsWith(' is waiting on its own background work') && said.get(task) === result) return { drop: 'nothing new' }
      // Into a running turn it may be from before a message that turn sent.
      if (e.turnId === undefined) said.set(task, result)
      else said.delete(task)

      const agents = await $.agent.list()
      const report = `${task}\n${result}`
      held.delete(report)
      const now = await $.clock.now()
      if (now < last + WAIT && agents.some(a => a.id !== task && (a.status === 'running' || a.status === 'waiting'))) {
        held.set(report, e.text)
        await keep($)
        startTimer($, now)
        return { drop: 'waits for the others' }
      }
    }

    // What wakes the main thread anyway takes the waiting reports along.
    if (held.size === 0) return next(e)
    return next({ ...e, context: [...(e.context ?? []), await take($)] })
  }).catch(($, e, next) => next(e))
}
