import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'
import { ACCOUNT_IMPORT_MAX_BYTES } from '../src/account-import-contract.js'
import { en, zh } from '../src/client-locales.js'
import { recoveryCall } from '../src/client-recovery.js'
import * as shared from '../src/client-shared.js'
import { createSubscriptionRpcClient } from '../src/rpc-contract.js'

// Exercise the actual AccountCard JSX, recoveryCall, and plugin RPC allowlist
// with local fixtures in memory; no browser profile or credential files.
const require = createRequire(import.meta.resolve('tsdown'))
const { rolldown } = await import(pathToFileURL(require.resolve('rolldown')).href)
const source = await readFile(new URL('../src/client-account.jsx', import.meta.url), 'utf8')
const bundle = await rolldown({
  input: 'account-card', transform: { jsx: { runtime: 'automatic' } },
  plugins: [{ name: 'account-import-fixture',
    resolveId(id, importer) { return importer ? { id, external: true } : '\0account-card' },
    load() { return { code: source, moduleType: 'jsx' } },
  }],
})
let compiled
try { compiled = new vm.Script((await bundle.generate({ format: 'cjs' })).output[0].code) }
finally { await bundle.close() }

const signedOut = { authenticated: false }
const signedIn = { authenticated: true, accounts: [{ id: 'first', label: 'First account', active: true }] }
const passiveAccount = { ...signedIn, accounts: [...signedIn.accounts, { id: 'second', label: 'Other account' }] }
const fixture = '{"fixture":"synthetic-only-测"}'
const success = (overrides = {}) => ({ ok: true, value: { imported: 1, skipped: 0, activated: true, account: signedIn, ...overrides } })
const flush = () => new Promise(resolve => setImmediate(resolve))
const element = (type, props) => ({ type, props })
const Button = () => null
function nodes(view) {
  if (Array.isArray(view)) return view.flatMap(nodes)
  if (!view || typeof view !== 'object') return []
  return [view, ...nodes(view.props.children)]
}
function text(view) {
  if (Array.isArray(view)) return view.map(text).join('')
  if (typeof view === 'string' || typeof view === 'number') return String(view)
  return view && typeof view === 'object' ? text(view.props.children) : ''
}
let nextId = 0
function harness({ account = signedOut, loading = false, locale = en, respond = () => success() } = {}) {
  if (loading) account = undefined
  const id = `account-fixture-${++nextId}`
  let cursor, tree, dirty, lastTextarea, active = true
  const cells = [], calls = [], updates = []
  const modules = {
    react: {
      useId: () => id,
      useRef(initial) { const index = cursor++; return cells[index] ??= { current: initial } },
      useState(initial) {
        const index = cursor++
        cells[index] ??= { value: initial }
        return [cells[index].value, value => { dirty ||= !Object.is(cells[index].value, value); cells[index].value = value }]
      },
      // These scenarios do not depend on quota polling or login-flow timers.
      useEffect() {},
    },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: Symbol('Fragment') },
    './account-import-contract.js': { ACCOUNT_IMPORT_MAX_BYTES },
    './client-shared.js': { ...shared, notifyQuickQuota() { updates.push('quota-refresh') } },
    './client-recovery.js': { recoveryCall },
    './client-primitives.jsx': { Button, Input: () => null },
    './client-account-quota.jsx': { AccountQuota: () => null, useAccountQuotas: () => ({ entries: {} }) },
    './http-failure.js': { isAccessFailureMessage: () => false, SIGN_IN_RENEW: 'renew-required' },
    './login-progress.js': {},
    './client-hint.jsx': {},
  }
  const module = { exports: {} }
  compiled.runInNewContext({ module, exports: module.exports, TextEncoder, require: id => {
    assert.ok(Object.hasOwn(modules, id), id)
    return modules[id]
  } })
  const rpc = createSubscriptionRpcClient({ call(channel, endpoint, payload, signal) {
    calls.push({ channel, endpoint, payload })
    assert.ok(signal instanceof AbortSignal)
    return respond(endpoint, payload)
  } })
  function render({ active: visible = active } = {}) {
    active = visible
    cursor = 0; dirty = false
    tree = module.exports.AccountCard({
      t: key => locale[key] ?? key, rpc, account, active,
      setAccount(next) { account = next; updates.push(next) },
      onSignedOut() { updates.push('account-changed') },
    })
    assert.equal(dirty, false, 'no render-time state updates')
    const ref = textarea()?.props.ref
    if (lastTextarea && lastTextarea !== ref) lastTextarea.current = null
    if (ref) ref.current ??= { value: '' }
    lastTextarea = ref
  }
  const textarea = () => nodes(tree).find(node => node.type === 'textarea')
  const fileInputs = () => nodes(tree).filter(node => node.type === 'input' && node.props.type === 'file')
  const button = key => nodes(tree).find(node => node.type === Button && node.props.children === locale[key])
  const textButton = key => nodes(tree).find(node => node.type === 'button' && String(node.props.className ?? '').includes('codexSubscriptionTextButton') && node.props.children === locale[key])
  const radio = key => {
    const group = nodes(tree).find(node => node.type === 'label' && text(node).includes(locale[key]))
    return group && nodes(group).find(node => node.type === 'input' && node.props.type === 'radio')
  }
  const chooseMethod = key => { radio(key).props.onChange(); render() }
  const addToggle = () => nodes(tree).find(node => node.type === 'button' && node.props.className === 'codexSubscriptionAddToggle')
  const details = () => nodes(tree).find(node => node.type === 'section' && node.props.id === addToggle()?.props['aria-controls'])
  const openAdd = () => { addToggle().props.onClick(); render() }
  const openImport = () => { openAdd(); chooseMethod('accountMethodImport') }
  const toggleCockpit = () => { button('accountImportCockpit').props.onClick(); render() }
  const importLocal = () => button('accountImportCodex').props.onClick()
  const alerts = () => nodes(tree).filter(node => node.props.role === 'alert').map(text)
  const statuses = () => nodes(tree).filter(node => node.props.role === 'status').map(text)
  const paste = value => { textarea().props.ref.current.value = value }
  const submit = () => {
    const input = textarea().props.ref.current
    const form = nodes(tree).find(node => node.type === 'form' && node.props.className === 'codexSubscriptionImportForm')
    let prevented = false
    const operation = form.props.onSubmit({ preventDefault() { prevented = true } })
    assert.equal(prevented, true)
    assert.equal(input.value, '', 'clear pasted credentials synchronously')
    return operation
  }
  render()
  return { calls, updates, button, textButton, radio, chooseMethod, openAdd, addToggle, details, openImport, toggleCockpit, importLocal, textarea, fileInputs, paste, submit, render, alerts, statuses, visible: () => text(tree) }
}

