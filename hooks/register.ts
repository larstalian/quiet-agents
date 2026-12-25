import type { EngineInterface, Register } from 'claude-code'

const tag = (text: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1] ?? ''

/** Reports the main thread hasn't had, the newest of each agent. */
const held = new Map<string, string>()
/** What each agent said last. */
const said = new Map<string, string>()
let isTimed = false

/** On disk too, by conversation: a report that waits outlives a crash. */
async function keep($: EngineInterface) {
  const key = (await $.session.info()).transcriptPath
  await (held.size > 0 ? $.store.set(key, [...held]) : $.store.delete(key))
  $.ui.status(held.size > 0 ? `${held.size} report${held.size > 1 ? 's' : ''} waiting` : undefined)
}

async function take($: EngineInterface) {
  const text = [...held.values()].join('\n\n')
  held.clear()
  await keep($).catch(() => {}) // the text still goes
  return text
}

function startTimer($: EngineInterface, ms: number) {
  if (isTimed) return
  isTimed = true
  $.clock.after(ms, async () => {
    isTimed = false
    if (held.size > 0) await $.prompt.submit({ text: await take($) })
  })
}

export const register: Register = (on, options) => {
  const wait = Number(options.minutes ?? 5) * 60_000

  on('session.start', async ($, e, next) => {
    const kept = await $.store.get((await $.session.info()).transcriptPath)
    if (Array.isArray(kept)) for (const [task, text] of kept as [string, string][]) held.set(task, text)
    if (held.size > 0) startTimer($, wait)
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
      said.set(task, result)

      const agents = await $.agent.list()
      held.delete(task)
      if (agents.some(a => a.id !== task && (a.status === 'running' || a.status === 'waiting'))) {
        held.set(task, e.text)
        await keep($)
        startTimer($, wait)
        return { drop: 'waits for the others' }
      }
    }

    // What wakes the main thread anyway takes the waiting reports along.
    if (held.size === 0) return next(e)
    return next({ ...e, context: [...(e.context ?? []), await take($)] })
  }).catch(($, e, next) => next(e))
}
