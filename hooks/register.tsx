import { atom, read, update } from 'claude-code'
import type { AgentStatus, EngineInterface, Register } from 'claude-code'

const WAITS = ' is waiting on its own background work'

/** Why a prompt was dropped. */
const REPEAT = 'nothing new'
const LATER = 'waits for the others'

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

/** Between subagents. Claude Code sends whoever writes to an agent all its later reports too. One is the answer; the rest wait here. */
const later = new Map<string, string[]>()
/** How each of these stood when its last report was held. The list forgets a stopped agent within a minute. */
const stood = new Map<string, AgentStatus>()
/** They are read by then, whatever else happens: the agent may be waiting for just what they say. */
const READ_WITHIN = 5 * 60_000
/** To whom each agent's last report was copied, and which of them had written something it hadn't read by then. */
const copies = new Map<string, readonly string[]>()
const early = new Map<string, readonly string[]>()
/** As `writer agent`: who has had an answer since it last wrote there, and whose message hasn't been read yet. */
const answered = new Set<string>()
const sent = new Set<string>()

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
  const kept = ((await $.store.get(path).catch(() => {})) ?? []) as [string, string][]
  const between = ((await $.store.get(`${path} later`).catch(() => {})) ?? []) as [string, string[]][]
  const agents = between.length > 0 ? await $.agent.list().catch(() => []) : []
  if (here !== '') await $.store.delete(`${here} later`).catch(() => {}) // the agents live on, and come along
  last = await $.clock.now()
  // Only now, in one go: a report that came meanwhile was saved with the one before.
  if (!isBranch) held.clear()
  given = []
  here = path
  for (const [id, texts] of between) {
    const agent = agents.find(a => a.id === id)
    if (agent !== undefined) {
      later.set(id, [...texts, ...(later.get(id) ?? [])]) // a reload
      stood.set(id, agent.status)
      readLater($, id)
    } else kept.push(unreadBy(id, texts))
  }
  await keepLater($)
  await giveBack($, kept)
}

async function keepLater($: EngineInterface) {
  await (later.size > 0 ? $.store.set(`${here} later`, [...later]) : $.store.delete(`${here} later`)).catch(() => {})
}

/** One timer for all that wait for this subagent. A turn of its own takes them before that. */
function readLater($: EngineInterface, agentId: string) {
  const texts = later.get(agentId)
  $.clock.after(READ_WITHIN, async () => {
    if (texts === undefined || later.get(agentId) !== texts) return
    const agents = await $.agent.list().catch(() => undefined)
    if (later.get(agentId) !== texts) return
    const now = agents?.find(a => a.id === agentId)?.status
    const before = agents === undefined ? undefined : stood.get(agentId)
    // Nobody brings back an agent that was stopped: one that waited on its own work, had no turn since and is gone, was.
    // If somebody resumes it, it gets them then.
    if (now === 'killed' || now === 'failed' || (now === undefined && before === 'waiting')) return
    later.delete(agentId)
    const canWake = now !== undefined || before === 'completed' // that one had ended, and has only left the list
    const text = `${REPORTS}\n\n${texts.join('\n\n')}`
    const result = canWake ? await $.session.send({ to: { agentId }, text }).catch(() => undefined) : undefined
    if (!result?.isDelivered) await giveBack($, [unreadBy(agentId, texts)]) // the main thread can pass them on
    await keepLater($)
  })
}

const unreadBy = (id: string, texts: string[]): [string, string] => {
  const words = texts.join('\n\n')
  return [`${id}\n${words}`, `Agent ${id} has not read these reports of other agents to it. Send it a message if it should go on:\n\n${words}`]
}

