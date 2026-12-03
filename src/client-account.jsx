import { Hint } from './client-hint.jsx'
import { useEffect, useId, useRef, useState } from 'react'
import { Button, Input } from './client-primitives.jsx'
import { readLoginProgress } from './login-progress.js'
import { CHANNEL, unwrap, fill, accountStatusErrorText, maskEmail, notifyQuickQuota, accessFailureText } from './client-shared.js'
import { isAccessFailureMessage, SIGN_IN_RENEW } from './http-failure.js'
import { recoveryCall } from './client-recovery.js'
import { AccountQuota, useAccountQuotas } from './client-account-quota.jsx'
import { ACCOUNT_IMPORT_MAX_BYTES } from './account-import-contract.js'
const IMPORT_FAILURES = new Map([
  ['import-invalid', 'accountImportInvalid'], ['import-too-large', 'accountImportTooLarge'],
  ['import-unsupported', 'accountImportUnsupported'], ['import-busy', 'accountImportBusy'],
  ['import-local-missing', 'accountImportLocalMissing'], ['import-local-unreadable', 'accountImportLocalUnreadable'],
])
const LOGIN_FAILURES = ['account-claim', 'network', 'token-exchange', 'callback', 'account-mismatch']
const browserLoginAddress = flow => ['waiting_browser', 'waiting_input'].includes(flow?.phase) ? flow.authUrl : undefined
export function AccountEmail({ candidate, fallback, t, emailVisible, onClick }) {
  if (typeof candidate?.email !== 'string' || candidate.email.length === 0) {
    return <span title={t('emailUnavailable')}>{fallback ?? candidate?.label ?? t('emailUnavailable')}</span>
  }
  return <button
    type="button"
    className="codexSubscriptionEmail"
    aria-label={t(emailVisible ? 'hideEmail' : 'showEmail')}
    aria-pressed={emailVisible}
    onClick={onClick}
  >{emailVisible ? candidate.email : maskEmail(candidate.email)}</button>
}

const signedInIds = account => account?.authenticated === true ? (account.accounts ?? []).map(candidate => candidate.id).filter(id => typeof id === 'string') : []

