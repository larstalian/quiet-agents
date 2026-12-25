import { expect, mock, test } from 'claude-code/testing'

const note = (task: string, how: string, result = '', status = 'completed') =>
  `<task-notification>\n<task-id>${task}</task-id>\n${status ? `<status>${status}</status>\n` : ''}<summary>Agent "${task} job" ${how}</summary>\n<result>${result}</result>\n</task-notification>`
const WAITS = 'is waiting on its own background work'
const world = (on: any, running: string[], stored = {}) => {
  const clock = mock.clock(on)
  const got: string[] = []
  mock.store(on, stored)
  on('session.info', () => ({ value: { transcriptPath: '/t.jsonl' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('session.send', () => ({ isDelivered: true }))
  on('agent.list', () => ({ value: running.map(id => ({ id, status: 'running' })) }))
  on('prompt.submit', (_: any, e: any) => {
    got.push([e.text, ...(e.context ?? [])].join('\n+\n'))
    return { text: e.text }
  })
  return { clock, got }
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
