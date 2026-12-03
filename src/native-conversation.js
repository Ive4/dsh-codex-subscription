import { addAbortListener } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { codexProxyEnvironment, normalizeExecutionMode } from './network-settings.js'
import { NATIVE_CODEX_EFFORTS } from './ultra-effort.js'

const MODE_CLI = 'codex-cli'
const BACKEND = 'https://chatgpt.com/backend-api/codex'
const TOKEN_ENV = 'DSH_SUBSCRIPTION_CODEX_TOKEN'
const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access']
const featuresOff = ['apps', 'plugins', 'browser_use', 'computer_use', 'hooks', 'multi_agent_v2']
const delegationInstructions = 'Ultra proactive delegation is active. The user enabled Ultra to request proactive delegation when useful. Use native subagents for bounded independent tasks and continue useful work in parallel. Collect their results before answering. Give each subagent a distinct scope, avoid overlapping edits, and follow the user’s limits. Handle simple tasks directly.'
const imageExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
const serverEvents = new Set(['item/agentMessage/delta', 'item/completed', 'thread/tokenUsage/updated', 'turn/completed'])
const configArgs = config => Object.entries(config).flatMap(([key, value]) => [
  '-c', key + '=' + JSON.stringify(value),
])

export function nativeConversationMode(value, session) {
  return session?.header?.origin === 'subagent' ? 'dsh' : normalizeExecutionMode(value)
}

function conversationInput(messages, instructions) {
  const images = new Map()
  const transcript = []
  for (const { role, content, toolName } of messages) {
    if (role === 'system') continue
    const parts = []
    for (const block of content) {
      if (block.type === 'text') parts.push(block.text)
      if (block.type === 'tool-call') parts.push(`Tool call: ${block.name} ${block.arguments}`)
      if (block.type === 'image' && !block.offloaded) {
        const ref = block.attachment
        if (!images.has(ref.attachmentId)) images.set(ref.attachmentId, { ref, number: images.size + 1 })
        parts.push(`[Attached image ${images.get(ref.attachmentId).number}]`)
      }
    }
    if (parts.length) transcript.push({ role, ...(toolName ? { tool: toolName } : {}), text: parts.join('\n') })
  }
  return {
    prompt: [
      instructions && 'User response preferences:\n' + instructions,
      'Continue the DSH conversation in the transcript below. Respond to the latest user message.',
      JSON.stringify(transcript),
    ].filter(Boolean).join('\n\n'),
    images: [...images.values()],
  }
}

async function prepareImages(images, home, readImage, signal) {
  if (images.length > 20 || (images.length && !readImage)) throw new Error('Switch to DSH mode to use these conversation images.')
  const paths = []
  for (const { ref, number } of images) {
    const image = await readImage(ref, signal)
    const ext = imageExtensions[image.mediaType]
    if (!ext) throw new Error('Switch to DSH mode to use this image format.')
    const path = join(home, `image-${number}.${ext}`)
    await writeFile(path, image.data, { mode: 0o600, signal })
    paths.push(path)
  }
  return paths
}

function emitUsage(value) {
  if (!value) return
  const input = value.inputTokens ?? value.input_tokens
  const cached = value.cachedInputTokens ?? value.cached_input_tokens ?? 0
  const output = value.outputTokens ?? value.output_tokens
  if (![input, cached, output].every(count => Number.isSafeInteger(count) && count >= 0) || cached > input) return
  return { type: 'usage', usage: { inputTokens: input - cached, cacheReadTokens: cached, outputTokens: output, totalTokens: input + output } }
}

async function* cliEvents(child, prompt, signal) {
  let complete, last
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  child.stdin.end(prompt, 'utf8')
  try {
    for await (const line of lines) {
      signal.throwIfAborted()
      if (!line.trim()) continue
      const event = JSON.parse(line)
      if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text) yield { text: event.item.text }
      if (event.type === 'turn.completed') { complete = true; last = event.usage }
      if (event.type === 'turn.failed') { complete = false; break }
    }
    if (!complete || (await child.done).exitCode !== 0) throw new Error('Codex CLI did not complete the turn. Check the selected model, account and proxy.')
    yield { usage: last }
  } finally { lines.close() }
}

