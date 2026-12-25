import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register } from 'claude-code'

/** The shortest prompt cache lapses 5 minutes after the last request started. */
const WAIT = 4 * 60_000
/** Claude Code calls an agent `running` for a moment after its report. */
const SETTLES = 2000

type Batch = Map<string, string>

/** Reports the main thread hasn't had, the newest of each agent. */
const held: Batch = new Map()
/** How many, for the line above the prompt. */
const waiting = atom({ plugin: 'quiet-agents', key: 'waiting' } as const, 0)
/** What went with the prompt of the turn that's starting: Esc before Claude has read it takes both back. */
let given: Batch = new Map()
/** What each agent said last, and when it last reported. */
const said = new Map<string, string>()
const reportedAt = new Map<string, number>()
/** Agents started in the background: nothing in a turn waits for their answer. */
const background = new Set<string>()
/** When the main thread last finished a turn: about when its prompt cache was last used. */
let last = 0
let isInTurn = false
let isTimed = false
let isInteractive = true
let cwd = ''
let storedAs = ''

/** On disk too, by conversation: a report that waits outlives a crash. */
async function keep($: EngineInterface) {
  await update($, waiting, () => held.size).catch(() => {})
  try {
    const key = (await $.session.info()).transcriptPath
    if (storedAs !== '' && storedAs !== key) {
      await $.store.delete(storedAs)
      load(await $.store.get(key)) // another conversation, resumed here
    }
    storedAs = key
    await (held.size > 0 ? $.store.set(key, [...held]) : $.store.delete(key))
  } catch {} // still in memory
}

function load(kept: unknown) {
  if (Array.isArray(kept)) for (const [id, text] of kept as [string, string][]) if (!held.has(id)) held.set(id, text)
}

async function giveBack($: EngineInterface, batch: Batch) {
  for (const [id, text] of batch) if (!held.has(id)) held.set(id, text)
  await keep($)
}

async function take($: EngineInterface) {
  const batch: Batch = new Map(held)
  held.clear()
  await keep($)
  const agents = await $.agent.list().catch(() => [])
  const text = [...batch]
    .map(([id, words]) => {
      const agent = agents.find(a => a.id === id)
      const where = agent !== undefined && cwd !== '' && agent.cwd !== cwd ? `, works in ${agent.cwd}` : ''
      return `Agent "${agent?.description ?? id}" (${id}), ${isAtWork(agent) ? 'still at work' : 'finished'}${where}:\n${words}`
    })
    .join('\n\n')
  return { batch, text }
}

const isAtWork = (agent?: AgentInfo) => agent?.status === 'running' || agent?.status === 'waiting'

/** Somebody else is at work, whose report this one can wait for. */
function hasOthers(agents: readonly AgentInfo[], id: string, now: number) {
  const hasJustReported = (a: AgentInfo) => a.status === 'running' && held.has(a.id) && now - (reportedAt.get(a.id) ?? 0) < SETTLES
  return agents.some(a => a.id !== id && isAtWork(a) && !hasJustReported(a))
}

async function deliver($: EngineInterface) {
  if (held.size === 0) return
  const { batch, text } = await take($)
  const result = await $.prompt.submit({ text }).catch(() => ({ drop: 'failed' }))
  if (result.drop === undefined) return
  await giveBack($, batch)
  startTimer($, 60_000)
}

function startTimer($: EngineInterface, ms: number) {
  if (isTimed) return
  isTimed = true
  $.clock.after(Math.max(0, ms), async () => {
    isTimed = false
    const now = await $.clock.now()
    if (now < last + WAIT) return held.size > 0 ? startTimer($, last + WAIT - now) : undefined // a turn since
    await deliver($)
  })
}

/** An agent said what it said before: news only if it was its last word, which shows once its turn is over. */
function checkLastWord($: EngineInterface, id: string, text: string) {
  $.clock.after(1000, async () => {
    const agents = await $.agent.list().catch(() => [])
    if (isAtWork(agents.find(a => a.id === id)) || held.has(id)) return
    held.set(id, text)
    const now = await $.clock.now()
    if (now >= last + WAIT || !hasOthers(agents, id, now)) return deliver($)
    await keep($)
    startTimer($, last + WAIT - now)
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // `claude -p` ends when its turn does: nothing can wait there.
    $.ui.status(undefined) // what 0.5 showed, after an update in an open session
    isInteractive = e.isInteractive
    cwd = e.cwd
    last = await $.clock.now()
    load(await $.store.get((await $.session.info()).transcriptPath))
    await keep($)
    if (held.size > 0) startTimer($, isInteractive ? WAIT : 0)
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) isInTurn = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      isInTurn = false
      last = await $.clock.now()
      const batch = given
      given = new Map()
      if (batch.size > 0 && e.reason === 'aborted' && e.usage === undefined) {
        await giveBack($, batch)
        startTimer($, WAIT)
      }
    }
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const agent = await next(e)
    if (e.background && agent.agentId !== undefined) background.add(agent.agentId)
    return agent
  })

  // Before it becomes a notice, which would start a turn.
  on('agent.report', async ($, e, next) => {
    const report = await next(e)
    // Not the main thread's alone; or one that failed or was stopped, which may need the main thread now.
    if (e.parentAgentId !== undefined || e.copiedTo?.length || e.status !== 'completed' || report.consumed !== undefined) return report
    // Or one the running turn may be waiting for.
    if (!isInteractive || (isInTurn && !background.has(e.agentId))) return report

    const text = [report.warning, report.text].filter(Boolean).join('\n')
    if (said.get(e.agentId) === e.text) {
      if (held.has(e.agentId)) return { consumed: 'it waits already' }
      checkLastWord($, e.agentId, text)
      return { consumed: 'it said so already' }
    }
    said.set(e.agentId, e.text)

    // Held first: of two that report at the same moment, one takes the other along.
    const now = await $.clock.now()
    held.set(e.agentId, text)
    reportedAt.set(e.agentId, now)
    if (now < last + WAIT && hasOthers(await $.agent.list(), e.agentId, now)) {
      await keep($)
      startTimer($, last + WAIT - now)
      return { consumed: 'waits for the others' }
    }

    if (!held.delete(e.agentId)) return { consumed: 'went with another' }
    if (held.size === 0) return report
    // Part of this one, where Claude can't miss them.
    return { ...report, text: `${report.text}\n\nThese waited for it:\n\n${(await take($)).text}` }
  }).catch(($, e, next) => {
    held.delete(e.agentId)
    return next(e)
  })

  // What starts a turn anyway takes the waiting reports along. Not one typed during a turn: it can be taken back (Up).
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'plugin' || e.turnId !== undefined || held.size === 0) return next(e)
    const { batch, text } = await take($)
    try {
      const result = await next({ ...e, context: [...(e.context ?? []), text] })
      if (result.drop !== undefined) await giveBack($, batch)
      else given = batch
      return result
    } catch (error) {
      await giveBack($, batch)
      throw error
    }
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
