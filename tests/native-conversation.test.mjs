import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createNativeConversation } from '../src/native-conversation.js'

const workspace = process.cwd()
const request = { provider: 'openai-codex', model: 'fixture-model', sessionId: 'root', messages: [
  { role: 'user', content: [{ type: 'text', text: 'Earlier question' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'Earlier answer' }] },
  { role: 'user', content: [{ type: 'text', text: 'Latest question' }] },
] }
const agent = { session: { id: 'root', header: {} } }
const drain = async iterable => { const output = []; for await (const chunk of iterable) output.push(chunk); return output }

function fixture(mode, events, overrides = {}) {
  const children = []
  const runner = createNativeConversation({
    mode: () => mode, agent: () => agent, policy: () => ({ mode: 'workspace-write', workspaceRoot: workspace }),
    transportProxy: async () => 'http://127.0.0.1:9999/', explicitProxy: () => true,
    loadRuntime: async () => ({ argv: ['node', 'codex.js', 'app-server', '--listen', 'stdio://'] }),
    tokens: async () => async () => ({ accessToken: 'fixture-token', chatgptAccountId: 'fixture-account' }),
    spawn(spec) {
      const child = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        terminate() { child.terminated = true }, async waitForExit() { return true },
        done: Promise.resolve({ exitCode: 0 }), spec, prompt: '' }
      child.stdin.on('data', data => { child.prompt += data })
      child.stdin.on('finish', () => child.stdout.end(events.map(value => JSON.stringify(value)).join('\n') + '\n'))
      children.push(child)
      return child
    },
    ...overrides,
  })
  return { runner, children }
}

test('Codex CLI runs the main conversation with history and the configured proxy', async () => {
  const { runner, children } = fixture('codex-cli', [
    { type: 'item.completed', item: { type: 'agent_message', text: 'Native reply' } },
    { type: 'turn.completed', usage: { input_tokens: 8, cached_input_tokens: 2, output_tokens: 3 } },
  ])
  const output = await drain(runner.stream(request, () => assert.fail('unexpected DSH fallback')))
  assert.equal(children.length, 1)
  const [child] = children
  assert.equal(child.spec.argv[2], 'exec')
  assert.equal(child.spec.env.HTTPS_PROXY, 'http://127.0.0.1:9999/')
  assert.equal(child.spec.env.NO_PROXY, '')
  assert.ok(child.spec.argv.includes('agents.enabled=false'))
  assert.match(child.prompt, /Earlier question[\s\S]*Earlier answer[\s\S]*Latest question/u)
  assert.ok(child.terminated)
  assert.equal(output.find(chunk => chunk.type === 'text-delta').text, 'Native reply')
  assert.deepEqual(output.at(-1).reason, { kind: 'stop' })
})

test('Codex CLI applies catalog-backed Ultra to one turn and disables delegation on the next', async () => {
  const { runner, children } = fixture('codex-cli', [{ type: 'turn.completed' }], {
    ultraPreset: model => model === request.model ? { effectiveEffort: 'xhigh' } : undefined,
    defaultEffort: () => 'ultra',
  })
  const next = () => assert.fail('unexpected DSH fallback')
  await drain(runner.stream(request, next))
  await drain(runner.stream({ ...request, reasoningEffort: 'high' }, next))
  await drain(runner.stream({ ...request, model: 'other-model' }, next))
  const output = await drain(runner.stream({ ...request, model: 'other-model', reasoningEffort: 'ultra' }, next))
  assert.equal(children.length, 3)
  const [ultra, high, fallback] = children.map(child => child.spec.argv)
  assert.ok(ultra.includes('model_reasoning_effort="xhigh"'))
  assert.ok(ultra.includes('agents.enabled=true'))
  assert.ok(ultra.includes('features.multi_agent=true'))
  assert.ok(ultra.includes('agents.max_concurrent_threads_per_session=2'))
  assert.ok(ultra.includes('agents.max_depth=1'))
  assert.ok(ultra.includes('approval_policy="never"'))
  assert.ok(ultra.includes('sandbox_workspace_write.network_access=false'))
  assert.ok(ultra.some(arg => arg.startsWith('developer_instructions=') && arg.includes('proactive delegation')))
  assert.ok(high.includes('model_reasoning_effort="high"'))
  for (const argv of [high, fallback]) {
    assert.ok(argv.includes('agents.enabled=false'))
    assert.ok(argv.includes('features.multi_agent=false'))
    assert.ok(!argv.some(arg => arg.startsWith('developer_instructions=')))
  }
  assert.equal(output.at(-1).reason.failure.code, 'CODEX_NATIVE_TURN_FAILED')
  assert.match(output.at(-1).reason.failure.message, /does not advertise Ultra/)
})

