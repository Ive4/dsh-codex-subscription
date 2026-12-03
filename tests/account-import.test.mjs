import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseAccountImport, readLocalCodexImport } from '../src/account-import.js'
import { ACCOUNT_IMPORT_MAX_BYTES } from '../src/account-import-contract.js'
import { DshOAuthAccountVault } from '../src/account-vault.js'
import { createCodexAuthService, DshOAuthCredentialStore } from '../src/credential-store.js'
import { CodexLoginCoordinator, createCodexRpcHandler } from '../src/login-coordinator.js'
import { CHANNEL, createSubscriptionRpcClient } from '../src/rpc-contract.js'
import { createSubscriptionRpcHandler } from '../src/subscription-rpc.js'
import { registerSubscriptionTransport } from '../src/subscription-transport.js'

const AUTH = 'https://api.openai.com/auth'
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const jwt = claims => [b64({ alg: 'RS256' }), b64(claims), 'fake-signature'].join('.')
const secret = 'synthetic-refresh-token-never-return'
const row = (user = 'user-example', claims = {}) => ({
  type: 'codex', id_token: 'synthetic-id-token-never-save',
  access_token: jwt({ exp: 1_750_000_000, sub: user, [AUTH]: { chatgpt_account_id: 'workspace-example', chatgpt_user_id: user }, ...claims }),
  refresh_token: secret + '-' + user, account_id: 'workspace-example',
  last_refresh: '2026-01-01T00:00:00Z', expired: '2040-01-01T00:00:00Z',
  email: 'untrusted-export-email@example.test', group: 'synthetic-group-do-not-copy', api_base_url: 'https://invalid.example.test',
})
const codex = ({ type, ...tokens } = row()) => ({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, last_refresh: tokens.last_refresh, tokens })
const request = (source, value) => ({ source, text: JSON.stringify(value) })

function fixture({ readLocalImport } = {}) {
  const routes = new Map()
  let record, writes = 0, transitions = 0, rejectWrite = false
  const credentials = {
    async readRecord() { return record },
    async resolve() { return undefined },
    async modifyRecord(_key, mutate) {
      const next = await mutate(record)
      if (rejectWrite) throw new Error('unsupported backend failure: ' + secret)
      if (next !== record) writes++
      record = next
      return record
    },
    async set() { assert.fail('import must not write a legacy reference') },
  }
  let id = 0
  const vault = new DshOAuthAccountVault(credentials, { key: 'oauth-vault', legacyRef: 'old', createId: () => 'dsh-id-' + ++id })
  const store = new DshOAuthCredentialStore(credentials, 'old', [], { vault, expirySkewMs: 500 })
  const auth = createCodexAuthService({ async login(provider, type, interaction) {
    assert.equal(provider, 'openai-codex')
    assert.equal(type, 'oauth')
    await interaction.prompt({ type: 'manual_code', message: 'Enter callback' })
  } }, store, { accountVault: vault })
  const coordinator = new CodexLoginCoordinator(auth, { createId: () => 'login-id', readLocalImport })
  const authHandler = createCodexRpcHandler(coordinator)
  const handler = createSubscriptionRpcHandler({ authHandler, closeConnections: () => { transitions++ } })
  registerSubscriptionTransport({ fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } }, handler)
  const client = createSubscriptionRpcClient({ async call(_channel, method, payload, signal) {
    const path = '/api/' + method
    const response = await routes.get(path).fetch(new Request('http://localhost' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal,
      body: JSON.stringify({ type: 'client-request', rpcId: 'import-test', method, payload }),
    }))
    assert.equal(response.status, 200)
    return (await response.json()).result
  } })
  return {
    call: (name, payload = {}, signal) => client.call(CHANNEL, name, payload, signal),
    authHandler, records: () => record, writes: () => writes, transitions: () => transitions,
    failWrite: value => { rejectWrite = value },
  }
}

test('Codex auth.json and portable Cockpit Tools exports project only refreshable OAuth fields', () => {
  const entry = row()
  const expected = [{ credential: { type: 'oauth', access: entry.access_token, refresh: entry.refresh_token, expires: 1_750_000_000_000, accountId: 'workspace-example' } }]
  const native = codex(entry)
  delete native.auth_mode // older official Codex files omit it
  delete native.tokens.account_id // the access token claims still carry the account
  assert.deepEqual(parseAccountImport({ source: 'codex', text: String.fromCharCode(0xFEFF) + JSON.stringify(native) }), expected)
  assert.deepEqual(parseAccountImport(request('cockpit', [entry])), expected)
})

