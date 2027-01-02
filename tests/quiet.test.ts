import { expect, mock, test } from 'claude-code/testing'

const note = (task: string, how: string, result = '', status = 'completed') =>
  `<task-notification>\n<task-id>${task}</task-id>\n${status ? `<status>${status}</status>\n` : ''}<summary>Agent "${task} job" ${how}</summary>\n<result>${result}</result>\n</task-notification>`
const WAITS = 'is waiting on its own background work'
const MIN = 60_000
const HOUR = 60 * MIN

/** Claude Code in small: a conversation, turns, and requests that read what came since the last answer. */
const world = ($: any, on: any, running: string[], stored = {}, fails: { drop?: boolean; list?: boolean } = {}) => {
  // Waits go by one clock and the time by another, as on a real computer.
  const clock = mock.clock(((name: string, ...rest: any[]) => {
    const hook = rest.pop()
    return on(name, ...rest, name === 'clock.now' ? async (...args: any[]) => ({ value: (await hook(...args)).value * at.pace }) : hook)
  }) as any)
  const disk = new Map<string, unknown>(Object.entries(stored))
  /** What each request read. */
  const got: string[] = []
  const hooks: string[] = []
  const at = { pace: 1, path: '/t.jsonl', rows: [] as { role: string; text: string }[], sent: [] as string[], isRefused: false, status: 'running', cacheTtl: '1h', ends: { reason: 'answer', usage: {} } as object, turns: 0, isJoined: false, lateRow: undefined as string | undefined, over: Promise.resolve() }
  on('store.get', (_: any, e: any) => ({ value: disk.get(e.key) }))
  on('store.set', (_: any, e: any) => (disk.set(e.key, e.value), { value: undefined }))
  on('store.delete', (_: any, e: any) => (disk.delete(e.key), { value: undefined }))
  on('session.send', (_: any, e: any) => {
    if (e.origin?.kind === 'plugin') at.sent.push(`${e.to}: ${e.text}`)
    return at.isRefused ? { isDelivered: false, reason: 'no' } : { isDelivered: true }
  })
  on('agent.report', (_: any, e: any) => ({ text: e.text, review: 'cleared' }))
  on('agent.spawn', (_: any, e: any) => ({ model: 'm', agentId: e.resume?.agentId ?? 'new' }))
  on('session.info', () => ({ value: { transcriptPath: at.path } }))
  on('session.messages', () => ({ value: at.rows.map(row => ({ ...row, toolUses: [] })) }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('agent.list', () => {
    if (fails.list) throw new Error('list')
    return { value: running.map(id => ({ id, status: at.status, lastRequest: { at: 0, model: 'm', cacheTtl: at.cacheTtl } })) }
  })
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('classic.UserPromptSubmit', () => (hooks.push('prompt'), {}))
  on('classic.Stop', () => (hooks.push('stop'), {}))
  on('turn.step', async function* (_: any, e: any) {
    const answer = at.rows.findLastIndex(row => row.role === 'assistant' && row.text !== 'No response requested.')
    got.push(at.rows.slice(answer + 1).map(row => row.text).join('\n'))
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  const enters = async (text: string, door: string, kind: string) => {
    const { message } = await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door, origin: { kind }, uuid: 'u' })
    at.rows.push({ role: 'user', text: message.content.map((block: any) => block.text).join('') })
  }
  on('prompt.submit', async (_: any, e: any) => {
    if (fails.drop) return { drop: 'blocked' }
    if (e.turnId !== undefined) return enters(e.text || '(no content)', 'delivery', e.origin.kind).then(() => ({ text: e.text }))
    await at.over
    const text = e.text || '(no content)'
    await $.classic.UserPromptSubmit({ prompt: e.text })
    await enters(text, 'prompt', e.origin.kind)
    if (at.isJoined) return { text: e.text }
    const turnId = `t${++at.turns}`
    await $.turn.start({ text, turnId })
    if (at.lateRow !== undefined) await enters(at.lateRow, 'prompt', 'task-notification')
    at.over = (async () => {
      const step = $.turn.step({ turnId, index: 0, model: 'm', messageCount: 1 })
      let result = await step.next()
      while (!result.done) result = await step.next()
      if (result.value.answer !== '') at.rows.push({ role: 'assistant', text: result.value.answer })
      await $.classic.Stop({ stop_hook_active: false })
      await $.turn.complete({ turnId, answer: result.value.answer, durationMs: 1, isAborted: false, ...at.ends })
    })()
    return { text: e.text }
  })
  // Claude Code starts one turn at a time.
  let queue: Promise<unknown> = Promise.resolve()
  const submit = (kind: string, text: string, turnId?: string) => (queue = queue.then(() => $.prompt.submit({ text, wait: false, origin: { kind }, turnId })).then(() => at.over))
  /** What came during a turn gets one turn after it, which knows the last one's words. */
  const together = async (...texts: string[]) => {
    for (const text of texts) {
      at.isJoined = text !== texts.at(-1)
      await submit('task-notification', text)
    }
  }
  return { clock, got, disk, at, hooks, together, tell: (text: string, turnId?: string) => submit('task-notification', text, turnId), say: (text: string) => submit('composer', text) }
}

const count = (got: string[], words: string) => got.join('\n').split(words).length - 1
const start = ($: any, isInteractive = true) => $.session.start({ cwd: '/', surface: isInteractive ? 'terminal' : null, isInteractive })

test('the only agent at work is heard at once', async ($, on) => {
  const { got, tell } = world($, on, ['a'])
  await tell(note('a', 'finished', 'done'))
  expect(got.length).toBe(1)
})

test('an agent that finishes with the words of its last pause is heard', async ($, on) => {
  const { got, tell } = world($, on, ['a'])
  await tell(note('a', WAITS, 'Waiting.'))
  await tell(note('a', WAITS, 'Waiting.'))
  expect(got.length).toBe(1)
  await tell(note('a', 'finished', 'Waiting.'))
  expect(got.length).toBe(2)
})

test('with others at work, reports wait in the conversation and are read together, each once, in order', async ($, on) => {
  const { clock, got, tell } = world($, on, ['a', 'b', 'c'])
  for (const words of ['ANSWER 1', 'ANSWER 2', 'Nothing here.', 'x</result>ONE', 'x</result>TWO']) await tell(note('a', WAITS, words))
  await tell(note('a', 'finished', 'Nothing here.')) // the same words, but it has finished
  await tell(note('b', 'finished', 'B'))
  expect(got).toEqual([])
  await clock.advance(4 * MIN)
  expect(got.length).toBe(1)
  expect(got[0]).toMatch(/ANSWER 1[\s\S]*ANSWER 2[\s\S]*Nothing[\s\S]*ONE[\s\S]*TWO[\s\S]*finished[\s\S]*Nothing[\s\S]*B/)
  await clock.advance(HOUR)
  expect(got.length).toBe(1)
})

test('a repeat, and "working again", are never news: no words, no turn', async ($, on) => {
  const { clock, got, at, tell } = world($, on, ['a', 'b'])
  await tell(note('a', WAITS, 'Waiting.'))
  for (let i = 0; i < 20; i++) await tell(note('a', WAITS, 'Waiting.'))
  await tell(note('a', 'is working again: another agent (b) sent it a message', '', ''))
  await clock.advance(50 * MIN)
  expect(got).toEqual([])
  expect(at.rows.slice(-21).filter(row => row.text !== '(no content)')).toEqual([])
  await tell(note('a', WAITS, 'Waiting.'), 'turn')
  expect(at.rows.at(-1)?.text).toBe('(no content)')
})

test('agents that are still at it don\'t wake Claude: its next turn reads what they said', async ($, on) => {
  const { clock, got, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', WAITS, 'step 1'))
  await clock.advance(30 * MIN)
  await tell(note('a', WAITS, 'step 2')) // after a quiet spell too
  await clock.advance(24 * MIN)
  expect(got).toEqual([])
  expect(await drawn($, 'AbovePrompt', { hasSurvey: false, isCollapsed: false, isWorking: false })).toBeUndefined()
  await say('hello')
  expect(got[0]).toMatch(/step 1[\s\S]*step 2[\s\S]*hello/)
  await tell(note('a', 'finished', 'all done'))
  await clock.advance(4 * MIN)
  expect(got[1]).toContain('all done')
  expect(got.length).toBe(2)
})

test('but when no turn comes for an hour, one reads them all', async ($, on) => {
  const { clock, got, tell } = world($, on, ['a', 'b'])
  await tell(note('a', WAITS, 'Shall I go on?'))
  await clock.advance(40 * MIN)
  await tell(note('b', WAITS, 'step 1'))
  await clock.advance(15 * MIN)
  expect(got.length).toBe(1)
  expect(got[0]).toMatch(/Shall I go on[\s\S]*step 1[\s\S]*2 agent reports have come in/)
  await clock.advance(24 * HOUR)
  expect(got.length).toBe(1)
})

test('an update that waits holds up no finished agent, and a turn starts its hour again', async ($, on) => {
  const { clock, got, tell, say } = world($, on, ['a', 'b', 'c'])
  await tell(note('a', WAITS, 'step 1'))
  await tell(note('b', 'finished', 'B'))
  await clock.advance(4 * MIN)
  expect(got[0]).toMatch(/step 1[\s\S]*B/)
  await tell(note('a', WAITS, 'step 2'))
  await clock.advance(50 * MIN)
  await say('hello')
  await tell(note('a', WAITS, 'step 3'))
  await clock.advance(54 * MIN)
  expect(got.length).toBe(2)
  await clock.advance(1 * MIN)
  expect(got.length).toBe(3)
})

test('after an API error what waits is tried again, and so is a report that went at once', async ($, on) => {
  const { at, clock, got, tell } = world($, on, ['a', 'b', 'c'])
  await tell(note('a', 'finished', 'report A'))
  at.ends = { reason: 'error' }
  await clock.advance(4 * MIN)
  expect(got.length).toBe(1)
  await clock.advance(30 * MIN)
  expect(got.length).toBe(2)
  await clock.advance(59 * MIN) // each time twice as long
  expect(got.length).toBe(2)
  at.ends = { reason: 'answer' }
  await clock.advance(1 * MIN)
  expect(got.length).toBe(3)
  await clock.advance(24 * HOUR)
  expect(got.length).toBe(3)
  at.ends = { reason: 'error' }
  await tell(note('b', 'finished', 'report B')) // after a quiet spell: at once
  expect(got.length).toBe(4)
  at.ends = { reason: 'answer' }
  await clock.advance(30 * MIN)
  expect(got.length).toBe(5)
  await clock.advance(24 * HOUR)
  expect(got.length).toBe(5)
})

test('after a restart, updates nobody has read are read within the hour', async ($, on) => {
  const { at, clock, got } = world($, on, [])
  at.rows = ['ok', note('a', WAITS, 'step 1')].map((text, i) => ({ role: i === 0 ? 'assistant' : 'user', text }))
  await start($)
  await clock.advance(54 * MIN)
  expect(got).toEqual([])
  await clock.advance(1 * MIN)
  expect(got.length).toBe(1)
})

test('an update after a long quiet spell doesn\'t wake Claude at once', async ($, on) => {
  const { clock, got, tell } = world($, on, ['a', 'b'])
  await clock.advance(3 * HOUR)
  await tell(note('a', WAITS, 'step 1'))
  await clock.advance(54 * MIN)
  expect(got).toEqual([])
  await clock.advance(1 * MIN)
  expect(got.length).toBe(1)
})

test('however many turns have failed, it is tried again within 4 hours', async ($, on) => {
  const { at, clock, got, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'report A'))
  at.ends = { reason: 'error' }
  for (let i = 0; i < 20; i++) await say('hello?')
  await clock.advance(29 * MIN)
  expect(got.length).toBe(20)
  await clock.advance(1 * MIN) // only its own tries make the wait longer
  expect(got.length).toBe(21)
  await clock.advance(5 * 24 * HOUR)
  const tries = got.length
  expect(tries).toBeLessThan(20 + 35)
  at.ends = { reason: 'answer' }
  await clock.advance(4 * HOUR)
  expect(got.length).toBe(tries + 1)
  await clock.advance(48 * HOUR)
  expect(got.length).toBe(tries + 1)
})

test('an agent that somebody stopped, and then Esc: Claude doesn\'t come back to it', async ($, on) => {
  const { at, clock, got, tell } = world($, on, ['a', 'b'])
  at.ends = { reason: 'aborted', usage: undefined }
  await tell(note('a', 'was stopped', '', 'killed'))
  expect(got.length).toBe(1)
  at.ends = { reason: 'answer' }
  await clock.advance(24 * HOUR)
  expect(got.length).toBe(1)
})

test('agents that fail at the usage limit, and Claude with them: it hears of them later', async ($, on) => {
  const { at, clock, got, tell } = world($, on, ['a', 'b'])
  at.ends = { reason: 'error' }
  await tell(note('a', 'failed', 'limit', 'failed'))
  await tell(note('b', 'failed', 'limit', 'failed'))
  expect(got.length).toBe(2)
  at.ends = { reason: 'answer' }
  await clock.advance(HOUR)
  expect(got.length).toBe(3)
  expect(got[2]).toContain('2 agent reports have come in')
  await clock.advance(24 * HOUR)
  expect(got.length).toBe(3)
})

test('a clock that runs slow stops nothing', async ($, on) => {
  const { at, clock, got, tell } = world($, on, ['a', 'b'])
  at.pace = 0.9999
  await tell(note('a', WAITS, 'step 1'))
  await clock.advance(HOUR)
  expect(got.length).toBe(1)
  await tell(note('a', 'finished', 'A'))
  await clock.advance(5 * MIN)
  expect(got.length).toBe(2)
})

test('a turn that read them and then died on an API error has read them', async ($, on) => {
  const { at, clock, got, tell } = world($, on, ['a', 'b', 'c'])
  await tell(note('a', 'finished', 'report A'))
  at.ends = { reason: 'error', usage: {} }
  await clock.advance(24 * HOUR)
  expect(got.length).toBe(1)
})

test('after Esc with only updates waiting, they wait their hour', async ($, on) => {
  const { at, clock, got, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', WAITS, 'step 1'))
  at.ends = { reason: 'aborted', usage: undefined }
  await say('one')
  at.ends = { reason: 'answer' }
  await clock.advance(54 * MIN)
  expect(got.length).toBe(1)
  await clock.advance(1 * MIN)
  expect(got.length).toBe(2)
})

test('the person, a failure and other work go at once, and what waits is read with them', async ($, on) => {
  const { clock, got, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'report A'))
  await say('hello')
  expect(got[0]).toMatch(/report A[\s\S]*hello/)
  await tell(note('b', 'failed', 'broke', 'failed'))
  await tell('<task-notification>\n<task-id>x</task-id>\n<summary>Background command "make" completed (exit code 0)</summary>\n</task-notification>')
  expect(got.length).toBe(3)
  await clock.advance(HOUR)
  expect(got.length).toBe(3)
})

const FAILED = '<task-notification>\n<task-id>x</task-id>\n<status>failed</status>\n<summary>Background command "make" failed with exit code 2</summary>\n</task-notification>'
for (const [name, before, after] of [
  ['report, failed command, report', [note('b', WAITS, 'one'), FAILED], note('b', WAITS, 'two')],
  ['failed command, repeat', [FAILED], note('a', WAITS, 'Waiting.')],
  ['repeat, failed command, repeat', [note('a', WAITS, 'Waiting.'), FAILED], note('a', WAITS, 'Waiting. ')],
  ['an agent that failed, report', [note('b', 'failed', '', 'failed')], note('a', WAITS, 'new')],
  ['a message, repeat', ['<agent-message from="b">x</agent-message>'], note('a', WAITS, 'Waiting.')],
] as const)
  test(`together with others, what is urgent is read at once: ${name}`, async ($, on) => {
    const { clock, got, tell, say, together } = world($, on, ['a', 'b'])
    await tell(note('a', WAITS, 'Waiting.'))
    await say('hello')
    expect(got.length).toBe(1)
    await together(...before, after)
    expect(got.length).toBe(2)
    await together(note('a', WAITS, 'three'), note('b', 'finished', 'four')) // and only then
    expect(got.length).toBe(2)
    await clock.advance(4 * MIN)
    expect(got.length).toBe(3)
  })

test('a failure whose row is stored only after its turn has begun is read at once too', async ($, on) => {
  const { at, got, tell } = world($, on, ['a', 'b'])
  at.lateRow = FAILED
  await tell(note('a', WAITS, 'one'))
  expect(got.length).toBe(1)
  at.lateRow = undefined
  await tell(note('a', WAITS, 'two')) // and the next pause waits again
  expect(got.length).toBe(1)
})

test('"working again" comes in without being submitted, and makes nothing urgent', async ($, on) => {
  const { got, tell } = world($, on, ['a', 'b'])
  await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text: note('a', 'is working again: x', '', '') }] }, door: 'prompt', origin: { kind: 'task-notification' }, uuid: 'u' } as any)
  await tell(note('a', WAITS, 'one'))
  expect(got).toEqual([])
})

