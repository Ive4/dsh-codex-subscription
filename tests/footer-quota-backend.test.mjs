import assert from 'node:assert/strict'
import test from 'node:test'
import { DshOAuthAccountVault } from '../src/account-vault.js'
import { createAccountUsageReader } from '../src/account-usage.js'
import { Config } from '../src/index.js'
import { RPC_ENDPOINTS } from '../src/rpc-contract.js'
import { createSubscriptionRpcHandler } from '../src/subscription-rpc.js'

const provider = 'openai-codex'
const oauth = key => ({
  type: 'oauth', access: `access-${key}`, refresh: `refresh-${key}`,
  expires: Date.now() + 3_600_000, accountId: `upstream-${key}`,
})
const usage = () => new Response(JSON.stringify({ plan_type: 'pro', rate_limit: {
  primary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_at: 1_900_000_000 },
} }))

async function fixture({ fetchUsage = usage, empty = false } = {}) {
  const records = new Map()
  const refs = new Map(empty ? [] : [['CODEX_OAUTH', JSON.stringify(oauth('one'))]])
  const vault = new DshOAuthAccountVault({
    async resolve(ref) { return refs.has(ref) ? { value: refs.get(ref), source: 'file' } : undefined },
    async set(ref, value) { refs.set(ref, value) },
    async readRecord(key) { return structuredClone(records.get(key)) },
    async modifyRecord(key, update) {
      const next = await update(structuredClone(records.get(key)))
      if (next !== undefined) records.set(key, structuredClone(next))
      return structuredClone(records.get(key))
    },
  }, { key: 'vault', legacyRef: 'CODEX_OAUTH' })
  const ids = {}
  if (!empty) {
    await vault.add('Two', oauth('two'))
    await vault.add('Three', oauth('three'))
    const accounts = await vault.list()
    for (const [index, key] of ['one', 'two', 'three'].entries()) ids[key] = accounts[index].id
    await vault.select(ids.two)
  }
  const calls = []
  const authReads = []
  let saved = {}
  const settings = () => Object.fromEntries(Object.entries(Config({ ...saved }))
    .map(([key, value]) => [key, value?.get?.() ?? value]))
  const reader = createAccountUsageReader({
    vault,
    createModels: credentials => ({
      async getAuth() {
        const credential = await credentials.read(provider)
        authReads.push(credential?.accountId)
        return credential && { auth: { apiKey: credential.access } }
      },
    }),
    fetch: (_url, { headers, signal }) => {
      const upstream = headers['chatgpt-account-id']
      calls.push(upstream)
      return fetchUsage(upstream, signal)
    },
    getFooterQuotaAccount: () => settings().footerQuotaAccount,
    activeReader: { read: async () => ({ rateLimits: [], fetchedAt: 1 }) },
  })
  const handler = createSubscriptionRpcHandler({
    accountUsageReader: reader,
    preferences: {
      status: settings,
      async update(patch) { saved = { ...saved, ...patch } },
    },
    authHandler() { assert.fail('Footer reads must not run active sign-in or account selection') },
  })
  const signal = new AbortController().signal
  return { calls, authReads, ids, vault, reader, saved: () => saved, rpc: (endpoint, payload, abortSignal = signal) => handler(endpoint, payload, abortSignal) }
}

