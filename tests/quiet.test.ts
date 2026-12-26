import { expect, mock, test } from 'claude-code/testing'

const note = (task: string, how: string, result = '', status = 'completed') =>
  `<task-notification>\n<task-id>${task}</task-id>\n${status ? `<status>${status}</status>\n` : ''}<summary>Agent "${task} job" ${how}</summary>\n<result>${result}</result>\n</task-notification>`
const WAITS = 'is waiting on its own background work'
const world = (on: any, running: string[], stored = {}, fails: { drop?: boolean; list?: boolean; store?: boolean } = {}) => {
  const clock = mock.clock(on)
  const got: string[] = []
  const disk = new Map<string, unknown>(Object.entries(stored))
  on('store.get', async (_: any, e: any) => {
    const value = disk.get(e.key)
    await at.reading
    return { value }
  })
  on('store.set', (_: any, e: any) => {
    if (fails.store) throw new Error('disk')
    disk.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_: any, e: any) => (disk.delete(e.key), { value: undefined }))
  const at: { path: string; reading?: Promise<void>; sent: string[]; isRefused?: boolean; status: string; cacheTtl: string } = { path: '/t.jsonl', sent: [], status: 'running', cacheTtl: '1h' }
  on('session.send', (_: any, e: any) => {
    if (e.origin?.kind === 'plugin') at.sent.push(`${e.to}: ${e.text}`)
    return at.isRefused ? { isDelivered: false, reason: 'no' } : { isDelivered: true }
  })
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('agent.report', (_: any, e: any) => ({ text: e.text, review: 'cleared' }))
  on('agent.spawn', (_: any, e: any) => ({ model: 'm', agentId: e.resume?.agentId ?? 'new' }))
  on('session.info', () => ({ value: { transcriptPath: at.path } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('agent.list', () => {
    if (fails.list) throw new Error('list')
    return { value: running.map(id => ({ id, status: at.status, lastRequest: { at: 0, model: 'm', cacheTtl: at.cacheTtl } })) }
  })
  on('prompt.submit', (_: any, e: any) => {
    if (fails.drop) return { drop: 'blocked' }
    got.push([e.text, ...(e.context ?? [])].join('\n+\n'))
    return { text: e.text }
  })
  return { clock, got, disk, at }
}
const tell = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'task-notification' } })
const turn = ($: any, agentId?: string) => $.turn.complete({ turnId: 't', answer: '', reason: 'answer', agentId })
const say = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

test('the only agent at work is heard at once', async ($, on) => {
  const { got } = world(on, ['a'])
  await tell($, note('a', 'finished', 'done'))
  expect(got.length).toBe(1)
})

test('with others at work, reports come together, each once', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b', 'c'])
  await tell($, note('a', WAITS, 'first'))
  await tell($, note('a', WAITS, 'Nothing for me here.')) // takes nothing's place
  await tell($, note('a', WAITS, 'first'))
  await tell($, note('a', 'finished', 'second'))
  await tell($, note('b', 'finished', 'B'))
  expect(got).toEqual([])
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(1)
  expect(got[0]).toContain('second')
  expect(got[0]).toContain('B')
  expect(got[0]).toContain('Nothing for me here.')
  expect(got[0]?.split('first').length).toBe(2)
  await clock.advance(60 * 60_000)
  expect(got.length).toBe(1)
})

test('a repeat, and "working again", are never news', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  await tell($, note('a', WAITS, 'Waiting.'))
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(1)
  for (let i = 0; i < 20; i++) await tell($, note('a', WAITS, 'Waiting.'))
  await tell($, note('a', 'is working again: another agent (b) sent it a message', '', ''))
  await clock.advance(60 * 60_000)
  expect(got.length).toBe(1)
})

test('the person, a failure and other work go at once, and take what waits along', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  await tell($, note('a', 'finished', 'report A'))
  await say($, 'hello')
  expect(got[0]).toContain('hello')
  expect(got[0]).toContain('report A')
  await tell($, note('b', 'failed', 'broke', 'failed'))
  expect(got.length).toBe(2)
  await tell($, '<task-notification>\n<task-id>x</task-id>\n<summary>Background command "make" completed (exit code 0)</summary>\n</task-notification>')
  expect(got.length).toBe(3)
  await clock.advance(60 * 60_000)
  expect(got.length).toBe(3)
})