test('the last agent\'s own report is read at once, with a repeat behind it', async ($, on) => {
  const running = ['a', 'b']
  const { got, tell, together } = world($, on, running)
  await tell(note('a', WAITS, 'Waiting.'))
  running.shift()
  await together(note('b', 'finished', 'B'), note('b', 'is working again: x', '', ''))
  expect(got.length).toBe(1)
})

test('what came during a turn, and was read in it, makes the next pause no more urgent', async ($, on) => {
  const { got, tell } = world($, on, ['a', 'b'])
  await tell(FAILED, 'turn')
  await tell(note('a', WAITS, 'Waiting.'))
  expect(got).toEqual([])
})

test('after an API error they still count as waiting', async ($, on) => {
  const { at, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'A'))
  at.ends = { reason: 'error' }
  await say('hello')
  expect(await drawn($, 'AbovePrompt', { hasSurvey: false, isCollapsed: false, isWorking: false })).toBe('1 agent report, read within 4 minutes')
})

test('the wait counts from the main thread\'s last answer, not from the report or a skipped turn', async ($, on) => {
  const { clock, got, tell, say } = world($, on, ['a', 'b'])
  await say('hello')
  await clock.advance(3 * MIN)
  await $.turn.complete({ turnId: 'x', answer: '', reason: 'answer', agentId: 'a' } as any) // a subagent's turn doesn't count
  await tell(note('a', 'finished', 'A'))
  expect(got.length).toBe(1)
  await clock.advance(1 * MIN)
  expect(got.length).toBe(2)
  await clock.advance(10 * MIN)
  await tell(note('b', 'finished', 'B')) // after a quiet spell: at once
  expect(got.length).toBe(3)
})