test('native probes isolate every executable check and only request model metadata', async () => {
  const commands = [], calls = [], closed = [], homes = []
  class Transport {
    start() {}
    close() {}
    notify(method) { calls.push(method) }
    async request(method) {
      calls.push(method)
      if (method === 'initialize') return {}
      if (method === 'model/list') return { data: [{ model: 'fixture-model', displayName: 'Fixture model' }] }
      assert.fail('unexpected request: ' + method)
    }
  }
  const runner = createNativeConversation({
    loadRuntime: async run => {
      assert.deepEqual(await run('node', ['codex.js', '--version'], { timeout: 10000, maxBuffer: 4096 }), { stdout: 'codex-cli 1.2.3' })
      assert.deepEqual(await run('node', ['codex.js', 'app-server', '--help'], { timeout: 10000, maxBuffer: 16384 }), { stdout: '--listen' })
      return { Transport, version: '1.2.3', argv: ['node', 'codex.js', 'app-server', '--listen', 'stdio://'] }
    },
    tokens: () => assert.fail('the probe must not use ChatGPT credentials'),
    spawn(spec) {
      assert.equal(closed.length, commands.length, 'the previous managed range must exit before another launch')
      commands.push(spec.argv.slice(2))
      homes.push(spec.cwd)
      assert.deepEqual(readdirSync(spec.cwd), [])
      assert.deepEqual(spec.env, { CODEX_HOME: spec.cwd, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined,
        CODEX_ACCESS_TOKEN: undefined, DSH_SUBSCRIPTION_CODEX_TOKEN: undefined })
      const batch = spec.stdio.stdin === 'ignore'
      const text = spec.argv[2] === '--version' ? 'codex-cli 1.2.3' : '--listen'
      return { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        done: batch ? Promise.resolve({ exitCode: 0 }) : new Promise(() => {}),
        collected: { stdout: { readFrom: () => ({ text, lossy: false }) } },
        terminate() {}, async waitForExit() { closed.push(spec.argv[2]); return true } }
    },
  })
  try {
    const signal = new AbortController().signal
    const expected = { version: '1.2.3', models: [{ id: 'fixture-model', name: 'Fixture model' }] }
    assert.deepEqual(await runner.probe('codex-cli', signal), expected)
    assert.deepEqual(await runner.probe('codex-app-server', signal), expected)
    const preflights = [['--version'], ['app-server', '--help']]
    const server = ['app-server', '--listen', 'stdio://']
    assert.deepEqual(commands, [...preflights, ['exec', '--help'], server, ...preflights, server])
    assert.deepEqual(calls, ['initialize', 'initialized', 'model/list', 'initialize', 'initialized', 'model/list'])
    assert.deepEqual(closed, commands.map(([command]) => command))
    assert.equal(new Set(homes.slice(0, 4)).size, 1)
    assert.equal(new Set(homes.slice(4)).size, 1)
    assert.notEqual(homes[0], homes[4])
    for (const home of new Set(homes)) await assert.rejects(access(home), { code: 'ENOENT' })
  } finally { runner.dispose() }
})