test('what waited when Claude Code died is delivered after a restart', async ($, on) => {
  const { clock, got } = world(on, [], { '/t.jsonl': [['a', note('a', 'finished', 'report A')]] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(1)
  expect(got[0]).toContain('report A')
})

test('the wait counts from the main thread\'s last turn, not from the report', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  await turn($)
  await clock.advance(3 * 60_000)
  await turn($, 'a') // a subagent's turn doesn't count
  await tell($, note('a', 'finished', 'A'))
  expect(got.length).toBe(0)
  await clock.advance(60_000)
  expect(got.length).toBe(1)
})

test('after a quiet spell the first report goes at once', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  await turn($)
  await clock.advance(10 * 60_000)
  await tell($, note('a', 'finished', 'A'))
  expect(got.length).toBe(1)
})

test('a turn meanwhile starts the wait again', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  await tell($, note('a', 'finished', 'A'))
  await clock.advance(2 * 60_000)
  await say($, 'hello')
  await turn($)
  await tell($, note('b', WAITS, 'B'))
  await clock.advance(3 * 60_000)
  expect(got.length).toBe(1)
  await clock.advance(60_000)
  expect(got.length).toBe(2)
})

const count = (got: string[], words: string) => got.join('\n').split(words).length - 1
const HOUR = 60 * 60_000

test('nothing takes another report\'s place: each once, in order', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  for (const words of ['ANSWER 1', 'ANSWER 2', 'Nothing here.', 'x</result>ONE', 'x</result>TWO']) await tell($, note('a', WAITS, words))
  await tell($, note('a', 'finished', 'Nothing here.'))
  await clock.advance(HOUR)
  expect(got.length).toBe(1)
  for (const words of ['ANSWER 1', 'ANSWER 2', 'Nothing here.', 'ONE', 'TWO']) expect(count(got, words)).toBe(1)
  expect(got[0]!.indexOf('ANSWER 1') < got[0]!.indexOf('ANSWER 2')).toBe(true)
  expect(got[0]!.indexOf('TWO') < got[0]!.indexOf('Nothing here.')).toBe(true)
})

test('many at the same moment: none is lost, none comes twice', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  const all = Array.from({ length: 100 }, (_, i) => `W${i}.`)
  await Promise.all(all.map((words, i) => tell($, note(i % 2 ? 'a' : 'b', WAITS, words))))
  await clock.advance(HOUR)
  expect(all.filter(words => count(got, words) !== 1)).toEqual([])
})

test('Esc before Claude has read them brings them back; after, not', async ($, on) => {
  const { got } = world(on, ['a', 'b'])
  await tell($, note('a', 'finished', 'report A'))
  await say($, 'one')
  await $.turn.complete({ turnId: 't', answer: '', reason: 'aborted', isAborted: true, durationMs: 1 } as any)
  await say($, 'two')
  expect(got[1]).toContain('report A')
  await $.turn.complete({ turnId: 'u', answer: '', reason: 'aborted', isAborted: true, durationMs: 1, usage: { input_tokens: 1 } } as any)
  await say($, 'three')
  expect(count(got.slice(2), 'report A')).toBe(0)
})

test('a prompt typed during a turn, which Up takes back, takes none along', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  await tell($, note('a', 'finished', 'report A'))
  await ($ as any).prompt.submit({ text: 'typed', wait: false, turnId: 't', origin: { kind: 'composer' } })
  expect(got).toEqual(['typed'])
  await clock.advance(5 * 60_000)
  expect(got[1]).toContain('report A')
})

test('a prompt or a batch that is refused loses none', async ($, on) => {
  const fails = { drop: true }
  const { clock, got } = world(on, ['a', 'b'], {}, fails)
  await tell($, note('a', 'finished', 'report A'))
  await say($, 'blocked')
  await clock.advance(5 * 60_000)
  expect(got).toEqual([])
  fails.drop = false
  await clock.advance(5 * 60_000)
  expect(count(got, 'report A')).toBe(1)
})

test('a list or a disk that fails loses none and gives none twice', async ($, on) => {
  const fails = { list: true, store: true }
  const { clock, got } = world(on, ['a', 'b'], {}, fails)
  await tell($, note('a', 'finished', 'A1'))
  expect(count(got, 'A1')).toBe(1)
  fails.list = false
  await tell($, note('a', 'finished', 'A2'))
  await clock.advance(HOUR)
  expect([count(got, 'A1'), count(got, 'A2')]).toEqual([1, 1])
})