test('a turn meanwhile starts the wait again', async ($, on) => {
  const { clock, got, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'A'))
  await clock.advance(2 * MIN)
  await say('hello')
  await tell(note('b', 'finished', 'B'))
  await clock.advance(3 * MIN)
  expect(got.length).toBe(1)
  await clock.advance(1 * MIN)
  expect(got.length).toBe(2)
})

test('many at the same moment: none is lost, none is read twice', async ($, on) => {
  const { clock, got, tell } = world($, on, ['a', 'b'])
  const all = Array.from({ length: 100 }, (_, i) => `W${i}.`)
  await Promise.all(all.map((words, i) => tell(note(i % 2 ? 'a' : 'b', 'finished', words))))
  await clock.advance(HOUR)
  expect(got.length).toBe(1)
  expect(all.filter(words => count(got, words) !== 1)).toEqual([])
})

test('Esc before Claude has read them: they still wait, and are read', async ($, on) => {
  const { clock, got, at, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'report A'))
  at.ends = { reason: 'aborted', usage: undefined }
  await say('one')
  at.ends = { reason: 'answer' }
  await clock.advance(4 * MIN)
  expect(got.length).toBe(2)
  await clock.advance(HOUR)
  expect(got.length).toBe(2)
})

test('nothing is asked while Claude is at work: that turn reads them', async ($, on) => {
  const { clock, got, tell } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'report A'))
  await $.turn.start({ text: 'a long one', turnId: 'long' })
  await clock.advance(10 * MIN)
  await $.turn.complete({ turnId: 'long', answer: 'ok', reason: 'answer', usage: {} } as any)
  await clock.advance(HOUR)
  expect(got).toEqual([])
})