test('opening Add account and Import does not read credentials; Cockpit reveals a labeled textbox', () => {
  const loading = harness({ loading: true })
  assert.equal(loading.addToggle(), undefined)
  assert.equal(loading.textarea(), undefined)
  const h = harness()
  assert.equal(h.addToggle().props['aria-expanded'], false)
  assert.equal(h.details().props.hidden, true)
  assert.equal(h.details().props['aria-labelledby'], h.addToggle().props.id)
  h.openAdd()
  assert.equal(h.addToggle().props['aria-expanded'], true)
  assert.ok(nodes(h.details()).includes(h.button('browserLogin')))
  assert.equal(h.button('deviceLogin').props.variant, 'ghost')
  h.chooseMethod('accountMethodImport')
  assert.match(text(h.details()), /Import source/)
  assert.ok(h.button('accountImportCodex'))
  assert.equal(h.textarea(), undefined)
  assert.equal(h.button('accountImportCockpit').props['aria-expanded'], false)
  h.toggleCockpit()
  const cockpit = h.button('accountImportCockpit')
  assert.equal(cockpit.props['aria-expanded'], true)
  const box = nodes(h.details()).find(node => node.props.id === cockpit.props['aria-controls'])
  const input = h.textarea()
  assert.ok(nodes(box).includes(input))
  assert.equal(nodes(box).find(node => node.type === 'label').props.htmlFor, input.props.id)
  assert.equal(input.props.spellCheck, false)
  assert.equal(input.props.autoComplete, 'off')
  assert.equal(h.button('accountImportSubmit').props.type, 'submit')
  assert.equal(h.fileInputs().length, 0)
  h.paste(fixture)
  h.toggleCockpit(); h.toggleCockpit()
  assert.equal(h.textarea().props.ref.current.value, '')
  h.paste(fixture)
  h.render({ active: false }); h.render({ active: true })
  assert.equal(h.textarea().props.ref.current.value, '')
  h.addToggle().props.onClick(); h.render()
  assert.equal(h.details().props.hidden, true)
  assert.deepEqual(h.calls, [])
})

