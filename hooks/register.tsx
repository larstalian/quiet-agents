import { atom, read, update } from 'claude-code'
import type { AgentStatus, EngineInterface, Register } from 'claude-code'

const WAITS = ' is waiting on its own background work'
const AGAIN = '" is working again: '
/** What Claude Code makes of a prompt without words. */
const EMPTY = '(no content)'
/** What has Claude read the reports that wait. Claude Code shows it whatever a plugin does, so it also tells whoever watches what goes on. */
const ready = (count: number) => (count > 1 ? `${count} agent reports have come in. Time to read them.` : '1 agent report has come in. Time to read it.')

const tag = (text: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1] ?? ''

/** Finished agents' reports that stand in the conversation and haven't been read: Claude's next turn does. */
const unread = atom({ plugin: 'quiet-agents', key: 'waiting' } as const, 0)
/** From an agent that's still at it. Its last report is still to come, so this one can wait much longer. */
const isUpdate = (text: string) => tag(text, 'summary').endsWith(WAITS)
/** Reports that can wait, by their words, until the next turn starts. If nothing else came in for it, that turn makes no request. */
const quiet = new Set<string>()
let isUrgent = false
let skipped = ''
/** What each agent said last. */
const said = new Map<string, string>()
/** The conversation that's open, by its transcript. */
let here = ''
/** How long skipped turns took, by which their lines on screen are known. */
const took = new Set<number>()
/** When what waits is read at the latest. */
let due = Infinity
/** Like `unread`, of agents that are still at it. */
let updates = 0
let isBusy = false
/** `claude -p` ends when its turn does: nothing can wait there. */
let isInteractive = true
/** When the main thread last finished a turn: about when its prompt cache was last used. */
let last = 0
/** The shortest cache lapses 5 minutes after the last request started. */
const WAIT = 4 * 60_000
/** For updates: an agent may be asking something, beside work that never ends. Within the hour that the longer cache lasts. */
const UPDATES_WAIT = 55 * 60_000
/** After an API error, or at the usage limit, which can take days: each time twice as long, to 4 hours. */
const RETRY = 30 * 60_000
const RETRY_MOST = 4 * 60 * 60_000
/** How often in a row the plugin has woken Claude without an answer. */
let tries = 0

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

/** Another conversation, or a restart. What nobody has read stands after Claude's last words, but for those Claude Code adds at a restart. */
async function open($: EngineInterface) {
  said.clear() // it may be gone from the conversation
  if (!isInteractive) return
  last = await $.clock.now()
  const rows = await $.session.messages()
  const answer = rows.findLastIndex(row => row.role === 'assistant' && row.text !== 'No response requested.')
  const reports = rows.slice(answer + 1).filter(row => tag(row.text, 'summary').startsWith('Agent "'))
  updates = reports.filter(row => isUpdate(row.text)).length
  const count = reports.length - updates
  await update($, unread, () => count)
  due = Infinity
  if (reports.length > 0) await wakeBy($, last + (count > 0 ? WAIT : UPDATES_WAIT))

  const path = (await $.session.info()).transcriptPath
  if (path === here) return
  const between = ((await $.store.get(`${path} later`).catch(() => {})) ?? []) as [string, string[]][]
  // Version 0.8 kept the main thread's reports there too.
  const lost = (((await $.store.get(path).catch(() => {})) ?? []) as [string, string][]).map(([, text]) => text)
  const agents = between.length > 0 ? await $.agent.list().catch(() => []) : []
  if (here !== '') await $.store.delete(`${here} later`).catch(() => {}) // the agents live on, and come along
  here = path
  for (const [id, texts] of between) {
    const agent = agents.find(a => a.id === id)
    if (agent !== undefined) {
      later.set(id, [...texts, ...(later.get(id) ?? [])]) // a reload
      stood.set(id, agent.status)
      readLater($, id)
    } else lost.push(unreadBy(id, texts))
  }
  if (lost.length > 0) $.clock.after(0, () => tell($, lost.join('\n\n'), path))
  await keepLater($)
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
    if (!result?.isDelivered) await tell($, unreadBy(agentId, texts)) // the main thread can pass them on
    await keepLater($)
  })
}

const unreadBy = (id: string, texts: string[]) => `Agent ${id} has not read these reports of other agents to it. Send it a message if it should go on:\n\n${texts.join('\n\n')}`

const REPORTS = 'These reports of other agents came while you were idle:'

/** Refused, it's tried again. Until it's in, its copy on disk stays. */
async function tell($: EngineInterface, text: string, saved?: string) {
  const result = await $.prompt.submit({ text, wait: false }).catch(() => ({ drop: 'failed' }))
  if (result.drop !== undefined) $.clock.after(WAIT, () => tell($, text, saved))
  else if (saved !== undefined) await $.store.delete(saved).catch(() => {})
}

/** What waits is read by then, if no turn comes before. Each turn that reads it, or fails to, sets the time anew. */
async function wakeBy($: EngineInterface, time: number) {
  if (time >= due) return
  due = time
  $.clock.after(Math.max(0, time - (await $.clock.now())), async () => {
    if (isBusy || due !== time) return // by what was set, not by the clock: a timer can be early by it
    due = Infinity
    const count = updates + (await read($, unread))
    if (count === 0) return
    tries++
    const result = await $.prompt.submit({ text: ready(count), wait: false }).catch(() => ({ drop: 'failed' }))
    if (result.drop !== undefined) await wakeBy($, (await $.clock.now()) + WAIT)
  })
}