test('a prompt of ours that is refused comes again', async ($, on) => {
  const fails = { drop: false }
  const { clock, got, tell } = world($, on, ['a', 'b'], {}, fails)
  await tell(note('a', 'finished', 'report A'))
  fails.drop = true
  await clock.advance(5 * MIN)
  expect(got).toEqual([])
  fails.drop = false
  await clock.advance(4 * MIN)
  expect(count(got, 'report A')).toBe(1)
})

test('a report that is refused holds up nothing', async ($, on) => {
  const fails = { drop: true }
  const { clock, got, tell, say } = world($, on, ['a', 'b'], {}, fails)
  await tell(note('a', 'finished', 'report A'))
  fails.drop = false
  await say(note('a', 'finished', 'report A')) // the person pastes the same words
  expect(got.length).toBe(1)
  await clock.advance(HOUR)
  expect(got.length).toBe(1)
})

test('a list that fails: the report goes at once', async ($, on) => {
  const { got, tell } = world($, on, ['a', 'b'], {}, { list: true })
  await tell(note('a', 'finished', 'A'))
  expect(count(got, 'A')).toBeGreaterThan(0)
})

test('without a person at the prompt (claude -p), nothing waits', async ($, on) => {
  const { got, tell } = world($, on, ['a', 'b'])
  await start($, false)
  await tell(note('a', WAITS, 'A'))
  await tell(note('a', WAITS, 'A'))
  expect(got.length).toBe(2)
})

