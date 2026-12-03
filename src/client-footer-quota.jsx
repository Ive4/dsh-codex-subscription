import { useEffect, useId, useSyncExternalStore } from 'react'
import { Hint, SettingsLabel } from './client-hint.jsx'
import { quotaWarning } from './capability-settings.js'
import { Switch } from './client-primitives.jsx'
import { recoveryCall } from './client-recovery.js'
import { QUICK_QUOTA_REFRESH_EVENT, fill, maskEmail, percent, useAccountStatusSnapshot, usePreferenceSnapshot } from './client-shared.js'
import { selectFooterQuotaWindows } from './sidebar-quota.js'
import { createUsageController } from './usage-controller.js'

const accountsOf = snapshot => Array.isArray(snapshot?.account?.accounts) ? snapshot.account.accounts : []
const accountLabel = (account, index, t) => {
  const name = account.label || fill(t('footerQuotaAccountNumber'), { number: index + 1 })
  const masked = account.email ? maskEmail(account.email) : ''
  return masked ? name + ' · ' + masked : name
}

export function createFooterQuotaController(rpc, preference, accountStatus) {
  const visible = () => document.visibilityState !== 'hidden'
  const source = () => preference.getSnapshot().footerQuotaAccount
  const rosterKey = () => JSON.stringify(accountsOf(accountStatus.getSnapshot()).map(account => [account.id, account.active === true]))
  const controller = createUsageController({
    visible,
    request: async force => {
      const result = await recoveryCall(rpc, 'usage/footer', { account: source(), force })
      return result?.accountId ? { ...result.usage, accountId: result.accountId } : undefined
    },
    listen: ({ invalidate, wake }) => {
      let previousSource = source()
      let previousRoster = rosterKey()
      const unsubscribePreference = preference.subscribe(() => {
        const next = source()
        if (next === previousSource) return
        previousSource = next
        invalidate()
      })
      const unsubscribeAccount = accountStatus.subscribe(() => {
        const next = rosterKey()
        if (next === previousRoster) return
        previousRoster = next
        invalidate()
      })
      const refresh = () => { if (visible()) void controller.refresh().catch(() => {}) }
      const refreshFromUsageDetails = () => { if (visible()) void controller.refresh(true).catch(() => {}) }
      window.addEventListener(QUICK_QUOTA_REFRESH_EVENT, refresh)
      window.addEventListener('codex-subscription:usage-loaded', refreshFromUsageDetails)
      document.addEventListener('visibilitychange', wake)
      return () => {
        unsubscribePreference()
        unsubscribeAccount()
        window.removeEventListener(QUICK_QUOTA_REFRESH_EVENT, refresh)
        window.removeEventListener('codex-subscription:usage-loaded', refreshFromUsageDetails)
        document.removeEventListener('visibilitychange', wake)
      }
    },
  })
  return controller
}

export function CodexFooterQuota({ preference, accountStatus, footerQuota, t }) {
  const settings = usePreferenceSnapshot(preference)
  const accountSnapshot = useAccountStatusSnapshot(accountStatus)
  const { usage, error, now } = useSyncExternalStore(footerQuota.subscribe, footerQuota.getSnapshot)
  const enabled = settings.status === 'ready' && settings.footerQuotaVisible
  useEffect(() => enabled ? footerQuota.retain() : undefined, [enabled, footerQuota])
  if (!enabled || !usage?.accountId || error !== undefined) return null
  const windows = selectFooterQuotaWindows(usage)
  if (!windows.length) return null
  const warning = quotaWarning({ fetchedAt: usage.fetchedAt, rateLimits: [{ id: 'codex', windows }] }, settings.quotaAlerts, now, settings)
  const readouts = windows.map(window => ({ ...window, value: percent(window.remainingPercent) + '%' }))
  const accounts = accountsOf(accountSnapshot)
  const index = accounts.findIndex(account => account.id === usage.accountId)
  const account = index >= 0 ? accountLabel(accounts[index], index, t) : undefined
  const title = [t('quotaDetails'), account, ...readouts.map(({ labelKey, value }) => t(labelKey) + ' ' + value), warning && t('quotaThresholdReached')].filter(Boolean).join(' · ')
  return <span className="codexFooterQuota" title={title} role="group" aria-label={title} data-warning={!!warning || undefined}>
    <span aria-hidden="true">{readouts.map(({ shortLabel, value }) => shortLabel + ' ' + value).join(' · ')}</span>
  </span>
}

export function FooterQuotaPreference({ preference, snapshot, accountSnapshot, t }) {
  const id = useId()
  const accounts = accountsOf(accountSnapshot)
  const { footerQuotaVisible: show, footerQuotaAccount: source } = snapshot
  const disabled = snapshot.status !== 'ready' || snapshot.writable !== true || snapshot.saving
  const pinned = source !== 'current' && source !== 'first'
  const missing = pinned && !accounts.some(account => account.id === source)
  return <>
    <div className="codexSubscriptionPreference">
      <div className="codexSubscriptionPreferenceCopy">
        <SettingsLabel>{t('footerQuotaVisible')}</SettingsLabel>
        <Hint>{t('footerQuotaVisibleHint')}</Hint>
      </div>
      <Switch label={t('footerQuotaVisible')} checked={show} disabled={disabled} onChange={next => { void preference.set({ footerQuotaVisible: next }) }} />
    </div>
    {show ? <div className="codexSubscriptionPreference">
      <div className="codexSubscriptionPreferenceCopy">
        <SettingsLabel as="label" htmlFor={id}>{t('footerQuotaAccount')}</SettingsLabel>
        <span id={id + '-hint'} className="codexSubscriptionPreferenceHint">{t('footerQuotaAccountHint')}</span>
      </div>
      <select id={id} className="codexFooterQuotaSelect" aria-describedby={id + '-hint'} value={source} disabled={disabled}
        onChange={event => { void preference.set({ footerQuotaAccount: event.target.value }) }}>
        <option value="current">{t('connectorAccountFollow')}</option>
        <option value="first">{t('footerQuotaQueueFirst')}</option>
        {missing ? <option value={source} disabled>{t(accountSnapshot?.status === 'ready' ? 'footerQuotaAccountMissing' : 'connectorAccountSaved')}</option> : null}
        {accounts.map((account, index) => {
          const name = accountLabel(account, index, t)
          const label = fill(t('connectorAccountOrdinal'), { label: name, number: index + 1 })
          return <option key={account.id} value={account.id}>{account.active ? fill(t('connectorAccountActiveOption'), { label }) : label}</option>
        })}
      </select>
    </div> : null}
  </>
}