test('without a person at the prompt (claude -p), nothing waits', async ($, on) => {
  const { got } = world(on, ['a', 'b'])
  await $.session.start({ cwd: '/', surface: null, isInteractive: false } as any)
  await tell($, note('a', WAITS, 'A'))
  await tell($, note('a', WAITS, 'A'))
  expect(got.length).toBe(2)
})

test('the line above the prompt counts what waits', async ($, on) => {
  world(on, ['a', 'b', 'c'])
  const line = async () => {
    const ui = await $.ui.mount({ plugin: 'quiet-agents', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false } } as any)
    const text = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()
    return text
  }
  await tell($, note('a', 'finished', 'A'))
  expect(await line()).toBe('1 agent report waiting for the others')
  await tell($, note('b', 'finished', 'B'))
  expect(await line()).toBe('2 agent reports waiting for the others')
  await say($, 'hello')
  expect(await line()).toBeUndefined()
})


test('the same words after a message to that agent are its answer', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  const send = (to: string, agentId?: string) => ($ as any).session.send({ to, text: 'job 2', agentId })
  await tell($, note('a', WAITS, 'Done.'))
  await clock.advance(5 * 60_000)
  await send('b')
  await send('a', 'b') // another agent's message, not the main thread's
  await tell($, note('a', WAITS, 'Done.'))
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(2) // 'b' had said nothing, so it could have been a name
  await tell($, note('b', WAITS, 'B'))
  await clock.advance(5 * 60_000)
  await send('b')
  await tell($, note('a', WAITS, 'Done.'))
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(3)
  await send('a')
  await tell($, note('a', WAITS, 'Done.'))
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(4)
})

test('words that came during a turn are not remembered: a message may have crossed them', async ($, on) => {
  const { clock, got } = world(on, ['a', 'b'])
  await ($ as any).prompt.submit({ text: note('a', WAITS, 'Done.'), wait: false, turnId: 't', origin: { kind: 'task-notification' } })
  await clock.advance(5 * 60_000)
  await tell($, note('a', WAITS, 'Done.'))
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(2)
})

// Another conversation in the same window.
const start = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

// (/clear, /resume and /branch can't be raised here: only Claude Code answers session.load. A start opens one the same way.)
test('what waits stays with its conversation, and is there when that is opened again', async ($, on) => {
  const { clock, got, disk, at } = world(on, ['a', 'b'])
  await start($)
  await tell($, note('a', 'finished', 'REPORT'))
  at.path = '/other.jsonl'
  await start($)
  await clock.advance(5 * 60_000)
  await say($, 'next')
  await turn($)
  await tell($, note('b', 'finished', 'OTHER'))
  expect(got).toEqual(['next'])
  expect(JSON.stringify(disk.get('/t.jsonl'))).toContain('REPORT')
  at.path = '/t.jsonl'
  await start($)
  await say($, 'back')
  expect([count(got, 'REPORT'), count(got, 'OTHER')]).toEqual([1, 0])
  expect(disk.has('/t.jsonl')).toBe(false)
  at.path = '/other.jsonl'
  await start($)
  await say($, 'there')
  expect([count(got, 'REPORT'), count(got, 'OTHER')]).toEqual([1, 1])
})

test('a report that comes while another conversation opens takes nothing\'s place there', async ($, on) => {
  const { got, disk, at } = world(on, ['a', 'b'], { '/other.jsonl': [['x', note('x', 'finished', 'THERE')]] })
  await start($)
  let go = () => {}
  at.reading = new Promise(resolve => (go = resolve))
  at.path = '/other.jsonl'
  const opening = start($)
  await tell($, note('a', 'finished', 'MEANWHILE'))
  go()
  await opening
  await say($, 'next')
  expect(count(got, 'THERE')).toBe(1)
  expect(count(got, 'MEANWHILE')).toBe(0)
  expect(JSON.stringify(disk.get('/t.jsonl'))).toContain('MEANWHILE')
})

test('in a conversation just opened, nothing has been heard', async ($, on) => {
  const { clock, got, at } = world(on, ['a', 'b'])
  await start($)
  await tell($, note('a', WAITS, 'Waiting.'))
  await clock.advance(5 * 60_000)
  at.path = '/other.jsonl'
  await start($)
  await tell($, note('a', WAITS, 'Waiting.'))
  await clock.advance(5 * 60_000)
  expect(count(got, 'Waiting.')).toBe(2)
})