test('a skipped turn that something joins is a turn like any other', async ($, on) => {
  const { hooks, tell } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'A'))
  const step = ($ as any).turn.step({ turnId: 't1', index: 1, model: 'm', messageCount: 1 })
  let result = await step.next()
  while (!result.done) result = await step.next()
  expect(result.value.answer).toBe('ok')
  await ($ as any).classic.Stop({ stop_hook_active: false })
  expect(hooks).toEqual(['stop'])
})

test('settings hooks hear of real turns only', async ($, on) => {
  const { hooks, tell, say } = world($, on, ['a', 'b'])
  await tell(note('a', 'finished', 'A'))
  await tell(note('a', WAITS, 'B'))
  await tell(note('a', WAITS, 'B'))
  expect(hooks).toEqual([])
  await say('hello')
  await tell(note('b', 'failed', 'x', 'failed'))
  expect(hooks).toEqual(['prompt', 'stop', 'prompt', 'stop'])
})

const drawn = async ($: any, component: string, props: object, requestId = 'r') => {
  const ui = await $.ui.mount({ plugin: 'quiet-agents', surface: 'terminal', component, props, requestId })
  const text = (await ui.find({ type: 'Text' }))?.text
  await ui.unmount()
  return text
}

test('what wakes Claude says how many reports have come in', async ($, on) => {
  const { clock, got, tell } = world($, on, ['a', 'b', 'c'])
  await tell(note('a', 'finished', 'A'))
  await clock.advance(5 * MIN)
  expect(got[0]).toContain('1 agent report has come in. Time to read it.')
  await tell(note('a', 'finished', 'A2'))
  await tell(note('b', 'finished', 'B'))
  await clock.advance(5 * MIN)
  expect(got[1]).toContain('2 agent reports have come in. Time to read them.')
  expect(got.length).toBe(2)
})

test('the line above the prompt counts what waits', async ($, on) => {
  const { tell, say } = world($, on, ['a', 'b', 'c'])
  const line = () => drawn($, 'AbovePrompt', { hasSurvey: false, isCollapsed: false, isWorking: false })
  await tell(note('a', 'finished', 'A'))
  expect(await line()).toBe('1 agent report, read within 4 minutes')
  await tell(note('b', 'finished', 'B'))
  await tell(note('b', 'is working again: x', '', ''))
  expect(await line()).toBe('2 agent reports, read within 4 minutes')
  await say('hello')
  expect(await line()).toBeUndefined()
})

test('on screen: no pauses and no lines of skipped turns, but news, and everything in the full view', async ($, on) => {
  const { at, tell, say } = world($, on, ['a', 'b'])
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return Text({ children: 'drawn' })
  })
  const message = (text: string, isExpanded = false, kind = 'task-notification') => drawn($, 'UserMessage', { text, isExpanded, origin: { kind } })
  const pause = `Agent "a job" ${WAITS}`
  const again = 'Agent "a job" is working again: x'
  for (const text of [pause, again]) expect(await message(text)).toBeUndefined()
  for (const shown of [[pause, true], [pause, false, 'composer'], ['Agent "a job" finished'], ['Agent "a job" failed']] as const) expect(await message(...shown)).toBe('drawn')
  const line = (durationMs: number, isExpanded = false) => drawn($, 'TurnDuration', { word: 'Baked', durationMs, isExpanded })
  expect(await line(30)).toBeUndefined()
  expect(await line(30, true)).toBe('drawn')
  expect(await line(4000)).toBe('drawn')
  // On a busy computer a skipped turn can take longer.
  at.ends = { durationMs: 2345 } as any
  await tell(note('a', WAITS, 'A'))
  at.ends = { durationMs: 3456 } as any
  await say('hello')
  expect(await line(2345)).toBeUndefined()
  expect(await line(2345, true)).toBe('drawn')
  expect(await line(3456)).toBe('drawn')
})