test('model discovery shares a deadline, retains partial results, and stops on repeated cursors', async () => {
  const cursors = [], signals = []
  let failLast = true
  class Transport {
    start() {}
    close() {}
    notify() {}
    async request(method, params, signal) {
      if (method === 'initialize') return {}
      assert.equal(method, 'model/list')
      assert.equal(params.limit, 100)
      assert.equal(params.includeHidden, false)
      cursors.push(params.cursor)
      signals.push(signal)
      if (!params.cursor) return { data: [{ model: 'a', displayName: 'A' }], nextCursor: 'page-2' }
      if (params.cursor === 'page-2') return { data: [{ model: 'a' }, { id: 'b' }], nextCursor: 'page-3' }
      if (failLast) throw new Error('unavailable')
      return { data: [{ model: 'c' }], nextCursor: 'page-2' }
    }
  }
  const { runner } = fixture('codex-app-server', [], {
    loadRuntime: async () => ({ Transport, version: '1.2.3', argv: ['node', 'codex.js', 'app-server'] }),
  })
  try {
    const models = [{ id: 'a', name: 'A' }, { id: 'b', name: 'b' }]
    assert.deepEqual(await runner.probe('codex-app-server'), { version: '1.2.3', models })
    failLast = false
    assert.deepEqual(await runner.probe('codex-app-server'), { version: '1.2.3', models: [...models, { id: 'c', name: 'c' }] })
    assert.deepEqual(cursors, [undefined, 'page-2', 'page-3', undefined, 'page-2', 'page-3'])
    assert.ok(signals.slice(0, 3).every(signal => signal === signals[0]))
    assert.ok(signals.slice(3).every(signal => signal === signals[3]))
    assert.notEqual(signals[0], signals[3])
  } finally { runner.dispose() }
})

test('cancelled probe retains its home and maintenance guard until the managed range exits', { timeout: 3000 }, async t => {
  const controller = new AbortController()
  const spawned = Promise.withResolvers(), exited = Promise.withResolvers()
  let terminations = 0, deferred = false
  const { runner } = fixture('codex-app-server', [], {
    loadRuntime: run => run('node', ['codex.js', '--version'], { timeout: 10000, maxBuffer: 4096 }),
    spawn(spec) {
      assert.deepEqual(spec.argv.slice(2), ['--version'])
      spawned.resolve(spec.cwd)
      return {
        done: new Promise(() => {}),
        terminate() { terminations++ },
        async waitForExit(signal) {
          if (signal) return false
          deferred = true
          return exited.promise
        },
      }
    },
  })
  try {
    const probe = runner.probe('codex-app-server', controller.signal)
    const home = await spawned.promise
    controller.abort(new Error('cancel probe'))
    await assert.rejects(probe, /cancel probe/)
    assert.equal(terminations, 1)
    assert.ok(deferred)
    assert.equal(runner.activeCount(), 1)
    await access(home)
    exited.resolve(true)
    while (runner.activeCount()) await delay(10, undefined, { signal: t.signal })
    await assert.rejects(access(home), { code: 'ENOENT' })
  } finally { exited.resolve(true); runner.dispose() }
})

test('model discovery failures keep the available mode version; failed startup remains unavailable', async () => {
  let failStartup = false, failLaunch = false
  class Transport {
    start() {}
    close() {}
    notify() {}
    async request(method) {
      if (method === 'model/list' || failStartup) throw new Error('unavailable')
      return {}
    }
  }
  const { runner } = fixture('codex-app-server', [], {
    loadRuntime: async () => ({ Transport, version: '1.2.3', argv: ['node', 'codex.js', 'app-server'] }),
    spawn(spec) {
      if (failLaunch && spec.argv[2] === 'app-server') throw new Error('spawn failed')
      return { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        done: spec.argv[2] === 'exec' ? Promise.resolve({ exitCode: 0 }) : new Promise(() => {}), terminate() {}, async waitForExit() { return true } }
    },
  })
  try {
    const signal = new AbortController().signal
    assert.deepEqual(await runner.probe('codex-app-server', signal), { version: '1.2.3', models: [] })
    failStartup = true
    assert.equal(await runner.probe('codex-app-server', signal), null)
    assert.deepEqual(await runner.probe('codex-cli', signal), { version: '1.2.3', models: [] })
    failLaunch = true
    assert.equal(await runner.probe('codex-app-server', signal), null)
    assert.deepEqual(await runner.probe('codex-cli', signal), { version: '1.2.3', models: [] })
  } finally { runner.dispose() }
})