const REPORTS = 'These reports of other agents came while you were idle:'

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
    // Into a running turn too: after it, they'd come behind newer ones.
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
    if (e.agentId !== undefined) {
      const pair = `${e.agentId} ${e.to}`
      sent.add(pair)
      // By a name, it could be any of them.
      if (!answered.delete(pair) && !copies.has(e.to)) for (const other of answered) if (other.startsWith(`${e.agentId} `)) answered.delete(other)
    }
    return next(e)
  })

  on('agent.report', ($, e, next) => {
    copies.set(e.agentId, e.copiedTo ?? [])
    early.set(e.agentId, (e.copiedTo ?? []).filter(to => sent.has(`${to} ${e.agentId}`)))
    return next(e)
  })

  // What a subagent is given: a message is read, a report is an answer, unless it was said before the message was read.
  on('session.append', { door: ['prompt', 'delivery'] }, ($, e, next) => {
    if (e.agentId === undefined) return next(e)
    const text = e.message.content.map(block => (block.type === 'text' ? block.text : '')).join('')
    const from = /<agent-message from="(.*?)"/.exec(text)?.[1]
    if (from !== undefined) sent.delete(`${from} ${e.agentId}`)
    const agent = e.origin.kind === 'task-notification' ? tag(text, 'task-id') : ''
    if (copies.get(agent)?.includes(e.agentId) && !early.get(agent)?.includes(e.agentId)) answered.add(`${e.agentId} ${agent}`)
    return next(e)
  })

  // A stopped subagent is about to be woken. Refused, it stays as it is: no turn, no words, and its own work wakes it as before.
  on('agent.spawn', async ($, e, next) => {
    const id = e.resume?.agentId
    const text = e.prompt.trim()
    const isReport = text.startsWith('<task-notification>') && text.split('<task-notification>').length === 2 && text.endsWith('</task-notification>') && tag(text, 'summary').endsWith(WAITS)
    const agent = tag(text, 'task-id')
    if (id === undefined || !isInteractive || !isReport || !copies.get(agent)?.includes(id) || !answered.has(`${id} ${agent}`)) return next(e)
    // With the 5-minute cache, reading them later costs more than it saves.
    const reader = (await $.agent.list()).find(a => a.id === id)
    if (reader?.lastRequest?.cacheTtl !== '1h') return next(e)
    stood.set(id, reader.status)
    const texts = later.get(id)
    if (texts !== undefined) texts.push(text)
    else {
      later.set(id, [text])
      readLater($, id)
    }
    await keepLater($)
    return { deny: 'waits for its next turn' }
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    const texts = later.get(e.agentId ?? '')
    if (e.agentId === undefined || texts === undefined) return next(e)
    later.delete(e.agentId)
    const content = [{ type: 'text' as const, text: `${REPORTS}\n\n${texts.join('\n\n')}` }]
    const row = await $.session.append({ agentId: e.agentId, message: { type: 'user', content } }).catch(() => ({ deny: 'failed' }))
    if (row.deny !== undefined) {
      later.set(e.agentId, [...texts, ...(later.get(e.agentId) ?? [])]) // more may have come meanwhile
      readLater($, e.agentId)
    }
    await keepLater($)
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
      if (summary.includes('" is working again: ')) return { drop: REPEAT }

      const task = tag(e.text, 'task-id')
      const result = /<result>([\s\S]*)<\/result>/.exec(e.text)?.[1] ?? '' // to the last closing tag: the words may hold one
      if (summary.endsWith(WAITS) && said.get(task) === result) return { drop: REPEAT }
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
        return { drop: LATER }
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

  // Claude Code prints a line for each prompt dropped, and a plugin can't prevent it. Ours are left without words: the count says it.
  on('session.append', { door: 'notice' }, ($, e, next) => {
    const text = e.message.content.map(block => (block.type === 'text' ? block.text : '')).join('')
    const isOurs = [REPEAT, LATER].some(why => text === `Prompt dropped by a hook: ${why}`)
    return next(isOurs ? { ...e, message: { ...e.message, content: [{ type: 'text', text: ' ' }] } } : e)
  })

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