test('rejects unsupported auth modes, missing claims, account mismatches and wrong formats', () => {
  const cases = [
    [null, 'import-invalid'],
    [{ source: 'codex', text: 'broken:' + secret }, 'import-invalid'],
    [request('other', {}), 'import-invalid'],
    [request('codex', { auth_mode: 'apikey', OPENAI_API_KEY: secret }), 'import-unsupported'],
    [request('codex', { ...codex(), auth_mode: 'chatgptAuthTokens' }), 'import-unsupported'],
    [request('codex', { ...codex(), personal_access_token: secret }), 'import-unsupported'],
    [request('cockpit', [{ ...row(), auth_mode: 'agentIdentity' }]), 'import-unsupported'],
    [request('cockpit', [{ ...row(), refresh_token: '' }]), 'import-unsupported'],
    [request('cockpit', [{ ...row(), refresh_token: secret + String.fromCharCode(10) }]), 'import-invalid'],
    [request('cockpit', [{ ...row(), account_id: 'different-workspace' }]), 'import-invalid'],
    [request('cockpit', [row('user-example', { [AUTH]: null })]), 'import-invalid'],
    [request('cockpit', [row('user-example', { exp: { toString: null, valueOf: null } })]), 'import-invalid'],
    [request('cockpit', [row(' ')]), 'import-invalid'],
    [request('cockpit', [{ ...row(), type: 'other-provider' }]), 'import-invalid'],
    [request('cockpit', row()), 'import-invalid'],
    [request('cockpit', { format: 'cockpit-tools.data-transfer', accounts: [row()] }), 'import-invalid'],
    [request('codex', [row()]), 'import-invalid'],
    [request('cockpit', []), 'import-invalid'],
    [request('cockpit', Array(101).fill(row())), 'import-too-large'],
    [{ source: 'cockpit', text: String.fromCharCode(0x20AC).repeat(ACCOUNT_IMPORT_MAX_BYTES / 2) }, 'import-too-large'],
  ]
  for (const [input, code] of cases) assert.throws(() => parseAccountImport(input), { code, message: 'Codex account import rejected' })
})

test('both import sources use the exact RPC route and change the active account only on first activation', async () => {
  const host = fixture()
  const initial = await host.call('account/import', request('codex', codex()))
  assert.ok(initial.ok)
  assert.equal(initial.value.account.authenticated, true)
  assert.equal(initial.value.account.expiresAt, 1_749_999_999_500)
  assert.deepEqual(initial.value.account, (await host.call('status')).value)
  assert.equal(initial.value.imported, 1)
  assert.equal(initial.value.activated, true)
  const original = initial.value.account.accounts[0]
  const revised = { ...row(), refresh_token: 'synthetic-rotated', access_token: row('user-example', { exp: 1_960_000_000 }).access_token }
  const second = await host.call('account/import', request('cockpit', [revised, row('another-user'), row('another-user')]))
  assert.deepEqual({ imported: second.value.imported, skipped: second.value.skipped, activated: second.value.activated }, { imported: 1, skipped: 2, activated: false })
  assert.deepEqual(second.value.account.accounts[0], original)
  assert.equal(second.value.account.accounts[1].active, false)
  assert.equal(host.records().payload.accounts[0].credential.refresh, row().refresh_token)
  assert.equal(Object.hasOwn(host.records().payload, 'legacyAccountId'), false)
  assert.equal(host.writes(), 2)
  assert.equal(host.transitions(), 1)
  assert.doesNotMatch(JSON.stringify([initial, second]), /synthetic-|workspace-example|untrusted-export-email/)
  assert.doesNotMatch(JSON.stringify(host.records()), /synthetic-id-token|synthetic-group|untrusted-export-email|invalid[.]example[.]test/)
  const otherId = second.value.account.accounts[1].id
  assert.equal((await host.call('account/select', { id: otherId })).value.accounts[1].active, true)
})

test('invalid mixed batches and failed credential storage return fixed explanations and allow retry', async () => {
  const host = fixture()
  assert.equal((await host.call('account/import', request('cockpit', [row(), { auth_mode: 'apikey', OPENAI_API_KEY: secret }]))).error.code, 'import-unsupported')
  assert.equal(host.writes(), 0)
  host.failWrite(true)
  const failed = await host.call('account/import', request('codex', codex()))
  assert.deepEqual(failed, { ok: false, error: { code: 'import-failed', message: 'Could not save the Codex accounts', details: { issues: [] } } })
  assert.equal(host.writes(), 0)
  assert.equal(host.records(), undefined)
  assert.equal(host.transitions(), 0)
  host.failWrite(false)
  const success = await host.call('account/import', request('codex', codex()))
  assert.equal(success.value.imported, 1)
  const retry = await host.call('account/import', request('codex', codex()))
  assert.equal(retry.value.skipped, 1)
  assert.equal(host.writes(), 1)
})