async function* appServerEvents(child, Transport, getTokens, prompt, imagePaths, options, signal) {
  const server = new Transport(child.stdout, child.stdin)
  const events = new PassThrough({ objectMode: true })
  events.on('error', () => {})
  const close = () => { events.end(); server.close() }
  child.done.then(close, close)
  const abort = () => events.destroy(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    server.onNotification((method, params) => {
      if (serverEvents.has(method) && !events.destroyed) events.write({ method, params })
    })
    server.onRequest((method, params) => {
      if (method === 'account/chatgptAuthTokens/refresh') return getTokens(params?.previousAccountId ?? undefined, true)
      if (method.endsWith('/requestApproval')) return { decision: 'decline' }
      throw new Error('Unsupported Codex request')
    })
    server.start()
    const startup = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    await server.request('initialize', {
      clientInfo: { name: 'dsh-codex-subscription', title: 'DSH Codex Subscription', version: '1' },
      capabilities: { experimentalApi: true },
    }, startup)
    server.notify('initialized')
    await server.request('account/login/start', { type: 'chatgptAuthTokens', ...await getTokens() }, startup)
    const { thread, model } = await server.request('thread/start', {
      ...options, ephemeral: true, modelProvider: 'openai', approvalPolicy: 'never',
    }, startup)
    if (model !== options.model) throw new Error('Codex App Server did not apply the selected model.')
    const input = [{ type: 'text', text: prompt, text_elements: [] }, ...imagePaths.map(path => ({ type: 'localImage', path }))]
    const { turn } = await server.request('turn/start', { threadId: thread.id, input }, startup)
    let usage
    const deltas = new Set()
    for await (const { method, params } of events) {
      if (params?.threadId !== thread.id || (params.turnId && params.turnId !== turn.id)) continue
      if (method === 'item/agentMessage/delta' && params.delta) {
        const start = !deltas.has(params.itemId)
        deltas.add(params.itemId)
        yield { text: params.delta, start }
      }
      if (method === 'item/completed' && params.item?.type === 'agentMessage' && !deltas.has(params.item.id) && params.item.text) yield { text: params.item.text }
      if (method === 'thread/tokenUsage/updated') usage = params.tokenUsage?.total
      if (method === 'turn/completed' && params.turn?.id === turn.id) {
        if (params.turn.status !== 'completed') break
        yield { usage }
        return
      }
    }
    throw new Error('Codex App Server did not complete the turn. Check the selected model, account and proxy.')
  } finally {
    signal.removeEventListener('abort', abort)
    server.close()
    events.destroy()
  }
}

async function untilAborted(promise, signal) {
  let listener
  const cancelled = new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    else listener = addAbortListener(signal, () => reject(signal.reason))
  })
  try { return await Promise.race([promise, cancelled]) }
  finally { listener?.[Symbol.dispose]() }
}

