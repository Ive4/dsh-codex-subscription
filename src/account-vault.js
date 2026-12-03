import { randomUUID } from 'node:crypto'

const VERSION = 1
const DEFAULT_LABEL = 'Account 1'
const clone = value => value === undefined ? undefined : structuredClone(value)
const EMAIL_MAX_LENGTH = 254
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

/** Keep only a bounded, display-safe email address from a trusted OAuth result. */
export function normalizeAccountEmail(value) {
  if (typeof value !== 'string') return undefined
  const email = value.trim()
  return email.length > 0 && email.length <= EMAIL_MAX_LENGTH && EMAIL_PATTERN.test(email)
    ? email
    : undefined
}

function decodeJwtPayload(access) {
  if (typeof access !== 'string') return undefined
  const encoded = access.split('.')[1]
  if (typeof encoded !== 'string' || encoded.length === 0) return undefined
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  } catch {
    return undefined
  }
}

function emailFromAccessToken(access) {
  const payload = decodeJwtPayload(access)
  return normalizeAccountEmail(
    payload?.['https://api.openai.com/profile']?.email ?? payload?.email,
  )
}

function sameOAuthAccount(previous, next) {
  if (typeof previous.accountId !== 'string' || previous.accountId.length === 0 || previous.accountId !== next.accountId) return false
  const old = decodeJwtPayload(previous.access)
  const fresh = decodeJwtPayload(next.access)
  const oldUser = old?.['https://api.openai.com/auth']?.chatgpt_user_id
  const freshUser = fresh?.['https://api.openai.com/auth']?.chatgpt_user_id
  if (typeof oldUser === 'string' && oldUser && typeof freshUser === 'string' && freshUser) return oldUser === freshUser
  return typeof old?.sub === 'string' && old.sub.length > 0 && old.sub === fresh?.sub
}

/** Normalize the one non-secret account attribute that may cross the UI boundary. */
export function sanitizeOAuthCredential(value) {
  const credential = assertOAuthCredential(value)
  const email = emailFromAccessToken(credential.access) ?? normalizeAccountEmail(credential.email)
  if (email === undefined) {
    delete credential.email
    return credential
  }
  return { ...credential, email }
}

function assertOAuthCredential(value) {
  if (value === null || typeof value !== 'object'
    || value.type !== 'oauth'
    || typeof value.access !== 'string' || value.access.length === 0
    || typeof value.refresh !== 'string' || value.refresh.length === 0
    || typeof value.expires !== 'number' || !Number.isFinite(value.expires)) {
    throw new Error('Codex account vault received a malformed OAuth credential')
  }
  return clone(value)
}

function parseOAuthCredential(value) {
  try {
    return assertOAuthCredential(JSON.parse(value))
  } catch (error) {
    if (error?.message === 'Codex account vault received a malformed OAuth credential') throw error
    throw new Error('Codex account vault contains malformed OAuth JSON', { cause: error })
  }
}

function normalizeLabel(value) {
  if (typeof value !== 'string') throw new Error('Codex account label must be text')
  const label = value.trim().replace(/\s+/gu, ' ')
  if (label.length === 0 || label.length > 48) throw new Error('Codex account label must contain 1 to 48 characters')
  return label
}

function assertVaultRecord(record) {
  if (record?.kind !== 'grant' || record.payload?.version !== VERSION
    || typeof record.payload.activeId !== 'string'
    || !Array.isArray(record.payload.accounts) || record.payload.accounts.length === 0) {
    throw new Error('Codex account vault contains a malformed grant record')
  }
  const ids = new Set()
  const accounts = record.payload.accounts.map(account => {
    if (account === null || typeof account !== 'object' || typeof account.id !== 'string' || account.id.length === 0
      || ids.has(account.id)) throw new Error('Codex account vault contains a malformed account id')
    ids.add(account.id)
    return {
      id: account.id,
      label: normalizeLabel(account.label),
      credential: sanitizeOAuthCredential(account.credential),
    }
  })
  if (!ids.has(record.payload.activeId)) throw new Error('Codex account vault active account is missing')
  const legacyAccountId = record.payload.legacyAccountId
  if (legacyAccountId !== undefined && !ids.has(legacyAccountId)) {
    throw new Error('Codex account vault legacy account is missing')
  }
  return {
    version: VERSION,
    activeId: record.payload.activeId,
    ...(legacyAccountId === undefined ? {} : { legacyAccountId }),
    accounts,
  }
}

