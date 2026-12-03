import test from 'node:test'
import assert from 'node:assert/strict'
import { selectFooterQuotaWindows } from '../src/sidebar-quota.js'

const window = (windowSeconds, remainingPercent) => ({ windowSeconds, remainingPercent })
const bucket = (id, ...windows) => ({ id, windows })

test('footer shows five-hour and weekly remaining quota in order, even at zero', () => {
  assert.deepEqual(selectFooterQuotaWindows({ rateLimits: [
    bucket('codex-spark', window(18_000, 99), window(604_800, 95)),
    bucket('codex', window(604_800, 42.5), window(86_400, 90), window(18_000, 0)),
  ] }).map(({ shortLabel, remainingPercent }) => [shortLabel, remainingPercent]), [['5H', 0], ['W', 42.5]])
})

test('footer omits unavailable windows instead of substituting another window or a special model bucket', () => {
  assert.deepEqual(selectFooterQuotaWindows(undefined), [])
  assert.deepEqual(selectFooterQuotaWindows({ rateLimits: [
    bucket('gpt-reserve', window(18_000, 100)),
    bucket('codex', window(18_000, null), window(86_400, 93), window(604_800, 81)),
  ] }).map(({ shortLabel, remainingPercent }) => [shortLabel, remainingPercent]), [['W', 81]])
})