export function AccountCard({ rpc, t, account, setAccount, onSignedOut, active = true, revision }) {
  const [flow, setFlow] = useState()
  const flowGeneration = useRef(0)
  const [loginAddressCopy, setLoginAddressCopy] = useState()
  const [manualCode, setManualCode] = useState('')
  const [adding, setAdding] = useState(false)
  const [addMethod, setAddMethod] = useState('signin')
  const [cockpitOpen, setCockpitOpen] = useState(false)
  const addId = useId()
  const addTrigger = useRef(null)
  const restoreAddFocus = useRef(false)
  const [renewId, setRenewId] = useState()
  const accountFlow = adding || renewId !== undefined
  const [removeId, setRemoveId] = useState()
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [emailVisible, setEmailVisible] = useState(false)
  const accounts = account?.accounts ?? []
  const accountVisibilityKey = `${account?.authenticated === true ? 'signed-in' : 'signed-out'}:${accounts.map(candidate => `${candidate.id ?? ''}:${candidate.active === true}:${candidate.email ?? ''}`).join('|')}`
  const [emailVisibilityKey, setEmailVisibilityKey] = useState(accountVisibilityKey)
  const [working, setBusy] = useState(false)
  const [error, setError] = useState()
  const cockpitText = useRef(null)
  const importInFlight = useRef(false)
  const [importResult, setImportResult] = useState()
  const importing = importResult?.status === 'pending'
  const busy = working || importing
  const quotas = useAccountQuotas(rpc, signedInIds(account), active, revision)
  const call = (endpoint, payload = {}) => recoveryCall(rpc, endpoint, payload)

  useEffect(() => {
    if (adding || busy || !restoreAddFocus.current) return
    restoreAddFocus.current = false
    if (active) addTrigger.current?.focus()
  }, [active, adding, busy])

  useEffect(() => {
    if (emailVisibilityKey === accountVisibilityKey) return
    setEmailVisible(false)
    setEmailVisibilityKey(accountVisibilityKey)
  }, [accountVisibilityKey, emailVisibilityKey])

  useEffect(() => {
    if (busy || flow?.id === undefined || ['failed', 'cancelled'].includes(flow.phase)) return undefined
    let live = true
    let reading = false
    const generation = flowGeneration.current
    const timer = window.setInterval(() => {
      if (reading) return
      reading = true
      const read = accountFlow
        ? call('login/status', { id: flow.id }).then(async nextFlow => ({
            flow: nextFlow,
            account: nextFlow.phase === 'authenticated' ? await call('status') : undefined,
          }))
        : readLoginProgress({
            flow,
            readFlow: () => call('login/status', { id: flow.id }),
            readAccount: () => call('status'),
          })
      void read.then(next => {
        if (!live || generation !== flowGeneration.current) return
        setFlow(next.flow)
        setError(undefined)
        if (next.account !== undefined) {
          setAccount(next.account)
          onSignedOut()
          setAdding(false)
          setRenewId(undefined)
          setEmailVisible(false)
          setFlow(undefined)
          notifyQuickQuota()
        }
      }).catch(() => { if (live && generation === flowGeneration.current) setError(t('failed')) })
        .finally(() => { reading = false })
    }, 800)
    return () => { live = false; window.clearInterval(timer) }
  }, [flow?.id, flow?.phase, accountFlow, busy])

  const copyLoginAddress = async current => {
    const address = browserLoginAddress(current)
    if (!address) return
    const generation = flowGeneration.current
    let copied
    try {
      await navigator.clipboard.writeText(address)
      copied = true
    } catch { copied = false }
    if (generation === flowGeneration.current) setLoginAddressCopy(copied)
  }
  const begin = (method, { copyAddress = false, ...target } = {}) => {
    flowGeneration.current += 1
    setFlow(undefined); setBusy(true); setError(undefined)
    setLoginAddressCopy(undefined)
    const accountTarget = adding && target.renewId === undefined ? { label: `Account ${accounts.length + 1}` } : target
    void call('login/start', { method, openExternal: !copyAddress, ...accountTarget }).then(next => {
      setFlow(next)
      if (copyAddress) void copyLoginAddress(next)
    })
      .catch(() => setError(t('failed'))).finally(() => setBusy(false))
  }
  const cancel = () => {
    if (flow?.id === undefined) return
    flowGeneration.current += 1
    setBusy(true); setError(undefined)
    void call('login/cancel', { id: flow.id }).then(next => {
      setFlow(accountFlow ? undefined : next)
      if (accountFlow) {
        if (adding) restoreAddFocus.current = true
        setAdding(false); setRenewId(undefined)
        return undefined
      }
      return call('status').then(account => {
        if (account.authenticated === true) {
          setAccount(account)
          setFlow({ ...next, phase: 'authenticated', authenticated: true })
          setError(undefined)
          notifyQuickQuota()
        }
      })
    }).catch(() => setError(t('failed'))).finally(() => setBusy(false))
  }
  const submit = event => {
    event.preventDefault()
    if (flow?.id === undefined || manualCode.trim() === '') return
    setBusy(true)
    void call('login/submit', { id: flow.id, value: manualCode.trim() }).then(next => {
      setManualCode(''); setFlow(next)
    }).catch(() => setError(t('failed'))).finally(() => setBusy(false))
  }
  const logout = () => {
    setConfirmSignOut(false)
    setBusy(true); setError(undefined)
    void call('logout').then(next => {
      setAccount(next); setFlow(undefined); setImportResult(undefined); onSignedOut(); notifyQuickQuota()
    }).catch(() => setError(t('failed'))).finally(() => setBusy(false))
  }
  const selectAccount = id => {
    setBusy(true); setError(undefined)
    void call('account/select', { id }).then(next => {
      setAccount(next); setImportResult(undefined); onSignedOut(); notifyQuickQuota()
    }).catch(() => setError(t('failed'))).finally(() => setBusy(false))
  }
  const removeAccount = id => {
    if (removeId !== id) { setRemoveId(id); return }
    setBusy(true); setError(undefined)
    void call('account/remove', { id }).then(next => {
      setAccount(next); setRemoveId(undefined); onSignedOut(); notifyQuickQuota()
    }).catch(() => setError(t('failed'))).finally(() => setBusy(false))
  }
  const openAdd = () => {
    setFlow(undefined); setError(undefined); setRenewId(undefined)
    setAdding(true); setAddMethod('signin'); setCockpitOpen(false); setImportResult(undefined)
  }
  const closeAdd = () => {
    setAdding(false); setRenewId(undefined); setFlow(undefined); setError(undefined); setImportResult(undefined)
  }
  const signedIn = account?.authenticated === true
  const accountReady = account !== undefined
  const loginVisible = flow !== undefined && !['authenticated', 'failed', 'cancelled'].includes(flow.phase)
  const accountPromptOpen = signedIn && (confirmSignOut || (removeId !== undefined && accounts.some(candidate => candidate.id === removeId)))
  const importDisabled = !active || !accountReady || !adding || addMethod !== 'import' || busy || loginVisible || accountPromptOpen
  const importAccount = async payload => {
    if (importDisabled || importInFlight.current) return
    importInFlight.current = true
    setImportResult({ status: 'pending' })
    const fail = key => setImportResult({ status: 'error', key })
    try {
      if (payload.source === 'cockpit') {
        const { text } = payload
        if (text.length > ACCOUNT_IMPORT_MAX_BYTES || new TextEncoder().encode(text).byteLength > ACCOUNT_IMPORT_MAX_BYTES) {
          return fail('accountImportTooLarge')
        }
        if (text.trim() === '') return fail('accountImportInvalid')
      }
      const { imported, skipped, activated, account: next } = await call('account/import', payload)
      if (!Number.isSafeInteger(imported) || imported < 0 || !Number.isSafeInteger(skipped) || skipped < 0 ||
          typeof activated !== 'boolean' || typeof next?.authenticated !== 'boolean') return fail('accountImportFailed')
      setFlow(undefined); setRenewId(undefined); setError(undefined)
      setAdding(false); setRemoveId(undefined); setConfirmSignOut(false)
      setAccount(next)
      if (activated) {
        setEmailVisible(false)
        onSignedOut()
        notifyQuickQuota()
      }
      setImportResult({ status: 'done', imported, skipped, activated })
    } catch (error) {
      fail(IMPORT_FAILURES.get(error?.code) ?? 'accountImportFailed')
    } finally {
      importInFlight.current = false
    }
  }

  const importLocal = () => {
    if (importDisabled || importInFlight.current) return
    setCockpitOpen(false)
    return importAccount({ source: 'codex-local' })
  }
  const importCockpit = event => {
    event.preventDefault()
    if (importDisabled || importInFlight.current || !cockpitOpen || !cockpitText.current) return
    const input = cockpitText.current
    // The export contains credentials. Keep it out of React state and clear the DOM value on submission.
    const text = input.value
    input.value = ''
    return importAccount({ source: 'cockpit', text })
  }

  const toggleEmail = () => {
    setEmailVisibilityKey(accountVisibilityKey)
    setEmailVisible(value => emailVisibilityKey === accountVisibilityKey ? !value : true)
  }
  const emailVisibleForAccount = emailVisible && emailVisibilityKey === accountVisibilityKey
  const authAddress = browserLoginAddress(flow)
  const waitingForCallback = flow?.phase === 'waiting_input'
  const loginContent = <>
    {flow?.phase === 'waiting_device' ? <div className="codexSubscriptionFlow"><p>{t('deviceHint')}</p><code className="codexSubscriptionCode">{flow.deviceCode?.userCode}</code><a href={flow.deviceCode?.verificationUri} target="_blank" rel="noreferrer">{t('openLogin')}</a><p>{t('waiting')}</p><Button type="button" variant="outline" disabled={busy} onClick={cancel}>{t('cancel')}</Button></div> : null}
    {((renewId !== undefined && busy && flow === undefined) || ['starting', 'waiting_browser', 'waiting_input'].includes(flow?.phase)) ? <form className="codexSubscriptionFlow" onSubmit={submit}>
      <p role="status">{t(renewId === undefined ? 'waiting' : 'renewAccountHint')}</p>
      <div className="codexSubscriptionActions">
        {authAddress ? <>
          <a href={authAddress} target="_blank" rel="noreferrer">{t('openLogin')}</a>
          <Button type="button" variant="outline" disabled={busy} onClick={() => copyLoginAddress(flow)}>{t('copyLoginAddress')}</Button>
        </> : null}
        {renewId === undefined ? null : <Button type="button" variant="outline" disabled={busy} onClick={() => begin('device_code', { renewId })}>{t('deviceLogin')}</Button>}
        {flow === undefined ? null : <Button type="button" variant="outline" disabled={busy} onClick={cancel}>{t('cancel')}</Button>}
      </div>
      {authAddress && loginAddressCopy === true ? <p role="status">{t('loginAddressCopied')}</p> : null}
      {authAddress && loginAddressCopy === false ? <>
        <p className="codexSubscriptionError" role="alert">{t('loginAddressCopyFailed')}</p>
        <Input className="codexSubscriptionInput" value={authAddress} readOnly aria-label={t('copyLoginAddress')} onFocus={event => event.currentTarget.select()} />
      </> : null}
      {waitingForCallback ? <>
        <label>
          <span>{t('manualCode')}</span>
          <Input className="codexSubscriptionInput" value={manualCode} onChange={event => setManualCode(event.currentTarget.value)} autoComplete="off" spellCheck={false} />
        </label>
        <div className="codexSubscriptionActions"><Button type="submit" variant="primary" disabled={busy || manualCode.trim() === ''}>{t('submit')}</Button></div>
      </> : null}
    </form> : null}
    {flow?.phase === 'failed' || error !== undefined ? <p className="codexSubscriptionError" role="alert">{error ?? (isAccessFailureMessage(flow?.error) ? accessFailureText(flow.error, t) : LOGIN_FAILURES.includes(flow?.failure) ? t(`failed_${flow.failure.replace('-', '_')}`) : t('failed'))}</p> : null}
  </>
  return <div className="codexSubscriptionCard">
    <div className="codexSubscriptionAccountRow">
      <div className="codexSubscriptionStatus" role="status">{accountReady ? signedIn ? t('savedAccounts') : t('disconnected') : t('accountLoading')}</div>
      {signedIn ? <div className="codexSubscriptionActions">
        {confirmSignOut ? <>
          <button type="button" className="codexSubscriptionTextButton" data-tone="danger" disabled={busy} onClick={logout}>{t('signOutConfirm')}</button>
          <button type="button" className="codexSubscriptionTextButton" onClick={() => setConfirmSignOut(false)}>{t('removeCancel')}</button>
        </> : <button type="button" className="codexSubscriptionTextButton" disabled={busy || loginVisible} onClick={() => setConfirmSignOut(true)}>{t(accounts.length > 1 ? 'signOutAll' : 'logout')}</button>}
      </div> : null}
    </div>
    {signedIn && accounts.length > 0 ? <div className="codexSubscriptionAccounts">
      {accounts.map(candidate => {
        const entry = quotas.entries[candidate.id]
        const disabled = busy || loginVisible
        return <div key={candidate.id}>
          <div className="codexSubscriptionAccount" data-active={candidate.active}>
            <div className="codexSubscriptionAccountMain">
              <AccountEmail candidate={candidate} fallback={candidate.label} t={t} emailVisible={emailVisibleForAccount} onClick={toggleEmail} />
              <AccountQuota entry={entry} loading={quotas.busy} showQuota={accounts.length > 1} t={t} />
            </div>
            <div className="codexSubscriptionActions">
              {entry?.error === SIGN_IN_RENEW ? <Button type="button" variant="outline" disabled={disabled} onClick={() => {
                setAdding(false)
                setRenewId(candidate.id)
                begin('browser', { renewId: candidate.id })
              }}>{t('renewAccount')}</Button> : null}
              {candidate.active ? null : <Button type="button" variant="outline" disabled={disabled} onClick={() => selectAccount(candidate.id)}>{t('switchAccount')}</Button>}
              {accounts.length > 1 && removeId !== candidate.id ? <button type="button" className="codexSubscriptionTextButton" disabled={disabled} onClick={() => removeAccount(candidate.id)}>{t('removeAccount')}</button> : null}
              {removeId === candidate.id ? <>
                <button type="button" className="codexSubscriptionTextButton" data-tone="danger" disabled={busy} onClick={() => removeAccount(candidate.id)}>{t('removeConfirm')}</button>
                <button type="button" className="codexSubscriptionTextButton" onClick={() => setRemoveId(undefined)}>{t('removeCancel')}</button>
              </> : null}
            </div>
          </div>
          {renewId === candidate.id ? loginContent : null}
        </div>
      })}
    </div> : null}
    {accountReady ? <div className="codexSubscriptionAddAccount">
      <button type="button" className="codexSubscriptionAddToggle" ref={addTrigger} id={`${addId}-title`}
        aria-expanded={adding} aria-controls={addId} disabled={busy || loginVisible} onClick={adding ? closeAdd : openAdd}>{t('addAccount')}</button>
      <section id={addId} aria-labelledby={`${addId}-title`} hidden={!adding}>
        {adding ? <div className="codexSubscriptionSettingsDisclosureBody codexSubscriptionAddBody">
          {loginVisible ? null : <>
            <div className="codexSubscriptionQuotaModes" role="radiogroup" aria-label={t('addAccount')}>
              <label className="codexSubscriptionQuotaMode"><input type="radio" name={`${addId}-method`} checked={addMethod === 'signin'} disabled={busy} onChange={() => setAddMethod('signin')} /><span>{t('accountMethodSignIn')}</span></label>
              <label className="codexSubscriptionQuotaMode"><input type="radio" name={`${addId}-method`} checked={addMethod === 'import'} disabled={busy} onChange={() => setAddMethod('import')} /><span>{t('accountMethodImport')}</span></label>
            </div>
            {addMethod === 'signin' ? <div className="codexSubscriptionPreference" role="group" aria-labelledby={`${addId}-signin`}>
              <span className="codexSubscriptionPreferenceLabel" id={`${addId}-signin`}>{t('accountSignInMethods')}</span>
              <div className="codexSubscriptionActions codexSubscriptionAddActions">
                <Button type="button" variant="primary" disabled={busy} onClick={() => begin('browser')}>{t('browserLogin')}</Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => begin('device_code')}>{t('deviceLogin')}</Button>
              </div>
            </div> : <>
              <div className="codexSubscriptionPreference" role="group" aria-labelledby={`${addId}-import`}>
                <span className="codexSubscriptionPreferenceLabel" id={`${addId}-import`}>{t('accountImportSource')}</span>
                <div className="codexSubscriptionActions codexSubscriptionAddActions">
                  <Button type="button" variant="outline" disabled={importDisabled} onClick={importLocal}>{t('accountImportCodex')}</Button>
                  <Button type="button" variant="ghost" disabled={importDisabled} aria-expanded={cockpitOpen} aria-controls={`${addId}-cockpit`} onClick={() => {
                    setCockpitOpen(!cockpitOpen); setImportResult(undefined)
                  }}>{t('accountImportCockpit')}</Button>
                </div>
              </div>
              <div id={`${addId}-cockpit`} hidden={!cockpitOpen}>
                {cockpitOpen && active ? <form className="codexSubscriptionImportForm" onSubmit={importCockpit}>
                  <label htmlFor={`${addId}-json`}>{t('accountImportPaste')}</label>
                  <textarea id={`${addId}-json`} ref={cockpitText} rows={4} spellCheck={false} autoComplete="off" autoCapitalize="none" required disabled={importDisabled} />
                  <Button type="submit" variant="primary" disabled={importDisabled}>{t('accountImportSubmit')}</Button>
                </form> : null}
              </div>
              {importing ? <p role="status">{t('accountImportPending')}</p> : null}
              {importResult?.status === 'error' ? <p className="codexSubscriptionError" role="alert">{t(importResult.key)}</p> : null}
            </>}
          </>}
          {loginContent}
        </div> : null}
      </section>
    </div> : null}
    {!adding && renewId === undefined ? loginContent : null}
    {importResult?.status === 'done' ? <div role="status">
      {fill(t('accountImportSummary'), { imported: importResult.imported, skipped: importResult.skipped })}
      {importResult.activated ? ' ' + t('accountImportActivated') : null}
    </div> : null}
  </div>
}