const grant = payload => ({ kind: 'grant', payload })

function publicAccounts(payload) {
  return payload.accounts.map(account => ({
    id: account.id,
    label: account.label,
    active: account.id === payload.activeId,
    expiresAt: account.credential.expires,
    ...(account.credential.email === undefined ? {} : { email: account.credential.email }),
  }))
}

export class PendingOAuthCredentialStore {
  #credential

  async read(providerId) {
    if (providerId !== 'openai-codex') throw new Error('Pending Codex login received an unknown provider')
    return clone(this.#credential)
  }

  async list() {
    return this.#credential === undefined ? [] : [{ providerId: 'openai-codex', type: 'oauth' }]
  }

  async modify(providerId, update) {
    if (providerId !== 'openai-codex') throw new Error('Pending Codex login received an unknown provider')
    const next = await update(clone(this.#credential))
    if (next !== undefined) this.#credential = sanitizeOAuthCredential(next)
    return clone(this.#credential)
  }

  async delete(providerId) {
    if (providerId !== 'openai-codex') throw new Error('Pending Codex login received an unknown provider')
    this.#credential = undefined
  }

  credential() {
    return clone(this.#credential)
  }
}

/**
 * Multi-account owner state stored in DSH's atomic plugin credential record.
 * The old single-account reference remains as a rollback source and is kept in
 * sync whenever that imported account rotates its refresh token.
 */
export class DshOAuthAccountVault {
  #tail = Promise.resolve()

  constructor(credentials, options) {
    if (credentials === undefined || credentials === null
      || typeof credentials.readRecord !== 'function'
      || typeof credentials.modifyRecord !== 'function') {
      throw new Error('Codex multi-account requires DSH credential records')
    }
    this.credentials = credentials
    this.key = options.key
    this.legacyRef = options.legacyRef
    this.legacyRefs = Object.freeze([...(options.legacyRefs ?? [])])
    this.createId = options.createId ?? randomUUID
    this.onLegacySyncFailure = options.onLegacySyncFailure ?? (() => {})
  }

  #enqueue(operation) {
    const current = this.#tail.catch(() => undefined).then(operation)
    this.#tail = current.catch(() => undefined)
    return current
  }

  async #legacyCredential() {
    for (const ref of [this.legacyRef, ...this.legacyRefs]) {
      const hit = await this.credentials.resolve(ref)
      if (hit?.value === undefined || hit.value === '') continue
      return { ref, credential: parseOAuthCredential(hit.value) }
    }
    return undefined
  }

  #legacyPayload(credential) {
    const id = this.createId()
    if (typeof id !== 'string' || !id) throw new Error('Codex account vault could not create a legacy account id')
    return {
      version: VERSION,
      activeId: id,
      legacyAccountId: id,
      accounts: [{ id, label: DEFAULT_LABEL, credential }],
    }
  }

  async #ensurePayload() {
    const existing = await this.credentials.readRecord(this.key)
    if (existing !== undefined) return assertVaultRecord(existing)
    const legacy = await this.#legacyCredential()
    if (legacy === undefined) return undefined
    const payload = this.#legacyPayload(legacy.credential)
    const created = await this.credentials.modifyRecord(this.key, async current => current === undefined ? grant(payload) : current)
    return assertVaultRecord(created)
  }

  async #modifyPayload(update) {
    await this.#ensurePayload()
    let previousLegacy
    const nextRecord = await this.credentials.modifyRecord(this.key, async current => {
      if (current === undefined) throw new Error('Codex account vault is not signed in')
      const payload = assertVaultRecord(current)
      previousLegacy = payload.accounts.find(account => account.id === payload.legacyAccountId)?.credential
      const next = await update(clone(payload))
      return grant(next)
    })
    const payload = assertVaultRecord(nextRecord)
    const legacy = payload.accounts.find(account => account.id === payload.legacyAccountId)?.credential
    try {
      if (legacy === undefined) {
        if (previousLegacy !== undefined) await this.credentials.unset(this.legacyRef)
      } else if (JSON.stringify(legacy) !== JSON.stringify(previousLegacy)) {
        await this.credentials.set(this.legacyRef, JSON.stringify(legacy))
      }
    } catch {
      // The atomic grant record is authoritative. A read-only legacy source may
      // prevent rollback mirroring, but must not make a committed switch look failed.
      this.onLegacySyncFailure()
    }
    return payload
  }