test('local Codex import sends only the explicit source and blocks duplicate requests until activation', async () => {
  let release
  const h = harness({ respond: () => new Promise(resolve => { release = resolve }) })
  h.openImport()
  assert.deepEqual(h.calls, [])
  const pending = h.importLocal()
  await h.importLocal()
  await flush(); h.render()
  assert.equal(h.button('accountImportCodex').props.disabled, true)
  assert.equal(h.button('accountImportCockpit').props.disabled, true)
  assert.equal(h.addToggle().props.disabled, true)
  assert.ok(h.statuses().includes(en.accountImportPending))
  assert.deepEqual(h.updates, [])
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].channel, '/api')
  assert.equal(h.calls[0].endpoint, 'codex-subscription/account/import')
  assert.equal(JSON.stringify(h.calls[0].payload), JSON.stringify({ source: 'codex-local' }))
  release(success({ imported: 2, skipped: 1 }))
  await pending; h.render()
  assert.deepEqual(h.updates, [signedIn, 'account-changed', 'quota-refresh'])
  assert.ok(h.statuses().includes('Imported 2. Skipped 1. ' + en.accountImportActivated))
  assert.equal(h.addToggle().props['aria-expanded'], false)
})

test('Cockpit paste is sent only on submit and passive import does not refresh the active account', async () => {
  const h = harness({ account: signedIn, locale: zh, respond: () => success({ account: passiveAccount, imported: 1, skipped: 3, activated: false }) })
  h.openImport(); h.toggleCockpit(); h.paste(fixture)
  assert.deepEqual(h.calls, [])
  const importing = h.submit()
  h.render()
  assert.ok(h.statuses().includes(zh.accountImportPending))
  assert.equal(h.textarea().props.disabled, true)
  assert.equal(h.button('accountImportSubmit').props.disabled, true)
  await importing; h.render()
  assert.equal(JSON.stringify(h.calls[0].payload), JSON.stringify({ source: 'cockpit', text: fixture }))
  assert.deepEqual(h.updates, [passiveAccount])
  assert.ok(h.statuses().includes('已导入 1 个，跳过 3 个。'))
  assert.ok(h.button('switchAccount'))
  assert.equal(h.textarea(), undefined)
  assert.doesNotMatch(h.visible(), /synthetic-only/)
})

test('starting sign-in keeps authorization inside the disclosure without import controls', async () => {
  let completeLogin
  const h = harness({ respond: () => new Promise(resolve => { completeLogin = resolve }) })
  h.openAdd()
  h.button('browserLogin').props.onClick()
  await flush(); h.render()
  assert.equal(h.textarea(), undefined)
  assert.equal(h.button('accountImportCodex'), undefined)
  completeLogin({ ok: true, value: { id: 'test-login', phase: 'waiting_browser' } })
  await flush(); h.render()
  assert.ok(nodes(h.details()).includes(h.button('cancel')))
  assert.equal(h.addToggle().props.disabled, true)
  assert.equal(h.details().props.hidden, false)
  assert.equal(h.radio('accountMethodImport'), undefined)
  assert.equal(h.textarea(), undefined)
  assert.deepEqual(h.calls.map(call => call.endpoint), ['codex-subscription/login/start'])
})

test('device-code sign-in cancels through the RPC and returns to the account list', async () => {
  const h = harness({ account: signedIn, respond: endpoint => endpoint.endsWith('/login/start')
    ? { ok: true, value: { id: 'device-fixture', phase: 'waiting_device', deviceCode: { userCode: 'ABCD', verificationUri: 'https://example.com' } } }
    : { ok: true, value: { phase: 'cancelled' } } })
  h.openAdd()
  h.button('deviceLogin').props.onClick()
  await flush(); h.render()
  assert.match(text(h.details()), /ABCD/)
  assert.equal(h.addToggle().props.disabled, true)
  h.button('cancel').props.onClick()
  await flush(); h.render()
  assert.deepEqual(h.calls.map(({ endpoint, payload }) => [endpoint, JSON.parse(JSON.stringify(payload))]), [
    ['codex-subscription/login/start', { method: 'device_code', openExternal: true, label: 'Account 2' }],
    ['codex-subscription/login/cancel', { id: 'device-fixture' }],
  ])
  assert.equal(h.details().props.hidden, true)
  assert.equal(h.addToggle().props.disabled, false)
  assert.ok(h.textButton('logout'))
})