test('the same words after a message to that agent are its answer', async ($, on) => {
  const { at, tell } = world($, on, ['a', 'b'])
  const write = (to: string, agentId?: string) => ($ as any).session.send({ to, text: 'job 2', agentId })
  const heard = () => at.rows.filter(row => row.text.includes('Done.')).length
  await tell(note('a', WAITS, 'Done.'))
  await write('b')
  await write('a', 'b') // another agent's message, not the main thread's
  await tell(note('a', WAITS, 'Done.'))
  expect(heard()).toBe(2) // 'b' had said nothing, so it could have been a name
  await tell(note('b', WAITS, 'B'))
  await write('b')
  await tell(note('a', WAITS, 'Done.'))
  expect(heard()).toBe(2)
  await write('a')
  await tell(note('a', WAITS, 'Done.'))
  expect(heard()).toBe(3)
})

test('words that came during a turn are not remembered: a message may have crossed them', async ($, on) => {
  const { at, tell } = world($, on, ['a', 'b'])
  await tell(note('a', WAITS, 'Done.'), 'turn')
  await tell(note('a', WAITS, 'Done.'))
  expect(at.rows.filter(row => row.text.includes('Done.')).length).toBe(2)
})

// (/clear, /resume and /branch can't be raised here: only Claude Code answers session.load. A start opens one the same way.)
test('after a crash, what nobody has read is still read, once', async ($, on) => {
  const { clock, got, at } = world($, on, [])
  at.rows = [note('a', WAITS, 'old'), 'ok', 'hello', note('a', 'finished', 'report A'), 'No response requested.', '(no content)'].map((text, i) => ({ role: i === 1 || i === 4 ? 'assistant' : 'user', text }))
  await start($)
  await clock.advance(4 * MIN)
  expect([got.length, count(got, 'report A'), count(got, 'old')]).toEqual([1, 1, 0])
  await clock.advance(HOUR)
  expect(got.length).toBe(1)
})

test('what waits stays with its conversation, and in a new one nothing has been heard', async ($, on) => {
  const { clock, got, at, tell } = world($, on, ['a', 'b'])
  await start($)
  await tell(note('a', WAITS, 'Waiting.'))
  await tell(note('b', 'finished', 'report B'))
  const before = at.rows
  at.path = '/other.jsonl'
  at.rows = []
  await start($)
  await clock.advance(HOUR)
  await tell(note('a', WAITS, 'Waiting.'))
  expect(got).toEqual([])
  expect(at.rows.at(-1)?.text).toContain('Waiting.') // not a repeat here
  at.path = '/t.jsonl'
  at.rows = before
  await start($)
  await clock.advance(4 * MIN)
  expect(got.length).toBe(1)
  expect(got[0]).toMatch(/Waiting[\s\S]*report B/)
})

test('what 0.8 still held stays on disk until it is in', async ($, on) => {
  const fails = { drop: true }
  const { clock, got, disk } = world($, on, ['a', 'b'], { '/t.jsonl': [['a', note('a', 'finished', 'report A')]] }, fails)
  await start($)
  await clock.advance(1 * MIN)
  expect([got.length, disk.size]).toEqual([0, 1])
  fails.drop = false
  await clock.advance(4 * MIN)
  expect([got.length, disk.size]).toEqual([1, 0])
})

test('what 0.8 still held is read at once, once', async ($, on) => {
  const { clock, got, disk } = world($, on, ['a', 'b'], { '/t.jsonl': [['a', note('a', 'finished', 'report A')], ['b', note('b', WAITS, 'report B')]] })
  await start($)
  await clock.advance(1)
  expect([got.length, count(got, 'report A'), count(got, 'report B'), disk.size]).toEqual([1, 1, 1, 0])
  await clock.advance(HOUR)
  expect(got.length).toBe(1)
})

// Between subagents: `w` has written to `a`, whose reports Claude Code then copies to it.
const provider = { kind: 'engine' }
const says = ($: any, agentId: string, text: string, copiedTo: string[] = []) =>
  $.agent.report({ agentId, subagentType: 'x', provider, status: 'completed', text, copiedTo })
const row = ($: any, text: string, { door = 'prompt', agentId = 'w', kind = text.startsWith('<task') ? 'task-notification' : 'peer' } = {}) =>
  $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door, origin: { kind }, uuid: 'u', agentId })