  list() {
    return this.#enqueue(async () => {
      const payload = await this.#ensurePayload()
      return payload === undefined ? [] : publicAccounts(payload)
    })
  }

  readActive() {
    return this.#enqueue(async () => {
      const payload = await this.#ensurePayload()
      return clone(payload?.accounts.find(account => account.id === payload.activeId)?.credential)
    })
  }

  /** One account's credential, whether or not it is the active one. */
  readAccount(id) {
    return this.#enqueue(async () => {
      const payload = await this.#ensurePayload()
      return clone(payload?.accounts.find(account => account.id === id)?.credential)
    })
  }

  /** Identify the credential actually captured by a model request, never the later active account. */
  accountForAccessToken(access) {
    if (typeof access !== 'string' || !access) return Promise.resolve(undefined)
    return this.#enqueue(async () => (await this.#ensurePayload())?.accounts.find(account => account.credential.access === access)?.id)
  }

  /** Update one account's credential (a token refresh) without changing which account is active. */
  modifyAccount(id, update) {
    return this.#enqueue(async () => {
      let result
      await this.#modifyPayload(async current => {
        const index = current.accounts.findIndex(account => account.id === id)
        if (index < 0) throw new Error('Unknown Codex account')
        const previous = clone(current.accounts[index].credential)
        const next = await update(previous)
        if (next === undefined) {
          result = previous
          return current
        }
        const credential = sanitizeOAuthCredential(next)
        if (credential.email === undefined && previous.email !== undefined) credential.email = previous.email
        const accounts = [...current.accounts]
        accounts[index] = { ...accounts[index], credential }
        result = clone(credential)
        return { ...current, accounts }
      })
      return result
    })
  }

  activeId() {
    return this.#enqueue(async () => (await this.#ensurePayload())?.activeId)
  }

  renew(id, credential, signal) {
    const next = sanitizeOAuthCredential(credential)
    return this.modifyAccount(id, current => {
      signal?.throwIfAborted()
      if (!sameOAuthAccount(current, next)) {
        const error = new Error('Codex login did not match the saved account')
        error.code = 'account-mismatch'
        throw error
      }
      return next
    })
  }

  add(label, credential) {
    return this.#enqueue(async () => {
      const normalizedLabel = normalizeLabel(label)
      const validated = sanitizeOAuthCredential(credential)
      await this.#ensurePayload()
      const id = this.createId()
      const payload = await this.#modifyPayload(current => ({
        ...current,
        activeId: id,
        accounts: [...current.accounts, { id, label: normalizedLabel, credential: validated }],
      }))
      const account = payload.accounts.find(candidate => candidate.id === id)
      return {
        id,
        label: account.label,
        active: true,
        expiresAt: account.credential.expires,
        ...(account.credential.email === undefined ? {} : { email: account.credential.email }),
      }
    })
  }

  /** Import a validated batch into the grant without writing any legacy reference. */
  importAccounts(candidates, { signal } = {}) {
    return this.#enqueue(async () => {
      signal?.throwIfAborted()
      if (candidates.length === 0) throw new Error('Codex account import requires at least one credential')
      const credentials = candidates.map(({ credential: { type, access, refresh, expires, accountId } }) =>
        assertOAuthCredential({ type, access, refresh, expires, accountId }))

      // Look up the rollback source only if no grant exists. The transaction
      // uses its current grant, not that preliminary read, as the authority.
      const saved = await this.credentials.readRecord(this.key)
      const legacy = saved === undefined ? await this.#legacyCredential() : undefined
      signal?.throwIfAborted()
      let imported
      let activated
      const committed = await this.credentials.modifyRecord(this.key, async current => {
        signal?.throwIfAborted()
        const previous = current !== undefined ? assertVaultRecord(current)
          : legacy === undefined ? undefined : this.#legacyPayload(legacy.credential)
        const existing = previous?.accounts ?? []
        const accounts = [...existing]
        const labels = new Set(existing.map(account => account.label))
        let number = existing.length + 1
        for (const credential of credentials) {
          if (accounts.some(({ credential: savedCredential }) =>
            (savedCredential.accountId === credential.accountId
              && savedCredential.access === credential.access && savedCredential.refresh === credential.refresh)
            || sameOAuthAccount(savedCredential, credential))) continue

          while (labels.has(`Account ${number}`)) number += 1
          const id = this.createId()
          if (typeof id !== 'string' || !id || accounts.some(account => account.id === id)) {
            throw new Error('Codex account import could not create a unique account id')
          }
          accounts.push({ id, label: `Account ${number++}`, credential })
        }
        imported = accounts.length - existing.length
        activated = previous === undefined
        signal?.throwIfAborted()
        if (imported === 0 && current !== undefined) return current
        return grant({
          ...(current?.payload ?? previous),
          version: VERSION,
          activeId: previous?.activeId ?? accounts[0].id,
          accounts: [...(current?.payload.accounts ?? existing), ...accounts.slice(existing.length)],
        })
      })
      const accounts = publicAccounts(assertVaultRecord(committed))
      return {
        imported,
        skipped: credentials.length - imported,
        activated,
        account: {
          authenticated: true,
          provider: 'openai-codex',
          type: 'oauth',
          expiresAt: accounts.find(account => account.active).expiresAt,
          accounts,
        },
      }
    })
  }

  select(id, { expectedActiveId, signal } = {}) {
    return this.#enqueue(async () => {
      let selected = false
      await this.#modifyPayload(current => {
        signal?.throwIfAborted()
        if (expectedActiveId !== undefined && current.activeId !== expectedActiveId) return current
        if (!current.accounts.some(account => account.id === id)) throw new Error('Unknown Codex account')
        selected = true
        return { ...current, activeId: id }
      })
      return selected
    })
  }

  modifyActive(update) {
    return this.#enqueue(async () => {
      const existing = await this.#ensurePayload()
      if (existing === undefined) {
        const initial = await update(undefined)
        if (initial === undefined) return undefined
        const credential = sanitizeOAuthCredential(initial)
        await this.credentials.set(this.legacyRef, JSON.stringify(credential))
        await this.#ensurePayload()
        return clone(credential)
      }
      let result
      await this.#modifyPayload(async current => {
        const index = current.accounts.findIndex(account => account.id === current.activeId)
        const previous = clone(current.accounts[index].credential)
        const next = await update(previous)
        if (next === undefined) {
          result = previous
          return current
        }
        const credential = sanitizeOAuthCredential(next)
        if (credential.email === undefined && previous.email !== undefined) credential.email = previous.email
        const accounts = [...current.accounts]
        accounts[index] = { ...accounts[index], credential }
        result = clone(credential)
        return { ...current, accounts }
      })
      return result
    })
  }

  deleteAll() {
    return this.#enqueue(async () => {
      await this.credentials.deleteRecord(this.key)
      await this.credentials.unset(this.legacyRef)
      for (const ref of this.legacyRefs) await this.credentials.unset(ref)
    })
  }

  remove(id) {
    return this.#enqueue(async () => {
      await this.#modifyPayload(current => {
        if (!current.accounts.some(account => account.id === id)) throw new Error('Unknown Codex account')
        if (current.accounts.length === 1) throw new Error('Cannot remove the last account; sign out instead')
        const accounts = current.accounts.filter(account => account.id !== id)
        const { legacyAccountId, ...rest } = current
        return {
          ...rest,
          activeId: current.activeId === id ? accounts[0].id : current.activeId,
          ...(legacyAccountId === undefined || legacyAccountId === id ? {} : { legacyAccountId }),
          accounts,
        }
      })
    })
  }
}