test('footer preferences default and persist through the preferences RPC', async () => {
  const { rpc, ids, saved } = await fixture()
  assert.ok(RPC_ENDPOINTS.includes('usage/footer'))
  const initial = (await rpc('preferences/status')).value
  assert.equal(initial.footerQuotaVisible, true)
  assert.equal(initial.footerQuotaAccount, 'current')
  assert.equal(Config.dict.footerQuotaVisible.meta.volatile, true)
  assert.equal(Config.dict.footerQuotaAccount.meta.volatile, true)
  assert.equal((await rpc('preferences/update', { footerQuotaVisible: false, footerQuotaAccount: ids.three })).ok, true)
  assert.deepEqual(saved(), { footerQuotaVisible: false, footerQuotaAccount: ids.three })
  const later = (await rpc('preferences/status')).value
  assert.equal(later.footerQuotaVisible, false)
  assert.equal(later.footerQuotaAccount, ids.three)
  assert.equal((await rpc('usage/footer')).value.accountId, ids.three)
  assert.equal((await rpc('usage/footer', { account: 'first' })).value.accountId, ids.one)
  assert.equal(saved().footerQuotaAccount, ids.three, 'the request-only override does not write preferences')
  for (const payload of [{ footerQuotaVisible: 'false' }, { footerQuotaAccount: 'mail@example.test' }, { footerQuotaAccount: ` ${ids.three}` }]) {
    const bad = await rpc('preferences/update', payload)
    assert.equal(bad.error.code, 'invalid-input')
    assert.ok(!bad.error.message.includes(payload.footerQuotaAccount ?? 'false'))
  }
  for (const payload of [{ force: 1 }, { account: null }, { account: 'upstream-one' }]) {
    assert.equal((await rpc('usage/footer', payload)).error.code, 'invalid-input')
  }
})

test('footer reads active, first, or exact IDs, shares account cache, and falls back after removal', async () => {
  const { rpc, calls, authReads, ids, vault, reader } = await fixture()
  assert.equal((await rpc('usage/footer')).value.accountId, ids.two)
  assert.deepEqual(calls, ['upstream-two'])
  const [first, joined] = await Promise.all([
    rpc('usage/footer', { account: ids.one }),
    rpc('usage/footer', { account: 'first' }),
  ])
  assert.deepEqual(first, joined)
  assert.equal(first.value.accountId, ids.one)
  assert.equal(first.value.usage.rateLimits[0].windows[0].remainingPercent, 60)
  assert.deepEqual(Object.keys(first.value).sort(), ['accountId', 'usage'])
  assert.doesNotMatch(JSON.stringify(first), /access-one|upstream-one|refresh-one/)
  assert.deepEqual(calls, ['upstream-two', 'upstream-one'])
  await reader.readAll()
  assert.deepEqual(calls, ['upstream-two', 'upstream-one', 'upstream-three'])
  await rpc('usage/footer', { account: ids.one, force: true })
  assert.equal(calls.at(-1), 'upstream-one')
  assert.equal(calls.length, 4)
  assert.equal(await vault.activeId(), ids.two)
  assert.deepEqual(authReads, calls)
  await vault.remove(ids.one)
  assert.equal((await rpc('usage/footer', { account: ids.one })).value.accountId, ids.two)
  assert.equal(calls.length, 4, 'removed target resolves to the first account, using its cached data')
})

test('footer skips only explicit reauthentication failures in vault order', async () => {
  const { rpc, calls, ids, vault } = await fixture({
    fetchUsage: id => id === 'upstream-two' ? usage() : new Response('reauth details', { status: 401 }),
  })
  assert.equal((await rpc('usage/footer', { account: ids.three })).value.accountId, ids.two)
  assert.deepEqual(calls, ['upstream-three', 'upstream-one', 'upstream-two'])
  assert.equal(await vault.activeId(), ids.two)
  for (const fetchUsage of [() => { throw new Error('network failure') }, () => new Response('', { status: 403 })]) {
    const offline = await fixture({ fetchUsage })
    assert.deepEqual(await offline.rpc('usage/footer'), { ok: true, value: { accountId: offline.ids.two } })
    assert.deepEqual(offline.calls, ['upstream-two'])
  }
  const empty = await fixture({ empty: true })
  assert.deepEqual(await empty.rpc('usage/footer'), { ok: true, value: {} })
  assert.deepEqual(empty.calls, [])
})

test('cancelling a footer quota lookup prevents fallback and preserves the abort reason', async () => {
  const started = Promise.withResolvers()
  const { rpc, calls } = await fixture({ fetchUsage(_id, signal) {
    started.resolve()
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  } })
  const controller = new AbortController()
  const pending = rpc('usage/footer', {}, controller.signal)
  await started.promise
  const reason = new Error('Footer is no longer visible')
  controller.abort(reason)
  await assert.rejects(pending, error => error === reason)
  await assert.rejects(rpc('usage/footer', {}, controller.signal), error => error === reason)
  assert.deepEqual(calls, ['upstream-two'])
})