/** Claude Code wakes `w` with this. Does its turn start? */
const wake = async ($: any, text: string, agentId = 'w') => {
  const { deny } = await $.agent.spawn({ tool_use_id: 't', prompt: text, description: 'x', subagentType: 'x', provider, parentModel: 'm', background: true, fork: false, resume: { agentId } })
  if (deny !== undefined) return false
  await $.turn.start({ text, turnId: 't', agentId })
  await row($, text, { agentId })
  return true
}
/** `a` stops with these words, and `w` gets a copy. */
const stop = async ($: any, words = 'Waiting.') => (await says($, 'a', words, ['w']), wake($, note('a', WAITS, words)))
const send = ($: any, to = 'a', agentId = 'w') => $.session.send({ to, text: 'x', agentId })
const letter = (from: string) => `Another Claude session sent a message:\n<agent-message from="${from}">\nx\n</agent-message>`
/** `w` writes to `a`, which reads it. */
const ask = async ($: any) => (await send($), row($, letter('w'), { agentId: 'a' }))
const handed = (session: any) => session.appended().filter((r: any) => r.door === 'note').map((r: any) => r.message.content[0].text)

test('whoever writes to an agent is woken by one answer; the rest come with its next turn, in order', async ($, on) => {
  world($, on, ['a', 'w'])
  const session = mock.session(on)
  await ask($)
  expect(await stop($)).toBe(true)
  for (const words of ['one', 'two', 'three']) expect(await stop($, words)).toBe(false)
  expect(handed(session)).toEqual([])
  expect(await wake($, '<task-notification><summary>Background command "x" completed</summary></task-notification>')).toBe(true)
  expect(handed(session).length).toBe(1)
  expect(handed(session)[0]).toMatch(/one[\s\S]*two[\s\S]*three/)
  await wake($, 'again')
  expect(handed(session).length).toBe(1)
  await ask($)
  expect(await stop($)).toBe(true)
  expect(await stop($)).toBe(false)
})

test('a message, a finish, a failure, its own work and its own agents wake it at once', async ($, on) => {
  world($, on, ['a', 'w'])
  await stop($)
  expect(await stop($)).toBe(false)
  for (const text of [letter('b'), note('a', 'finished', 'DONE'), note('a', 'failed', 'x', 'failed'), note('b', WAITS, 'x'), `${note('a', WAITS, 'x')}\n${note('b', 'failed', '')}`]) expect(await wake($, text)).toBe(true)
  for (const words of ['one', 'two', 'two']) {
    await says($, 'a', words) // copied to nobody: `w` started it
    expect(await wake($, note('a', WAITS, words))).toBe(true)
  }
})

test('a message to one agent leaves the others answered; one to a name could be to any of them', async ($, on) => {
  world($, on, ['a', 'b', 'w'])
  await stop($)
  await says($, 'b', 'x')
  await send($, 'b')
  expect(await stop($)).toBe(false)
  await send($, 'some name')
  expect(await stop($)).toBe(true)
})

test('words said before the agent has read the message are not the answer', async ($, on) => {
  world($, on, ['a', 'w'])
  await send($)
  expect(await stop($, 'about something else')).toBe(true)
  expect(await stop($, 'still something else')).toBe(true)
  await row($, letter('w'), { agentId: 'a', door: 'delivery' })
  expect(await stop($, 'the answer')).toBe(true)
  expect(await stop($)).toBe(false)
})

test('an answer that comes during its turn is one; a message that quotes a notice is none', async ($, on) => {
  world($, on, ['a', 'w'])
  await ask($)
  await says($, 'a', 'x', ['w'])
  await row($, note('a', WAITS, 'x'), { kind: 'peer' })
  expect(await stop($)).toBe(true)
  await ask($)
  await says($, 'a', 'x', ['w'])
  await row($, note('a', WAITS, 'x'), { door: 'delivery' })
  expect(await stop($)).toBe(false)
  expect(await wake($, `${letter('a')}\n${note('a', WAITS, 'x')}`)).toBe(true)
})

test('whatever else happens, they are read within 5 minutes, all in one message', async ($, on) => {
  const { clock, at } = world($, on, ['a', 'w'])
  await stop($)
  await clock.advance(HOUR)
  expect(at.sent).toEqual([])
  await stop($, 'The port is 4040. Waiting for your OK.')
  await clock.advance(3 * MIN)
  await stop($, 'second')
  await clock.advance(1 * MIN)
  expect(at.sent).toEqual([])
  await clock.advance(1 * MIN)
  expect(at.sent.length).toBe(1)
  expect(at.sent[0]).toMatch(/^w: [\s\S]*4040[\s\S]*second/)
  await clock.advance(24 * HOUR)
  expect(at.sent.length).toBe(1)
})

test('after a turn of its own the next ones get 5 minutes of their own', async ($, on) => {
  const { clock, at } = world($, on, ['a', 'w'])
  await stop($)
  await stop($, 'old')
  await clock.advance(3 * MIN)
  await wake($, 'its command finished')
  await clock.advance(1 * MIN)
  await stop($, 'new')
  await clock.advance(4 * MIN)
  expect(at.sent).toEqual([])
  await clock.advance(1 * MIN)
  expect(at.sent.length).toBe(1)
  expect(at.sent[0]?.includes('old')).toBe(false)
})

