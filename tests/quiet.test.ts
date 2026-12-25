import { expect, mock, test } from 'claude-code/testing'

const note = (task: string, how: string, result = '', status = 'completed') =>
  `<task-notification>\n<task-id>${task}</task-id>\n${status ? `<status>${status}</status>\n` : ''}<summary>Agent "${task} job" ${how}</summary>\n<result>${result}</result>\n</task-notification>`
const WAITS = 'is waiting on its own background work'
const world = (on: any, running: string[], stored = {}, fails: { drop?: boolean; list?: boolean; store?: boolean } = {}) => {
  const clock = mock.clock(on)
  const got: string[] = []
  const disk = new Map<string, unknown>(Object.entries(stored))
  on('store.get', (_: any, e: any) => ({ value: disk.get(e.key) }))
  on('store.set', (_: any, e: any) => {
    if (fails.store) throw new Error('disk')
    disk.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_: any, e: any) => (disk.delete(e.key), { value: undefined }))
  const at = { path: '/t.jsonl' }
  on('session.send', () => ({ isDelivered: true }))
  on('session.info', () => ({ value: { transcriptPath: at.path } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('agent.list', () => {
    if (fails.list) throw new Error('list')
    return { value: running.map(id => ({ id, status: 'running' })) }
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
