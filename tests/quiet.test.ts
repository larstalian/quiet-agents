import { expect, mock, test } from 'claude-code/testing'

type Agent = { id: string; status: string; description: string; cwd: string }

/** `at` is what each agent is doing; it's the test's to change. */
const world = (on: any, at: Record<string, string>, stored = {}, fails: { drop?: boolean; list?: boolean; store?: boolean } = {}) => {
  const clock = mock.clock(on)
  const got: string[] = []
  const disk = new Map<string, unknown>(Object.entries(stored))
  on('store.get', (_: any, e: any) => ({ value: disk.get(e.key) }))
  on('store.set', (_: any, e: any) => {
    if (fails.store) throw new Error('disk')
    disk.set(e.key, e.value)
    return { value: undefined }
  })
  on('store.delete', (_: any, e: any) => {
    disk.delete(e.key)
    return { value: undefined }
  })
  on('session.info', () => ({ value: { transcriptPath: '/t.jsonl' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('agent.spawn', (_: any, e: any) => ({ model: 'm', agentId: e.description }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('agent.list', () => {
    if (fails.list) throw new Error('list')
    return { value: Object.entries(at).map(([id, status]): Agent => ({ id, status, description: `${id} job`, cwd: id === 'w' ? '/tree' : '/' })) }
  })
  on('agent.report', (_: any, e: any) => (e.subagentType === 'odd' ? { text: e.text, review: 'flagged', warning: 'Careful.' } : { text: e.text, review: 'cleared' }))
  on('prompt.submit', (_: any, e: any) => {
    if (fails.drop) return { drop: 'blocked' }
    got.push([e.text, ...(e.context ?? [])].join('\n+\n'))
    return { text: e.text }
  })
  return { clock, got }
}
/** An agent's report: `true` if it goes to the main thread now. */
const report = async ($: any, agentId: string, text: string, more = {}) =>
  (await $.agent.report({ agentId, subagentType: 'general-purpose', provider: { kind: 'engine' }, status: 'completed', text, ...more })).consumed === undefined
const say = ($: any, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
const turn = ($: any, agentId?: string) => $.turn.complete({ turnId: 't', answer: '', reason: 'answer', agentId })

test('the only agent at work is heard at once', async ($, on) => {
  world(on, { a: 'completed' })
  expect(await report($, 'a', 'done')).toBe(true)
})

test('with others at work, reports come together, the newest of each agent', async ($, on) => {
  const at: Record<string, string> = { a: 'waiting', b: 'completed', c: 'running' }
  const { clock, got } = world(on, at)
  expect(await report($, 'a', 'first')).toBe(false)
  at.a = 'completed'
  expect(await report($, 'a', 'second')).toBe(false)
  expect(await report($, 'b', 'B')).toBe(false)
  expect(got).toEqual([])
  await clock.advance(4 * 60_000)
  expect(got.length).toBe(1)
  expect(got[0]).toContain('Agent "a job" (a), finished:\nsecond')
  expect(got[0]).toContain('B')
  expect(got[0]?.includes('first')).toBe(false)
  await clock.advance(60 * 60_000)
  expect(got.length).toBe(1)
})

test('a repeat is never news, unless it was the last word', async ($, on) => {
  const at: Record<string, string> = { a: 'running' }
  const { clock, got } = world(on, at)
  expect(await report($, 'a', 'Waiting.')).toBe(true)
  at.a = 'waiting'
  for (let i = 0; i < 20; i++) {
    expect(await report($, 'a', 'Waiting.')).toBe(false)
    await clock.advance(5000)
  }
  expect(got).toEqual([])
  expect(await report($, 'a', 'Waiting.')).toBe(false)
  at.a = 'completed'
  await clock.advance(1000)
  expect(got).toEqual(['Agent "a job" (a), finished:\nWaiting.'])
})

test('a failure goes at once, and one for another agent is left alone', async ($, on) => {
  world(on, { a: 'failed', b: 'running' })
  expect(await report($, 'a', 'broke', { status: 'failed' })).toBe(true)
  expect(await report($, 'a', 'for b', { parentAgentId: 'b' })).toBe(true)
})

test('the last one at work brings the others in its report', async ($, on) => {
  const at: Record<string, string> = { a: 'completed', b: 'running' }
  const { clock, got } = world(on, at)
  await report($, 'a', 'A')
  at.b = 'completed'
  const last = await ($ as any).agent.report({ agentId: 'b', subagentType: 'general-purpose', provider: { kind: 'engine' }, status: 'completed', text: 'B' })
  expect(last.text).toBe('B\n\nThese waited for it:\n\nAgent "a job" (a), finished:\nA')
  await clock.advance(60 * 60_000)
  expect(got).toEqual([])
})

test('one the running turn may be waiting for goes at once', async ($, on) => {
  world(on, { a: 'completed', b: 'completed', c: 'running' })
  const spawn = (description: string, background: boolean) =>
    ($ as any).agent.spawn({ tool_use_id: 't', prompt: 'p', description, subagentType: 'general-purpose', provider: { kind: 'engine' }, parentModel: 'm', background, fork: false })
  await $.turn.start({ text: 'go', turnId: 't' })
  await spawn('a', false)
  await spawn('b', true)
  expect(await report($, 'a', 'A')).toBe(true)
  expect(await report($, 'b', 'B')).toBe(false)
  await turn($)
  expect(await report($, 'a', 'more')).toBe(false)
})

test('the person takes what waits along', async ($, on) => {
  const { clock, got } = world(on, { a: 'completed', b: 'running' })
  await report($, 'a', 'report A')
  await say($, 'hello')
  expect(got[0]).toContain('hello')
  expect(got[0]).toContain('report A')
  await clock.advance(60 * 60_000)
  expect(got.length).toBe(1)
})

test('a warning about a report stays with it', async ($, on) => {
  const { got } = world(on, { a: 'completed', b: 'running' })
  await report($, 'a', 'text', { subagentType: 'odd' })
  await say($, 'hello')
  expect(got[0]).toContain('Careful.\ntext')
})

test('what waited when Claude Code died is delivered after a restart', async ($, on) => {
  const { clock, got } = world(on, {}, { '/t.jsonl': [['a', 'report A']] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(4 * 60_000)
  expect(got).toEqual(['Agent "a" (a), finished:\nreport A'])
})

test("the wait counts from the main thread's last turn, not from the report", async ($, on) => {
  const { clock, got } = world(on, { a: 'completed', b: 'running' })
  await turn($)
  await clock.advance(3 * 60_000)
  await turn($, 'a') // a subagent's turn doesn't count
  await report($, 'a', 'A')
  expect(got.length).toBe(0)
  await clock.advance(60_000)
  expect(got.length).toBe(1)
})

test('after a quiet spell the first report goes at once', async ($, on) => {
  const { clock } = world(on, { a: 'completed', b: 'running' })
  await turn($)
  await clock.advance(10 * 60_000)
  expect(await report($, 'a', 'A')).toBe(true)
})

test('a turn meanwhile starts the wait again', async ($, on) => {
  const { clock, got } = world(on, { a: 'completed', b: 'waiting', c: 'running' })
  await report($, 'a', 'A')
  await clock.advance(2 * 60_000)
  await say($, 'hello')
  await turn($)
  await report($, 'b', 'B')
  await clock.advance(3 * 60_000)
  expect(got.length).toBe(1)
  await clock.advance(60_000)
  expect(got.length).toBe(2)
})

test('the line above the prompt counts what waits', async ($, on) => {
  world(on, { a: 'completed', b: 'completed', c: 'running' })
  const line = async () => {
    const ui = await $.ui.mount({ plugin: 'quiet-agents', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false } } as any)
    const text = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()
    return text
  }
  await report($, 'a', 'A')
  expect(await line()).toBe('1 agent report waiting for the others')
  await report($, 'b', 'B')
  expect(await line()).toBe('2 agent reports waiting for the others')
  await say($, 'hello')
  expect(await line()).toBeUndefined()
})

const start = ($: any, isInteractive = true) => $.session.start({ cwd: '/', surface: isInteractive ? 'terminal' : null, isInteractive })

test('of two that report at the same moment, one takes the other along', async ($, on) => {
  const { clock, got } = world(on, { a: 'running', b: 'running' })
  const one = (agentId: string, text: string) => ($ as any).agent.report({ agentId, subagentType: 'x', provider: { kind: 'engine' }, status: 'completed', text })
  const both = await Promise.all([one('a', 'A said'), one('b', 'B said')])
  const heard = both.map((r: any) => r.text ?? '').join('')
  expect(heard).toContain('A said')
  expect(heard).toContain('B said')
  await clock.advance(60 * 60_000)
  expect(got).toEqual([])
})

test('without a person at the prompt (claude -p), nothing waits', async ($, on) => {
  world(on, { a: 'completed', b: 'running' })
  await start($, false)
  expect(await report($, 'a', 'A')).toBe(true)
  expect(await report($, 'a', 'A')).toBe(true)
})

test('one that other agents get a copy of goes at once', async ($, on) => {
  world(on, { a: 'completed', b: 'running' })
  expect(await report($, 'a', 'A', { copiedTo: ['b'] })).toBe(true)
})

test('where an agent works, if not here, is said', async ($, on) => {
  const { got } = world(on, { w: 'completed', b: 'running' })
  await start($)
  await report($, 'w', 'W')
  await say($, 'hello')
  expect(got[0]).toContain('Agent "w job" (w), finished, works in /tree:\nW')
})

test('Esc before Claude has read them brings them back; after, not', async ($, on) => {
  const { clock, got } = world(on, { a: 'completed', b: 'running' })
  await report($, 'a', 'report A')
  await say($, 'one')
  await ($ as any).turn.complete({ turnId: 't', answer: '', reason: 'aborted', isAborted: true, durationMs: 1 })
  await say($, 'two')
  expect(got[1]).toContain('report A')
  await ($ as any).turn.complete({ turnId: 'u', answer: '', reason: 'aborted', isAborted: true, durationMs: 1, usage: { input_tokens: 1 } })
  await say($, 'three')
  expect(got[2]?.includes('report A')).toBe(false)
  await clock.advance(60 * 60_000)
  expect(got.length).toBe(3)
})

test('a prompt typed during a turn, which Up takes back, takes none along', async ($, on) => {
  const { clock, got } = world(on, { a: 'completed', b: 'running' })
  await report($, 'a', 'report A')
  await ($ as any).prompt.submit({ text: 'typed', wait: false, turnId: 't', origin: { kind: 'composer' } })
  expect(got).toEqual(['typed'])
  await clock.advance(5 * 60_000)
  expect(got[1]).toContain('report A')
})

test('a prompt or a batch that is refused loses none', async ($, on) => {
  const fails = { drop: true }
  const { clock, got } = world(on, { a: 'completed', b: 'running' }, {}, fails)
  await report($, 'a', 'report A')
  await say($, 'blocked')
  await clock.advance(5 * 60_000)
  expect(got).toEqual([])
  fails.drop = false
  await clock.advance(5 * 60_000)
  expect(got.length).toBe(1)
  expect(got[0]).toContain('report A')
})

test('a list or a disk that fails loses none', async ($, on) => {
  const fails = { list: true, store: true }
  const at: Record<string, string> = { a: 'completed', b: 'running' }
  const { clock, got } = world(on, at, {}, fails)
  expect(await report($, 'a', 'A')).toBe(true)
  await report($, 'a', 'A')
  await clock.advance(1000)
  expect(got.length).toBe(1)
  fails.list = false
  expect(await report($, 'a', 'more')).toBe(false)
  await clock.advance(5 * 60_000)
  expect(got[1]).toContain('more')
})