test('DSH mode, other providers and auxiliary requests keep the original adapter', () => {
  const next = () => 'original'
  assert.equal(fixture('dsh').runner.stream(request, next), 'original')
  const { runner, children } = fixture('codex-cli')
  assert.equal(runner.stream({ ...request, provider: 'deepseek' }, next), 'original')
  assert.equal(runner.stream({ ...request, purpose: 'review' }, next), 'original')
  assert.equal(runner.stream({ ...request, sessionId: 'other' }, next), 'original')
  const subagent = fixture('codex-cli', [], { agent: () => ({ session: { ...agent.session, header: { origin: 'subagent' } } }) })
  assert.equal(subagent.runner.stream({ ...request, reasoningEffort: 'ultra' }, next), 'original')
  assert.equal(children.length, 0)
})

test('a failed native turn is reported without resending the prompt through DSH', async () => {
  const { runner, children } = fixture('codex-cli', [{ type: 'turn.failed', error: { message: 'fixture error' } }])
  const output = await drain(runner.stream(request, () => assert.fail('unexpected DSH fallback')))
  assert.equal(output.at(-1).reason.failure.code, 'CODEX_NATIVE_TURN_FAILED')
  assert.ok(children[0].terminated)
  assert.equal(runner.activeCount(), 0)
})

test('App Server runs Ultra with native delegation and streams only the selected turn', async () => {
  const calls = []
  let stopped = false
  class Transport {
    start() {}
    close() {}
    onNotification(listener) { this.receive = listener }
    onRequest() {}
    notify(method) { calls.push([method]) }
    async request(method, parameters) {
      calls.push([method, parameters])
      if (method === 'thread/start') return { thread: { id: 'thread' }, model: request.model }
      if (method === 'turn/start') {
        this.receive('item/agentMessage/delta', { threadId: 'other', turnId: 'turn', delta: 'ignore' })
        this.receive('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'a', delta: 'Native ' })
        this.receive('item/agentMessage/delta', { threadId: 'thread', turnId: 'turn', itemId: 'a', delta: 'reply' })
        this.receive('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } })
        return { turn: { id: 'turn' } }
      }
    }
  }
  const runner = createNativeConversation({
    mode: () => 'codex-app-server', agent: () => agent, policy: () => ({ mode: 'read-only', workspaceRoot: workspace }),
    transportProxy: async () => undefined, explicitProxy: () => false,
    loadRuntime: async () => ({ Transport, argv: ['node', 'codex.js', 'app-server', '--listen', 'stdio://'] }),
    tokens: async () => async () => ({ accessToken: 'fixture-token', chatgptAccountId: 'fixture-account' }),
    ultraPreset: () => ({ effectiveEffort: 'max' }),
    spawn(spec) {
      assert.equal(spec.argv[2], 'app-server')
      assert.ok(!JSON.stringify(spec).includes('fixture-token'))
      assert.ok(spec.argv.includes('model_reasoning_effort="max"'))
      assert.ok(spec.argv.includes('features.multi_agent=true'))
      assert.ok(spec.argv.includes('agents.enabled=true'))
      return { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        done: new Promise(() => {}), terminate() { stopped = true }, async waitForExit() { return true } }
    },
  })
  const output = await drain(runner.stream({ ...request, reasoningEffort: 'ultra' }, () => assert.fail('unexpected DSH fallback')))
  assert.deepEqual(calls.map(([method]) => method), ['initialize', 'initialized', 'account/login/start', 'thread/start', 'turn/start'])
  assert.equal(calls[2][1].type, 'chatgptAuthTokens')
  assert.equal(calls[3][1].sandbox, 'read-only')
  assert.equal(calls[3][1].approvalPolicy, 'never')
  assert.equal(calls[3][1].ephemeral, true)
  assert.equal(output.find(chunk => chunk.type === 'block-end').block.text, 'Native reply')
  assert.deepEqual(output.at(-1).reason, { kind: 'stop' })
  assert.ok(stopped)
})
