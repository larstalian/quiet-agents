import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

const tag = (text: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1] ?? ''

/** Reports the main thread hasn't had, by agent and words: a later one often doesn't repeat what an earlier one said. */
const held = new Map<string, string>()
/** How many, for the line above the prompt. */
const waiting = atom({ plugin: 'quiet-agents', key: 'waiting' } as const, 0)
/** What went with the prompt of the turn that's starting: Esc before Claude has read it takes both back. */
let given: [string, string][] = []
/** The conversation that's open, by its transcript. */
let here = ''
/** What each agent said last. */
const said = new Map<string, string>()
let isTimed = false
/** `claude -p` ends when its turn does: nothing can wait there. */
let isInteractive = true
/** When the main thread last finished a turn: about when its prompt cache was last used. */
let last = 0
/** The shortest cache lapses 5 minutes after the last request started. */
const WAIT = 4 * 60_000

/** On disk too, by conversation: a report that waits outlives a crash. */
async function keep($: EngineInterface) {
  await (held.size > 0 ? $.store.set(here, [...held]) : $.store.delete(here)).catch(() => {}) // still in memory
  await update($, waiting, () => held.size).catch(() => {})
}

/** Another conversation: what waits for the one before stays in its saved copy, and a branch has it too. */
async function open($: EngineInterface, isBranch = false) {
  said.clear() // it may be gone from the conversation
  const path = (await $.session.info()).transcriptPath
  if (path === here) return
  if (!isBranch) held.clear()
  given = []
  here = path
  last = await $.clock.now()
  await giveBack($, ((await $.store.get(path).catch(() => {})) ?? []) as [string, string][])
}

async function take($: EngineInterface) {
  const batch = [...held]
  held.clear()
  await keep($)
  return batch
}

/** They came before the ones that wait now. */
async function giveBack($: EngineInterface, batch: [string, string][]) {
  const later = [...held]
  held.clear()
  for (const [report, text] of [...batch, ...later]) held.set(report, text)
  await keep($)
  if (held.size > 0) startTimer($, WAIT)
}

const join = (batch: [string, string][]) => batch.map(([, text]) => text).join('\n\n')

function startTimer($: EngineInterface, ms: number) {
  if (isTimed) return
  isTimed = true
  $.clock.after(ms, async () => {
    isTimed = false
    if (held.size === 0) return
    const now = await $.clock.now()
    if (now < last + WAIT) return startTimer($, last + WAIT - now) // a turn since took the earlier ones
    const batch = await take($)
    const result = await $.prompt.submit({ text: join(batch), wait: false }).catch(() => ({ drop: 'failed' }))
    if (result.drop !== undefined) await giveBack($, batch)
  })
}

export const register: Register = on => {
  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      last = await $.clock.now()
      const batch = given
      given = []
      if (e.reason === 'aborted' && e.usage === undefined) await giveBack($, batch)
    }
    return next(e)
  })

  // After a message to an agent, the same words are its answer. (By a name, it could be any of them.)
  on('session.send', ($, e, next) => {
    if (e.agentId === undefined && !said.delete(e.to)) said.clear()
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    isInteractive = e.isInteractive
    await open($)
    return next(e)
  })

  // /clear, /resume, /branch and /rewind.
  on('session.load', async ($, e, next) => {
    const result = await next(e)
    if (result.skip !== undefined) return result
    await open($, e.id === undefined && e.messages?.some(row => row.handle !== undefined))
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'plugin') return next(e)

    const summary = tag(e.text, 'summary')
    const isAgent = isInteractive && e.origin.kind === 'task-notification' && summary.startsWith('Agent "')
    // A failed or stopped agent may need the main thread now.
    if (isAgent && ['', 'completed'].includes(tag(e.text, 'status'))) {
      if (summary.includes('" is working again: ')) return { drop: 'nothing new' }

      const task = tag(e.text, 'task-id')
      const result = /<result>([\s\S]*)<\/result>/.exec(e.text)?.[1] ?? '' // to the last closing tag: the words may hold one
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
        startTimer($, last + WAIT - now)
        return { drop: 'waits for the others' }
      }
    }

    // What starts a turn anyway takes the waiting reports along. Not one typed during a turn: it can be taken back (Up).
    if (held.size === 0 || e.turnId !== undefined) return next(e)
    const batch = await take($)
    const result = await next({ ...e, context: [...(e.context ?? []), join(batch)] }).catch(async error => {
      await giveBack($, batch)
      throw error
    })
    if (result.drop !== undefined) await giveBack($, batch)
    else given = batch
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const count = await read($, waiting)
    if (count === 0 || e.props.hasSurvey) return next(e)
    const { Text } = $.ui.resolve(e)
    return (
      <Text dimColor>
        {count} agent {count > 1 ? 'reports' : 'report'} waiting for the others
      </Text>
    )
  })
}