test('signing out clears account prompts and Add account can open import again', async () => {
  const h = harness({ account: passiveAccount, respond: endpoint => endpoint.endsWith('/logout') ? { ok: true, value: signedOut } : success() })
  h.textButton('signOutAll').props.onClick(); h.render()
  assert.ok(h.textButton('signOutConfirm'))
  h.textButton('signOutConfirm').props.onClick()
  await flush(); h.render()
  h.openImport()
  assert.equal(h.button('accountImportCodex').props.disabled, false)
  await h.importLocal(); h.render()
  assert.equal(h.addToggle().props['aria-expanded'], false)
  assert.equal(h.textarea(), undefined)
})

test('oversized and blank pasted text are rejected before RPC; exact UTF-8 byte limit is allowed', async () => {
  const h = harness({ respond: (_endpoint, payload) => {
    assert.equal(Buffer.byteLength(payload.text, 'utf8'), ACCOUNT_IMPORT_MAX_BYTES)
    return success()
  } })
  h.openImport(); h.toggleCockpit()
  h.paste('测'.repeat(Math.ceil((ACCOUNT_IMPORT_MAX_BYTES + 1) / 3)))
  await h.submit(); h.render()
  assert.deepEqual(h.alerts(), [en.accountImportTooLarge])
  h.paste('     ')
  await h.submit(); h.render()
  assert.deepEqual(h.alerts(), [en.accountImportInvalid])
  assert.deepEqual(h.calls, [])
  h.paste('{}' + ' '.repeat(ACCOUNT_IMPORT_MAX_BYTES - 2))
  await h.submit(); h.render()
  assert.equal(h.calls.length, 1)
  assert.deepEqual(h.alerts(), [])
})

test('local import errors are translated without echoing the path or server details', async () => {
  const codes = ['import-local-missing', 'import-local-unreadable', 'import-invalid', 'import-unsupported', 'import-busy', '__proto__']
  const expected = [en.accountImportLocalMissing, en.accountImportLocalUnreadable, en.accountImportInvalid, en.accountImportUnsupported, en.accountImportBusy, en.accountImportFailed]
  const h = harness({ respond: () => codes.length
    ? { ok: false, error: { code: codes.shift(), message: 'synthetic-only-server-detail' } }
    : success() })
  h.openImport()
  for (const error of expected) {
    await h.importLocal(); h.render()
    assert.deepEqual(h.alerts(), [error])
    assert.equal(h.button('accountImportCodex').props.disabled, false)
    assert.doesNotMatch(h.visible(), /synthetic-only|__proto__/)
  }
  await h.importLocal(); h.render()
  assert.equal(h.calls.length, expected.length + 1)
  assert.deepEqual(h.updates, [signedIn, 'account-changed', 'quota-refresh'])
})

test('Cockpit format errors and malformed counts do not show private data or change the account', async () => {
  const h = harness({ respond: (_endpoint, { text }) => text === fixture
    ? success({ imported: 'synthetic-only-count' })
    : { ok: false, error: { code: 'import-invalid', message: 'synthetic-only-error' } } })
  h.openImport(); h.toggleCockpit()
  h.paste('not valid JSON'); await h.submit(); h.render()
  assert.deepEqual(h.alerts(), [en.accountImportInvalid])
  h.paste(fixture); await h.submit(); h.render()
  assert.equal(h.calls.length, 2)
  assert.deepEqual(h.alerts(), [en.accountImportFailed])
  assert.deepEqual(h.updates, [])
  assert.doesNotMatch(h.visible(), /synthetic-only/)
})

test('secondary account actions use text buttons instead of filled buttons', () => {
  const h = harness({ account: passiveAccount })
  assert.equal(h.button('signOutAll'), undefined)
  assert.ok(h.textButton('signOutAll'))
  assert.equal(h.button('removeAccount'), undefined)
  assert.ok(h.textButton('removeAccount'))
  h.textButton('removeAccount').props.onClick(); h.render()
  assert.ok(h.textButton('removeConfirm'))
  assert.ok(h.textButton('removeCancel'))
})
