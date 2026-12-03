import assert from 'node:assert/strict'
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

function fixture(mode, events) {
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
  assert.match(child.prompt, /Earlier question[\s\S]*Earlier answer[\s\S]*Latest question/u)
  assert.ok(child.terminated)
  assert.equal(output.find(chunk => chunk.type === 'text-delta').text, 'Native reply')
  assert.deepEqual(output.at(-1).reason, { kind: 'stop' })
})

test('DSH mode, other providers and auxiliary requests keep the original adapter', () => {
  const next = () => 'original'
  assert.equal(fixture('dsh').runner.stream(request, next), 'original')
  const { runner, children } = fixture('codex-cli')
  assert.equal(runner.stream({ ...request, provider: 'deepseek' }, next), 'original')
  assert.equal(runner.stream({ ...request, purpose: 'review' }, next), 'original')
  assert.equal(runner.stream({ ...request, sessionId: 'other' }, next), 'original')
  assert.equal(children.length, 0)
})

test('a failed native turn is reported without resending the prompt through DSH', async () => {
  const { runner, children } = fixture('codex-cli', [{ type: 'turn.failed', error: { message: 'fixture error' } }])
  const output = await drain(runner.stream(request, () => assert.fail('unexpected DSH fallback')))
  assert.equal(output.at(-1).reason.failure.code, 'CODEX_NATIVE_TURN_FAILED')
  assert.ok(children[0].terminated)
  assert.equal(runner.activeCount(), 0)
})

test('App Server authorizes over JSON-RPC and streams only the selected turn', async () => {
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
    spawn(spec) {
      assert.equal(spec.argv[2], 'app-server')
      assert.ok(!JSON.stringify(spec).includes('fixture-token'))
      return { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        done: new Promise(() => {}), terminate() { stopped = true }, async waitForExit() { return true } }
    },
  })
  const output = await drain(runner.stream(request, () => assert.fail('unexpected DSH fallback')))
  assert.deepEqual(calls.map(([method]) => method), ['initialize', 'initialized', 'account/login/start', 'thread/start', 'turn/start'])
  assert.equal(calls[2][1].type, 'chatgptAuthTokens')
  assert.equal(calls[3][1].sandbox, 'read-only')
  assert.equal(calls[3][1].ephemeral, true)
  assert.equal(output.find(chunk => chunk.type === 'block-end').block.text, 'Native reply')
  assert.deepEqual(output.at(-1).reason, { kind: 'stop' })
  assert.ok(stopped)
})