/** Whether a report is one that can wait, and whether it says anything new. */
function judge(text: string, isIdle: boolean) {
  const summary = tag(text, 'summary')
  // A failed or stopped agent may need the main thread now.
  if (!isInteractive || !summary.startsWith('Agent "') || !['', 'completed'].includes(tag(text, 'status'))) return 'now'
  if (summary.includes(AGAIN)) return 'nothing'
  const task = tag(text, 'task-id')
  const result = /<result>([\s\S]*)<\/result>/.exec(text)?.[1] ?? '' // to the last closing tag: the words may hold one
  if (summary.endsWith(WAITS) && said.get(task) === result) return 'nothing'
  // Into a running turn it may be from before a message that turn sent.
  if (isIdle) said.set(task, result)
  else said.delete(task)
  return 'news'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    isInteractive = e.isInteractive
    await open($)
    return next(e)
  })

  // /clear, /resume, /branch and /rewind.
  on('session.load', async ($, e, next) => {
    const result = await next(e)
    if (result.skip === undefined) await open($)
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind !== 'task-notification') return next(e)
    const isIdle = e.turnId === undefined
    const kind = judge(e.text, isIdle)
    // Claude Code keeps a row for each, whatever a plugin does: this one's without words.
    const prompt = kind === 'nothing' ? { ...e, text: '' } : e
    if (!isIdle) return next(prompt) // a running turn reads it with its next request
    // A failed agent is heard of again if Claude can't be reached now. One that was stopped isn't: somebody meant that.
    if (kind === 'now' && !(isInteractive && tag(e.text, 'summary').startsWith('Agent "') && tag(e.text, 'status') === 'failed')) return next(e)
    const now = await $.clock.now()
    const isLong = isUpdate(e.text)
    const add = async (n: number) => {
      if (isLong) updates = Math.max(0, updates + n)
      else await update($, unread, count => Math.max(0, count + n))
    }
    if (kind !== 'nothing') {
      const task = tag(e.text, 'task-id')
      const agents = kind === 'now' ? [] : await $.agent.list()
      const areOthersAtWork = agents.some(a => a.id !== task && (a.status === 'running' || a.status === 'waiting'))
      if (!areOthersAtWork || (!isLong && now >= last + WAIT)) {
        await add(1) // its turn may fail
        const result = await next(e)
        if (result.drop !== undefined) await add(-1)
        return result
      }
    }
    const words = prompt.text || EMPTY
    quiet.add(words)
    const result = await next(prompt)
    if (result.drop !== undefined) quiet.delete(words)
    else if (kind === 'news') {
      await add(1)
      await wakeBy($, !isLong ? Math.max(now, last + WAIT) : now < last + UPDATES_WAIT ? last + UPDATES_WAIT : now + UPDATES_WAIT)
    }
    return result
  }).catch(($, e, next) => next(e))

  // No request, and none that asks Claude to go on: that's for an answer without words, and here there is no answer.
  on('turn.step', async function* ($, e, next) {
    // Something has joined it, or what it began with was stored late: a turn like any other.
    if (e.agentId === undefined && (e.index > 0 || isUrgent)) {
      skipped = ''
      isBusy = true
      isUrgent = false
    }
    if (e.agentId !== undefined || e.turnId !== skipped) return yield* next(e)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null }
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && e.turnId === skipped) took.add(e.durationMs)
    if (e.agentId === undefined && e.turnId !== skipped) {
      isBusy = false
      last = await $.clock.now()
      due = Infinity
      // Esc, an API error or the usage limit, before Claude has read them.
      if (e.usage === undefined && (e.reason === 'aborted' || e.reason === 'error')) {
        const count = await read($, unread)
        if (count + updates > 0) await wakeBy($, last + (e.reason === 'error' ? Math.min(RETRY * 2 ** Math.max(0, tries - 1), RETRY_MOST) : count > 0 ? WAIT : UPDATES_WAIT))
      } else {
        tries = 0
        updates = 0
        await update($, unread, () => 0)
      }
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

  // To settings hooks a skipped turn is none: no sound, no "finished".
  on('classic.UserPromptSubmit', ($, e, next) => (quiet.has(e.prompt || EMPTY) ? {} : next(e)))
  on('classic.Stop', ($, e, next) => (skipped !== '' ? {} : next(e)))

  on('session.append', { door: ['prompt', 'delivery'] }, ($, e, next) => {
    const text = e.message.content.map(block => (block.type === 'text' ? block.text : '')).join('')
    if (e.agentId === undefined) {
      // Several that came together get one turn, which knows only the last one's words.
      if (e.door === 'prompt' && !quiet.has(text) && !tag(text, 'summary').includes(AGAIN)) isUrgent = true
      return next(e)
    }
    // What a subagent is given: a message is read, a report is an answer, unless it was said before the message was read.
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
    if (e.agentId === undefined) {
      skipped = quiet.has(e.text) && !isUrgent ? e.turnId : ''
      isBusy = skipped === ''
      isUrgent = false
      quiet.clear()
      return next(e)
    }
    const texts = later.get(e.agentId)
    if (texts === undefined) return next(e)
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

  // On screen, pauses and skipped turns leave nothing. Ctrl+O shows all.
  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    const { origin, text, isExpanded } = e.props
    if (origin.kind !== 'task-notification' || isExpanded || !(text === '' || text === EMPTY || text.endsWith(WAITS) || text.includes(AGAIN))) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
  on('ui.render', { component: 'TurnDuration' }, ($, e, next) => {
    if (e.props.isExpanded || (e.props.durationMs >= 1000 && !took.has(e.props.durationMs))) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const count = await read($, unread)
    if (count === 0 || e.props.hasSurvey || e.props.isWorking) return next(e)
    const { Text } = $.ui.resolve(e)
    return (
      <Text dimColor>
        {count} agent {count > 1 ? 'reports' : 'report'}, read within 4 minutes
      </Text>
    )
  })
}