export function AccountFailureCard({ accountStatus, snapshot, t, rpc, onRecovered }) {
  const retrying = snapshot.retrying === true
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const clear = async () => {
    if (!confirm) { setConfirm(true); return }
    setBusy(true); setFailed(false)
    try { const next = await recoveryCall(rpc, 'logout'); accountStatus.acceptAccount(next); onRecovered(); notifyQuickQuota() }
    catch { setFailed(true) }
    finally { setBusy(false); setConfirm(false) }
  }
  return <div className="codexSubscriptionCard codexSubscriptionRecover" role="alert">
    <p className="codexSubscriptionError">{retrying ? t('accountRetrying') : accountStatusErrorText(snapshot.error, t)}</p>
    <div className="codexSubscriptionActions"><Button type="button" variant="outline" disabled={retrying || busy} aria-busy={retrying} onClick={() => { void accountStatus.retry() }}>{retrying ? t('accountRetrying') : t('accountRetry')}</Button>
    <Button type="button" variant="outline" disabled={busy || retrying} onClick={() => void clear()}>{busy ? t('accountRetrying') : t(confirm ? 'recoveryClearConfirm' : 'recoveryClear')}</Button>{confirm ? <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>{t('cancel')}</Button> : null}</div>
    <Hint t={t} as="p">{t(confirm ? 'recoveryClearHint' : 'recoveryHint')}</Hint>
    {failed ? <p className="codexSubscriptionError">{t('recoveryFailed')}</p> : null}
  </div>
}