// Between subagents: `w` has written to `a`, whose reports Claude Code then copies to it.
const MIN = 60_000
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
  world(on, ['a', 'w'])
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
  world(on, ['a', 'w'])
  await stop($)
  expect(await stop($)).toBe(false)
  for (const text of [letter('b'), note('a', 'finished', 'DONE'), note('a', 'failed', 'x', 'failed'), note('b', WAITS, 'x'), `${note('a', WAITS, 'x')}\n${note('b', 'failed', '')}`]) expect(await wake($, text)).toBe(true)
  for (const words of ['one', 'two', 'two']) {
    await says($, 'a', words) // copied to nobody: `w` started it
    expect(await wake($, note('a', WAITS, words))).toBe(true)
  }
})

test('a message to one agent leaves the others answered; one to a name could be to any of them', async ($, on) => {
  world(on, ['a', 'b', 'w'])
  await stop($)
  await says($, 'b', 'x')
  await send($, 'b')
  expect(await stop($)).toBe(false)
  await send($, 'some name')
  expect(await stop($)).toBe(true)
})

test('words said before the agent has read the message are not the answer', async ($, on) => {
  world(on, ['a', 'w'])
  await send($)
  expect(await stop($, 'about something else')).toBe(true)
  expect(await stop($, 'still something else')).toBe(true)
  await row($, letter('w'), { agentId: 'a', door: 'delivery' })
  expect(await stop($, 'the answer')).toBe(true)
  expect(await stop($)).toBe(false)
})

test('an answer that comes during its turn is one; a message that quotes a notice is none', async ($, on) => {
  world(on, ['a', 'w'])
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
  const { clock, at } = world(on, ['a', 'w'])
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
  const { clock, at } = world(on, ['a', 'w'])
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
  const { clock, at, got, disk } = world(on, ['a', 'w'])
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
  const { at } = world(on, ['a', 'w'])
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
  const { clock, at, disk } = world(on, ['w'], { '/t.jsonl later': KEPT })
  await start($)
  await clock.advance(5 * MIN)
  expect(count(at.sent, '4040')).toBe(1)
  expect(disk.size).toBe(0)
})

test('after a crash the main thread gets them, once', async ($, on) => {
  const { clock, at, got, disk } = world(on, [], { '/t.jsonl later': KEPT })
  await start($)
  await clock.advance(HOUR)
  expect(at.sent).toEqual([])
  expect([got.length, count(got, '4040'), count(got, 'Agent w has not read')]).toEqual([1, 1, 1])
  expect(disk.size).toBe(0)
})

test('/clear and /resume: the agents live on, and so does what waits for them, with nothing left behind', async ($, on) => {
  const { clock, at, got, disk } = world(on, ['a', 'w'])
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
  const { at, clock } = world(on, ['a', 'w'])
  const session = mock.session(on)
  await stop($); await stop($, 'LATER-ONE')
  at.status = 'killed'; await clock.advance(10 * MIN); at.status = 'running'
  await wake($, letter('b'))
  expect(handed(session).length).toBe(1)
})

test('a row that is refused late takes nothing\'s place', async ($, on) => {
  const { disk } = world(on, ['a', 'w'])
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
    const { at, clock, got } = world(on, agents)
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
  const { at, clock } = world(on, agents)
  at.status = 'completed'
  await stop($)
  await stop($, 'LATER-ONE')
  agents.pop()
  await clock.advance(5 * MIN)
  expect(count(at.sent, 'LATER-ONE')).toBe(1)
})

test('a list that fails when the time is up: the main thread gets them', async ($, on) => {
  const fails: any = {}
  const { at, clock, got } = world(on, ['a', 'w'], {}, fails)
  await stop($)
  await stop($, 'LATER-ONE')
  fails.list = true
  await clock.advance(HOUR)
  expect([at.sent.length, count(got, 'LATER-ONE')]).toEqual([0, 1])
})

test('the line Claude Code prints for a prompt we dropped has no words; every other line is left alone', async ($, on) => {
  world(on, [])
  const line = async (text: string) =>
    ((await $.session.append({ message: { type: 'system', name: 'informational', content: [{ type: 'text', text }] }, door: 'notice', origin: { kind: 'engine' }, uuid: 'u' } as any)) as any).message.content[0].text
  expect(await line('Prompt dropped by a hook: waits for the others')).toBe(' ')
  expect(await line('Prompt dropped by a hook: nothing new')).toBe(' ')
  for (const text of ['Prompt dropped by a hook: blocked by policy', 'waits for the others', 'Conversation compacted']) expect(await line(text)).toBe(text)
})