export function createNativeConversation({ mode, agent, policy, loadRuntime, tokens, spawn, transportProxy, explicitProxy, instructions, readImage,
  ultraPreset, defaultEffort, homeRoot = tmpdir() }) {
  const lifetime = new AbortController()
  let active = 0
  async function probe(selected, requestSignal) {
    selected = normalizeExecutionMode(selected)
    if (selected === 'dsh') return null
    const caller = requestSignal ? AbortSignal.any([lifetime.signal, requestSignal]) : lifetime.signal
    const signal = AbortSignal.any([caller, AbortSignal.timeout(25_000)])
    let home, runtime, child, stopping, available = false
    const models = new Map()
    active++
    const cleanup = async () => {
      if (home) await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
      active--
    }
    // 'done' reports only the wrapper result; the managed range may still have descendants.
    const stop = () => stopping ??= (async () => {
      try { child.terminate() } catch {}
      try { if (!await child.waitForExit(AbortSignal.timeout(5000))) return false }
      catch { return false }
      child = undefined
      return true
    })()
    try {
      signal.throwIfAborted()
      await mkdir(homeRoot, { recursive: true })
      home = await mkdtemp(join(homeRoot, 'dsh-codex-probe-'))
      // All probe subprocesses use the same empty home and never receive subscription credentials.
      const env = { CODEX_HOME: home, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined, CODEX_ACCESS_TOKEN: undefined, [TOKEN_ENV]: undefined }
      const launch = (argv, stdio, commandSignal = signal) => {
        commandSignal.throwIfAborted()
        stopping = undefined
        return child = spawn({ argv, cwd: home, env, signal: commandSignal, graceMs: 1000, stdio })
      }
      const runPreflight = async (command, args, { timeout, maxBuffer } = {}) => {
        const deadline = timeout ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal
        const process = launch([command, ...args], { stdin: 'ignore', stdout: { maxBytes: maxBuffer ?? 1 }, stderr: { maxBytes: 4096 } }, deadline)
        const result = await untilAborted(process.done, deadline)
        if (!await stop() || result.exitCode !== 0) throw new Error('Codex preflight failed')
        deadline.throwIfAborted()
        if (!maxBuffer) return
        const { text: stdout, lossy } = process.collected.stdout.readFrom(0)
        if (lossy) throw new Error('Codex preflight output exceeded its limit')
        return { stdout }
      }
      signal.throwIfAborted()
      runtime = await untilAborted(loadRuntime(runPreflight), signal)
      if (selected === MODE_CLI) {
        const [command, wrapper] = runtime.argv
        await runPreflight(command, [wrapper, 'exec', '--help'])
        available = true
      }
      // The same executable exposes its local model list over stdio in both modes.
      const process = launch(runtime.argv, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
      let server
      try {
        void process.done.then(() => server?.close(), () => server?.close()).catch(() => {})
        for (const stream of [process.stdin, process.stdout, process.stderr]) stream.on('error', () => {})
        process.stderr.resume()
        server = new runtime.Transport(process.stdout, process.stdin)
        server.start()
        await untilAborted(server.request('initialize', {
          clientInfo: { name: 'dsh-codex-subscription', title: 'DSH Codex Subscription', version: '1' },
        }, signal), signal)
        server.notify('initialized')
        available = true
        const deadline = performance.now() + 5000
        const modelsSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)])
        const seen = new Set()
        let cursor
        do {
          const params = { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) }
          const page = await untilAborted(server.request('model/list', params, modelsSignal), modelsSignal)
          if (!Array.isArray(page?.data)) break
          for (const value of page.data) {
            const id = value?.model ?? value?.id
            if (typeof id === 'string' && id && !models.has(id)) models.set(id, { id, name: value.displayName || id })
          }
          seen.add(cursor)
          cursor = page.nextCursor
        } while (!modelsSignal.aborted && performance.now() < deadline && typeof cursor === 'string' && cursor && !seen.has(cursor))
      } finally { server?.close() }
    } catch {
      // Discovery is optional: keep the version and any models already read.
    } finally {
      if (!child || await stop()) await cleanup()
      else {
        // The RPC can finish while teardown continues; only confirmed exit releases maintenance.
        void (async () => { if (await child.waitForExit()) await cleanup() })().catch(() => {})
      }
      caller.throwIfAborted()
    }
    return available ? { version: runtime.version, models: [...models.values()] } : null
  }
  async function* run(selected, session, options) {
    const signal = options.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal
    let child, home, output = '', started = false
    active++
    try {
      signal.throwIfAborted()
      const sandbox = policy(session)
      if (!SANDBOXES.includes(sandbox?.mode) || typeof sandbox.workspaceRoot !== 'string' || !isAbsolute(sandbox.workspaceRoot)) {
        throw new Error('The DSH workspace sandbox is unavailable for Codex mode.')
      }
      const requested = options.reasoningEffort
      const preset = requested === 'ultra' || (requested === undefined && defaultEffort?.() === 'ultra')
        ? ultraPreset?.(options.model) : undefined
      if (requested === 'ultra' && !preset) throw new Error('This account/model does not advertise Ultra.')
      const effort = preset?.effectiveEffort ?? requested
      const { prompt, images } = conversationInput(options.messages, instructions?.())
      const runtime = await loadRuntime().catch(() => { throw new Error('Prepare the Codex runtime under Web & tools → Subtasks before using this mode.') })
      const getTokens = await tokens(signal).catch(() => { throw new Error('Sign in to ChatGPT in the subscription settings before using Codex mode.') })
      const override = explicitProxy()
      const proxy = await transportProxy({ target: new URL(BACKEND), signal })
      signal.throwIfAborted()
      // Codex on Windows refuses to create its command helpers under TEMP.
      await mkdir(homeRoot, { recursive: true })
      home = await mkdtemp(join(homeRoot, 'dsh-codex-turn-'))
      const imagePaths = await prepareImages(images, home, readImage, signal)
      const env = {
        CODEX_HOME: home, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined, CODEX_ACCESS_TOKEN: undefined,
        ...codexProxyEnvironment(proxy, override),
      }
      const cli = selected === MODE_CLI
      const config = {
        ...Object.fromEntries(featuresOff.map(name => ['features.' + name, false])),
        'agents.enabled': Boolean(preset),
        'features.multi_agent': Boolean(preset),
        ...(preset ? {
          'agents.max_concurrent_threads_per_session': 2,
          'agents.max_depth': 1,
          developer_instructions: delegationInstructions,
        } : {}),
        ...(NATIVE_CODEX_EFFORTS.includes(effort) ? { model_reasoning_effort: effort } : {}),
        ...(sandbox.mode === 'workspace-write' ? { 'sandbox_workspace_write.network_access': false } : {}),
        ...(sandbox.mode === 'workspace-write' && sandbox.additionalWritableRoots?.length
          ? { 'sandbox_workspace_write.writable_roots': sandbox.additionalWritableRoots } : {}),
        service_tier: 'default',
      }
      let argv
      if (cli) {
        const auth = await getTokens()
        env[TOKEN_ENV] = auth.accessToken
        argv = [...runtime.argv.slice(0, 2), 'exec', '--json', '--ephemeral', '--skip-git-repo-check',
          '--model', options.model, '--sandbox', sandbox.mode, ...imagePaths.flatMap(path => ['--image', path]),
          ...configArgs({
            ...config,
            approval_policy: 'never', model_provider: 'dsh_subscription',
            'model_providers.dsh_subscription.name': 'DSH ChatGPT Subscription',
            'model_providers.dsh_subscription.base_url': BACKEND,
            'model_providers.dsh_subscription.env_key': TOKEN_ENV,
            'model_providers.dsh_subscription.wire_api': 'responses',
            'model_providers.dsh_subscription.supports_websockets': false,
            'model_providers.dsh_subscription.http_headers.ChatGPT-Account-Id': auth.chatgptAccountId,
            'shell_environment_policy.exclude': [TOKEN_ENV],
            ...(process.platform === 'win32' ? { 'features.prefer_mxc': true } : {}),
          }), '-']
      } else argv = [...runtime.argv, ...configArgs(config)]
      signal.throwIfAborted()
      child = spawn({ argv, cwd: sandbox.workspaceRoot, env, signal, graceMs: 1000, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } })
      child.stdin.on('error', () => {})
      child.stdout.on('error', () => {})
      child.stderr.on('error', () => {})
      child.stderr.resume()
      void child.done.catch(() => {})
      const events = cli ? cliEvents(child, prompt, signal)
        : appServerEvents(child, runtime.Transport, getTokens, prompt, imagePaths, {
          cwd: sandbox.workspaceRoot, sandbox: sandbox.mode, model: options.model, serviceTier: 'default',
        }, signal)
      let usage
      for await (const event of events) {
        if (event.usage) usage = emitUsage(event.usage)
        if (!event.text) continue
        if (!started) { started = true; yield { type: 'block-start', index: 0, blockType: 'text' } }
        const text = (output && event.start !== false ? '\n\n' : '') + event.text
        output += text
        yield { type: 'text-delta', index: 0, text }
      }
      signal.throwIfAborted()
      if (started) yield { type: 'block-end', index: 0, block: { type: 'text', text: output } }
      if (usage) yield usage
      yield { type: 'finish', reason: { kind: 'stop' } }
    } catch (error) {
      const message = signal.aborted ? 'Codex turn cancelled'
        : error?.message && /^(?:Switch to DSH|The DSH workspace|Prepare the Codex|Sign in to ChatGPT|This account\/model does not advertise Ultra|Codex (?:CLI|App Server))/u.test(error.message) ? error.message
          : 'Could not run the Codex turn. Check the runtime, selected model and proxy.'
      yield { type: 'finish', reason: { kind: signal.aborted ? 'aborted' : 'error', failure: { code: signal.aborted ? 'ABORTED' : 'CODEX_NATIVE_TURN_FAILED', message } } }
    } finally {
      try {
        if (child) {
          child.terminate()
          await child.waitForExit(AbortSignal.timeout(5000)).catch(() => {})
        }
        if (home) await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
      } finally { active-- }
    }
  }
  return {
    probe,
    stream(options, next) {
      if (options.provider !== 'openai-codex' || options.purpose !== undefined || !options.sessionId) return next()
      const session = agent()?.session
      const selected = nativeConversationMode(mode(), session)
      if (selected === 'dsh' || session?.id !== options.sessionId) return next()
      return run(selected, session, options)
    },
    activeCount: () => active,
    dispose: () => lifetime.abort(),
  }
}
