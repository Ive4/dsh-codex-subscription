export const OPENAI_PROXY_FIELD = 'openaiProxy'
export const OPENAI_PROXY_ENABLED_FIELD = 'openaiProxyEnabled'
export const OPENAI_PROXY_LIMIT = 512
export const DEFAULT_OPENAI_PROXY = 'http://127.0.0.1:7890'
export const EXECUTION_MODE_FIELD = 'executionMode'
export const EXECUTION_MODES = Object.freeze(['dsh', 'codex-cli', 'codex-app-server'])

export const normalizeExecutionMode = value => EXECUTION_MODES.includes(value) ? value : 'dsh'

export function readOpenAIProxySettings(settings) {
  const address = settings?.[OPENAI_PROXY_FIELD]
  return {
    [OPENAI_PROXY_FIELD]: address || DEFAULT_OPENAI_PROXY,
    // Profiles saved before the switch enabled the override by storing an address.
    [OPENAI_PROXY_ENABLED_FIELD]: settings?.[OPENAI_PROXY_ENABLED_FIELD] ?? Boolean(address),
  }
}

export function codexProxyEnvironment(proxy, explicit) {
  return {
    ...(proxy ? { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, ALL_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, all_proxy: proxy } : {}),
    ...(explicit ? { NO_PROXY: '', no_proxy: '' } : {}),
  }
}

// The host settings document is shareable. Keep credentials out of this field.
export function parseOpenAIProxy(raw) {
  if (typeof raw !== 'string') throw new TypeError('Invalid OpenAI proxy address')
  const value = raw.trim()
  if (!value) return ''
  try {
    if (!/^https?:\/\/[^/?#\\\s]+\/?$/iu.test(value) || value.includes('@')) throw new Error()
    const url = new URL(value)
    if (!url.hostname) throw new Error()
    return url.origin
  } catch {
    throw new TypeError('Invalid OpenAI proxy address')
  }
}