test('an active interactive login is preserved and a cancelled import cannot write', async () => {
  const host = fixture()
  const started = await host.call('login/start', { method: 'browser' })
  assert.equal(started.value.phase, 'waiting_input')
  const payload = request('codex', codex())
  assert.equal((await host.call('account/import', payload)).error.code, 'import-busy')
  assert.equal((await host.call('login/status', { id: started.value.id })).value.phase, 'waiting_input')
  await host.call('login/cancel', { id: started.value.id })
  await assert.rejects(host.authHandler('account/import', payload, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(host.writes(), 0)
})

async function localFixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-codex-import-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const codexHome = join(home, '.codex')
  await mkdir(codexHome)
  return { home, codexHome, authFile: join(codexHome, 'auth.json') }
}

const localRequest = { source: 'codex-local' }

test('local import uses the host home or explicit CODEX_HOME, with no fallback from an override', async t => {
  const { home, authFile } = await localFixture(t)
  const custom = join(home, 'custom-codex')
  await mkdir(custom)
  await writeFile(authFile, JSON.stringify(codex()))
  const host = fixture({ readLocalImport: ({ signal }) => readLocalCodexImport({ signal, home, codexHome: '' }) })
  const imported = await host.call('account/import', localRequest)
  assert.equal(imported.ok, true)
  assert.equal(imported.value.imported, 1)
  assert.equal(imported.value.activated, true)
  assert.equal(host.transitions(), 1)
  assert.doesNotMatch(JSON.stringify(imported), /synthetic-|workspace-example/)
  assert.equal((await host.call('account/import', localRequest)).value.skipped, 1)
  assert.equal(host.writes(), 1)
  const override = fixture({ readLocalImport: ({ signal }) => readLocalCodexImport({ signal, home, codexHome: custom }) })
  assert.equal((await override.call('account/import', localRequest)).error.code, 'import-local-missing')
  const customAuth = JSON.stringify(codex(row('custom-user')))
  await writeFile(join(custom, 'auth.json'), customAuth)
  assert.equal((await override.call('account/import', localRequest)).value.imported, 1)
  assert.equal(override.records().payload.accounts[0].credential.refresh, row('custom-user').refresh_token)
  assert.equal(await readLocalCodexImport({ codexHome: custom, home }), customAuth, 'reader does not change auth.json')
  await assert.rejects(readLocalCodexImport({ codexHome: '.codex', home }), { code: 'import-local-unreadable' })
})

test('local import rejects caller paths and non-regular, oversized, or invalid auth files without leaking details', async t => {
  const { home, codexHome, authFile } = await localFixture(t)
  let reads = 0
  const host = fixture({ readLocalImport: ({ signal }) => { reads++; return readLocalCodexImport({ signal, home, codexHome }) } })
  for (const extra of [{ path: authFile }, { text: 'synthetic-only-input' }, { codexHome }]) {
    const result = await host.call('account/import', { ...localRequest, ...extra })
    assert.equal(result.error.code, 'import-invalid')
    assert.doesNotMatch(JSON.stringify(result), /synthetic-|dsh-codex-import-/)
  }
  assert.equal(reads, 0)
  await mkdir(authFile)
  assert.equal((await host.call('account/import', localRequest)).error.code, 'import-local-unreadable')
  await rm(authFile, { recursive: true })
  await writeFile(authFile, Buffer.alloc(ACCOUNT_IMPORT_MAX_BYTES + 1))
  assert.equal((await host.call('account/import', localRequest)).error.code, 'import-too-large')
  await writeFile(authFile, Uint8Array.of(0xff))
  assert.equal((await host.call('account/import', localRequest)).error.code, 'import-invalid')
  await writeFile(authFile, JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: secret }))
  const unsupported = await host.call('account/import', localRequest)
  assert.equal(unsupported.error.code, 'import-unsupported')
  assert.doesNotMatch(JSON.stringify(unsupported), /synthetic-|dsh-codex-import-/)
  assert.equal(host.writes(), 0)
  const valid = JSON.stringify(codex())
  await writeFile(authFile, valid.padEnd(ACCOUNT_IMPORT_MAX_BYTES))
  assert.equal((await host.call('account/import', localRequest)).value.imported, 1, 'accept the exact byte limit')
})

test('local import does not follow a symlink in place of auth.json', async t => {
  const { home, codexHome, authFile } = await localFixture(t)
  const target = join(home, 'other.json')
  await writeFile(target, JSON.stringify(codex()))
  try { await symlink(target, authFile, 'file') }
  catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Creating a file symlink requires a Windows privilege not enabled here')
    throw error
  }
  await assert.rejects(readLocalCodexImport({ codexHome, home }), { code: 'import-local-unreadable' })
})

test('local import rechecks interactive login after reading and cannot write after cancellation', async () => {
  let read = Promise.withResolvers()
  const host = fixture({ readLocalImport: () => read.promise })
  const startedBeforeLogin = host.authHandler('account/import', localRequest, new AbortController().signal)
  const login = await host.call('login/start', { method: 'browser' })
  read.resolve(JSON.stringify(codex()))
  assert.equal((await startedBeforeLogin).error.code, 'import-busy')
  await host.call('login/cancel', { id: login.value.id })
  const abort = new AbortController()
  read = Promise.withResolvers()
  const pending = host.authHandler('account/import', localRequest, abort.signal)
  abort.abort()
  read.resolve(JSON.stringify(codex()))
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(host.writes(), 0)
})