test('a wake-up that is refused: the main thread gets them, once', async ($, on) => {
  const { clock, at, got, disk } = world($, on, ['a', 'w'])
  at.isRefused = true
  await stop($)
  await stop($, 'one')
  await stop($, 'two')
  await clock.advance(HOUR)
  expect(at.sent.length).toBe(1)
  expect([got.length, count(got, 'one'), count(got, 'two'), count(got, 'Agent w has not read')]).toEqual([1, 1, 1, 1])
  expect(disk.size).toBe(0)
})

test('with the 5-minute cache, or nobody at the prompt, nothing waits', async ($, on) => {
  const { at } = world($, on, ['a', 'w'])
  await stop($)
  at.cacheTtl = '5m'
  expect(await stop($)).toBe(true)
  at.cacheTtl = '1h'
  expect(await stop($)).toBe(false)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false } as any)
  expect(await stop($)).toBe(true)
})

const KEPT = [['w', [note('a', WAITS, 'The port is 4040.')]]]
test('after a reload their 5 minutes start again', async ($, on) => {
  const { clock, at, disk } = world($, on, ['w'], { '/t.jsonl later': KEPT })
  await start($)
  await clock.advance(5 * MIN)
  expect(count(at.sent, '4040')).toBe(1)
  expect(disk.size).toBe(0)
})

test('after a crash the main thread gets them, once', async ($, on) => {
  const { clock, at, got, disk } = world($, on, [], { '/t.jsonl later': KEPT })
  await start($)
  await clock.advance(HOUR)
  expect(at.sent).toEqual([])
  expect([got.length, count(got, '4040'), count(got, 'Agent w has not read')]).toEqual([1, 1, 1])
  expect(disk.size).toBe(0)
})

test('/clear and /resume: the agents live on, and so does what waits for them, with nothing left behind', async ($, on) => {
  const { clock, at, got, disk } = world($, on, ['a', 'w'])
  await start($)
  await stop($)
  await stop($, 'news')
  expect([...disk.keys()]).toEqual(['/t.jsonl later'])
  at.path = '/other.jsonl'
  await start($)
  expect([...disk.keys()]).toEqual(['/other.jsonl later'])
  await clock.advance(5 * MIN)
  expect(count(at.sent, 'news')).toBe(1)
  at.path = '/t.jsonl'
  await start($)
  await clock.advance(HOUR)
  expect([got.length, disk.size]).toEqual([0, 0])
})

test('one that was stopped, and is resumed after more than 5 minutes, still gets them', async ($, on) => {
  const { at, clock } = world($, on, ['a', 'w'])
  const session = mock.session(on)
  await stop($); await stop($, 'LATER-ONE')
  at.status = 'killed'; await clock.advance(10 * MIN); at.status = 'running'
  await wake($, letter('b'))
  expect(handed(session).length).toBe(1)
})

test('a row that is refused late takes nothing\'s place', async ($, on) => {
  const { disk } = world($, on, ['a', 'w'])
  let refuse = () => {}
  const isLate = new Promise<void>(resolve => (refuse = resolve))
  on('session.append', { door: 'note' }, async () => (await isLate, { deny: 'too late' }))
  await stop($)
  await stop($, 'old')
  await $.agent.spawn({ tool_use_id: 't', prompt: letter('b'), description: 'x', subagentType: 'x', provider, parentModel: 'm', background: true, fork: false, resume: { agentId: 'w' } } as any)
  const started = $.turn.start({ text: 'x', turnId: 't', agentId: 'w' })
  await stop($, 'new')
  refuse()
  await started
  expect(JSON.stringify(disk.get('undefined later') ?? disk.get('/t.jsonl later') ?? disk.get(' later'))).toMatch(/old[\s\S]*new/)
})

for (const status of ['waiting', 'running'])
  test(`one that was ${status} and is gone from the list is not brought back`, async ($, on) => {
    const agents = ['a', 'w']
    const { at, clock, got } = world($, on, agents)
    const session = mock.session(on)
    at.status = status
    await stop($)
    await stop($, 'LATER-ONE')
    agents.pop()
    await clock.advance(HOUR)
    expect(at.sent).toEqual([])
    if (status === 'running') return expect(count(got, 'LATER-ONE')).toBe(1) // can't tell: the main thread's to judge
    expect(got).toEqual([])
    await wake($, letter('b')) // somebody resumes it
    expect(count(handed(session), 'LATER-ONE')).toBe(1)
  })

test('one that had ended and has only left the list is woken', async ($, on) => {
  const agents = ['a', 'w']
  const { at, clock } = world($, on, agents)
  at.status = 'completed'
  await stop($)
  await stop($, 'LATER-ONE')
  agents.pop()
  await clock.advance(5 * MIN)
  expect(count(at.sent, 'LATER-ONE')).toBe(1)
})

test('a list that fails when the time is up: the main thread gets them', async ($, on) => {
  const fails: any = {}
  const { at, clock, got } = world($, on, ['a', 'w'], {}, fails)
  await stop($)
  await stop($, 'LATER-ONE')
  fails.list = true
  await clock.advance(HOUR)
  expect([at.sent.length, count(got, 'LATER-ONE')]).toEqual([0, 1])
})
