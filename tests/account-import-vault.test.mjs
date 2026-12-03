import assert from 'node:assert/strict'
import test from 'node:test'

import { DshOAuthAccountVault } from '../src/account-vault.js'

const expires = 1_900_000_000_000
const oauth = (name, options = {}) => ({
  type: 'oauth', access: `synthetic-access-${name}`, refresh: `synthetic-refresh-${name}`,
  expires, accountId: 'synthetic-workspace', ...options,
})
const member = (name, user, options) => oauth(name, {
  access: 'e30.' + Buffer.from(JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_user_id: user }, jti: name, email: `${user}@example.test`,
  })).toString('base64url') + '.fixture',
  ...options,
})

function fixture({ legacy, beforeMutation, beforeCommit, afterCommit } = {}) {
  let record
  let nextId = 0
  const operations = []
  const vault = new DshOAuthAccountVault({
    async resolve(ref) {
      operations.push('resolve')
      return ref === 'LEGACY' && legacy !== undefined ? { value: JSON.stringify(legacy) } : undefined
    },
    async readRecord() {
      operations.push('readRecord')
      return structuredClone(record)
    },
    async modifyRecord(key, mutate) {
      assert.equal(key, 'accounts')
      operations.push('modifyRecord')
      beforeMutation?.()
      const next = await mutate(structuredClone(record))
      beforeCommit?.()
      record = structuredClone(next)
      operations.push('commit')
      afterCommit?.()
      return structuredClone(record)
    },
    async set() { assert.fail('import must never write a legacy reference') },
    async unset() { assert.fail('import must never delete a legacy reference') },
  }, { key: 'accounts', legacyRef: 'LEGACY', createId: () => `local-${++nextId}` })
  return { vault, operations, get record() { return record } }
}

test('a new vault imports one batch, selects the first, and returns only its committed public projection', async () => {
  const abort = new AbortController()
  const state = fixture({ afterCommit: () => abort.abort() })
  const first = oauth('first')
  const second = member('second', 'member-2', { expires: expires + 1 })
  const result = await state.vault.importAccounts([
    { label: 'discard-label', credential: { ...first, email: 'discard@example.test', extra: 'discard-extra' } },
    { credential: { ...first, expires: expires + 2 } },
    { credential: second },
  ], { signal: abort.signal })

  assert.deepEqual(result, {
    imported: 2, skipped: 1, activated: true,
    account: { authenticated: true, provider: 'openai-codex', type: 'oauth', expiresAt: expires, accounts: [
      { id: 'local-1', label: 'Account 1', active: true, expiresAt: expires },
      { id: 'local-2', label: 'Account 2', active: false, expiresAt: expires + 1, email: 'member-2@example.test' },
    ] },
  })
  assert.equal(abort.signal.aborted, true)
  assert.equal(state.operations.filter(operation => operation === 'modifyRecord').length, 1)
  assert.equal(state.operations.at(-1), 'commit', 'must not re-read or mirror credentials after commit')
  assert.deepEqual(state.record.payload.accounts.map(account => account.credential), [first, second])
  assert.equal(Object.hasOwn(state.record.payload, 'legacyAccountId'), false)
})

test('legacy migration plus import use one transaction and preserve different members in the same workspace', async () => {
  const legacy = member('original', 'member-1')
  const otherMember = member('other', 'member-2', { expires: expires + 1, refresh: legacy.refresh })
  const sameMemberOtherWorkspace = { ...legacy, accountId: 'different-workspace' }
  const state = fixture({ legacy })
  const result = await state.vault.importAccounts([
    { credential: member('rotated-original', 'member-1') },
    { credential: otherMember },
    { credential: sameMemberOtherWorkspace },
    { credential: member('rotated-other', 'member-2') },
  ])
  assert.equal(result.imported, 2)
  assert.equal(result.skipped, 2)
  assert.equal(result.activated, false)
  assert.equal(result.account.expiresAt, expires)
  assert.deepEqual(result.account.accounts.map(({ id, active }) => ({ id, active })), [
    { id: 'local-1', active: true }, { id: 'local-2', active: false }, { id: 'local-3', active: false },
  ])
  assert.equal(state.record.payload.legacyAccountId, 'local-1')
  assert.deepEqual(state.record.payload.accounts.map(account => account.credential), [legacy, otherMember, sameMemberOtherWorkspace])
  assert.equal(state.operations.filter(operation => operation === 'modifyRecord').length, 1)
  assert.equal(state.operations.at(-1), 'commit')
})

test('an all-duplicate import preserves an existing record and returns its current roster', async () => {
  const state = fixture()
  const credentials = [member('original', 'member-1'), oauth('opaque', { expires: expires + 1 })]
  await state.vault.importAccounts(credentials.map(credential => ({ credential })))
  await state.vault.select('local-2')
  const before = structuredClone(state.record)
  const roster = await state.vault.list()
  state.operations.length = 0

  const result = await state.vault.importAccounts([
    { credential: member('rotated', 'member-1', { expires: expires + 100 }) },
    { credential: { ...credentials[1], expires: expires + 200 } },
  ])
  assert.deepEqual(result, {
    imported: 0, skipped: 2, activated: false,
    account: { authenticated: true, provider: 'openai-codex', type: 'oauth', expiresAt: expires + 1, accounts: roster },
  })
  assert.deepEqual(state.record, before)
  assert.equal(state.operations.filter(operation => operation === 'modifyRecord').length, 1)
  assert.equal(state.operations.at(-1), 'commit')
})

test('overlapping imports serialize and return their own committed account snapshots', async () => {
  const state = fixture()
  const shared = { credential: oauth('shared') }
  const [first, second] = await Promise.all([
    state.vault.importAccounts([shared]),
    state.vault.importAccounts([shared, { credential: oauth('other') }]),
  ])
  assert.equal(first.imported, 1)
  assert.equal(first.activated, true)
  assert.equal(first.account.accounts.length, 1)
  assert.equal(second.imported, 1)
  assert.equal(second.skipped, 1)
  assert.equal(second.activated, false)
  assert.equal(second.account.accounts[0].id, first.account.accounts[0].id)
  assert.deepEqual(second.account.accounts, await state.vault.list())
})

test('abort before mutation or a failed commit does not leave a partial grant', async () => {
  const abort = new AbortController()
  const candidate = { credential: oauth('candidate') }
  const aborted = fixture({ beforeMutation: () => abort.abort() })
  await assert.rejects(aborted.vault.importAccounts([candidate], { signal: abort.signal }), { name: 'AbortError' })
  assert.equal(aborted.record, undefined)

  const failed = fixture({ legacy: oauth('legacy'), beforeCommit: () => { throw new Error('synthetic write failure') } })
  await assert.rejects(failed.vault.importAccounts([candidate]), /synthetic write failure/u)
  assert.equal(failed.record, undefined)
  assert.equal(failed.operations.filter(operation => operation === 'modifyRecord').length, 1)
})
