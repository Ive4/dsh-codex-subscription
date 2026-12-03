import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { ACCOUNT_IMPORT_MAX_BYTES } from './account-import-contract.js'

const MAX_ACCOUNTS = 100
const MAX_TOKEN_LENGTH = 32_768
const AUTH_CLAIM = 'https://api.openai.com/auth'
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const absent = value => value === undefined || value === null || value === ''
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[^A-Za-z0-9_:-]/u.test(value)
const userClaim = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\s/u.test(value)
const token = value => typeof value === 'string' && value.length > 0 && value.length <= MAX_TOKEN_LENGTH && !/[^\x21-\x7e]/u.test(value)

export class AccountImportError extends Error {
  constructor(code = 'import-invalid') {
    super('Codex account import rejected')
    this.code = code
  }
}

// Called only from the authenticated import action. Both paths come from the host, never the RPC payload.
export async function readLocalCodexImport({ signal, codexHome = process.env.CODEX_HOME, home = homedir() } = {}) {
  signal?.throwIfAborted()
  const directory = codexHome || join(home, '.codex')
  if (!isAbsolute(directory)) throw new AccountImportError('import-local-unreadable')
  const path = join(directory, 'auth.json')
  const unreadable = () => new AccountImportError('import-local-unreadable')
  try {
    const entry = await lstat(path, { bigint: true })
    if (!entry.isFile()) throw unreadable()
    if (entry.size > ACCOUNT_IMPORT_MAX_BYTES) throw new AccountImportError('import-too-large')
    signal?.throwIfAborted()
    // Check the descriptor before reading; O_NOFOLLOW (where available) also rejects a raced symlink.
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const opened = await file.stat({ bigint: true })
      if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) throw unreadable()
      if (opened.size > ACCOUNT_IMPORT_MAX_BYTES) throw new AccountImportError('import-too-large')
      const bytes = Buffer.alloc(ACCOUNT_IMPORT_MAX_BYTES + 1)
      try {
        let size = 0
        while (size < bytes.length) {
          signal?.throwIfAborted()
          const { bytesRead } = await file.read(bytes, size, bytes.length - size, size)
          if (bytesRead === 0) break
          size += bytesRead
        }
        signal?.throwIfAborted()
        if (size > ACCOUNT_IMPORT_MAX_BYTES) throw new AccountImportError('import-too-large')
        try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)) }
        catch { throw new AccountImportError() }
      } finally {
        bytes.fill(0)
      }
    } finally {
      await file.close()
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof AccountImportError) throw error
    if (error?.code === 'ENOENT') throw new AccountImportError('import-local-missing')
    throw unreadable()
  }
}

function assertOAuthMode(row) {
  if ((!absent(row.auth_mode) && row.auth_mode !== 'chatgpt')
    || !absent(row.OPENAI_API_KEY) || !absent(row.agent_identity) || !absent(row.personal_access_token)) {
    throw new AccountImportError('import-unsupported')
  }
}

function accessClaims(access) {
  if (!token(access)) throw new AccountImportError()
  const segments = access.split('.')
  if (segments.length !== 3 || segments.some(segment => !segment || /[^A-Za-z0-9_-]/u.test(segment))) throw new AccountImportError()
  try {
    return JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'))
  } catch {
    throw new AccountImportError()
  }
}

function oauth(tokens) {
  if (absent(tokens.refresh_token) && typeof tokens.access_token === 'string') throw new AccountImportError('import-unsupported')
  const { access_token: access, refresh_token: refresh, account_id: suppliedId } = tokens
  if (!token(refresh)) throw new AccountImportError()
  // Decode for metadata only. OpenAI validates the credentials on use; an expired
  // access token with a refresh token can still be imported and renewed normally.
  const claims = accessClaims(access)
  const auth = claims?.[AUTH_CLAIM]
  const accountId = auth?.chatgpt_account_id
  const expires = typeof claims?.exp === 'number' ? claims.exp * 1000 : NaN
  if (!id(accountId) || (!absent(suppliedId) && suppliedId !== accountId)
    || !(userClaim(auth?.chatgpt_user_id) || userClaim(claims?.sub))
    || !Number.isSafeInteger(expires) || expires <= 0) {
    throw new AccountImportError()
  }
  // Never copy external settings, ID tokens, labels, paths, or provider URLs.
  return { credential: { type: 'oauth', access, refresh, expires, accountId } }
}

export function parseAccountImport(input) {
  if (!object(input)) throw new AccountImportError()
  const { source, text } = input
  if (!['codex', 'cockpit'].includes(source) || typeof text !== 'string') throw new AccountImportError()
  if (text.length > ACCOUNT_IMPORT_MAX_BYTES || Buffer.byteLength(text, 'utf8') > ACCOUNT_IMPORT_MAX_BYTES) {
    throw new AccountImportError('import-too-large')
  }
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/u, '')) } catch { throw new AccountImportError() }
  if (source === 'codex') {
    if (!object(data)) throw new AccountImportError()
    assertOAuthMode(data)
    if (!absent(data.type) && data.type !== 'codex') throw new AccountImportError('import-unsupported')
    if (!object(data.tokens)) throw new AccountImportError()
    return [oauth(data.tokens)]
  }
  if (!Array.isArray(data) || data.length === 0) throw new AccountImportError()
  if (data.length > MAX_ACCOUNTS) throw new AccountImportError('import-too-large')
  return data.map(row => {
    if (!object(row)) throw new AccountImportError()
    assertOAuthMode(row)
    if (row.type !== 'codex') throw new AccountImportError()
    return oauth(row)
  })
}
