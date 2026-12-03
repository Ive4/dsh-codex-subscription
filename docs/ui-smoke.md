# UI smoke tests on official DSH

Install the candidate package in official DSH Desktop for UI and slot changes. Record checks performed with `dsh web` as Web checks. Verify Desktop-specific interactions in Desktop.

## Checks

| Area | What to verify |
| --- | --- |
| Startup and settings | Check host and plugin versions. Open each settings tab and check the affected languages for missing translations, overflow and incorrect state. Verify saved changes after restarting. |
| Sign-in and quota | Expired sign-in offers sign-in again on the saved account. A failed refresh offers retry guidance. Stale quota is marked as the last known reading even with forecasting off. A successful refresh restores the current state. Record any simulated responses. |
| Add account details | In Desktop, compare the inline disclosure with conversation statistics. At normal and narrow settings widths, verify the rows wrap in a long-label locale and the chevron and keyboard focus remain visible. With and without a saved account, expand and collapse from the same row; try browser and device-code sign-in and cancel back to the account list. Verify that opening Import alone does not load accounts, and that the local Codex action works with a file-backed CLI login or shows a clear missing-file error. Open the Cockpit text area, paste a test export, and verify that nothing is sent until submit. Check progress, clear-on-submit, retry, and counts after success. |
| Model picker | Preserve the active picker and verify that no model-specific quota readout appears beside it. On hosts with model-menu extension slots, check additive speed/detail rows, the existing Agent Teams control, and the fast-mode inline lightning icon. A third-party label must take precedence. Keep speed/detail usable in subscription settings even when the third-party menu does not render the extension. Compare extension on/off without changing third-party preferences. Legacy hosts retain the replacement fallback and Auto yielding. |
| Conversation footer quota | With both windows available, check `5H 80% · W 62%` (example values). With weekly data only, check just `W 62%`; with five-hour data only, check just `5H 80%`. Omit unavailable windows without a placeholder and hide the readout when neither has a value. Verify enabled threshold alerts appear in the footer for fresh data and that turning off the readout hides the alerts. |
| Account quota forecast | Toggle **Quota runway forecast (Beta)** in quota settings. With enough local usage history, verify it adds an estimate to the account usage details, not the footer or composer. Turning it off should remove the forecast without hiding measured quota. |
| Composer | Check the voice button on an empty composer. For prediction changes, verify supported models, standard and custom composers, Tab insertion and reappearance after clearing an unsent draft. Tab should retain its normal behavior during IME input and when the suggestion is hidden. |
| Images and sketch | Check image navigation, pin persistence after reopening and the explicit add-to-composer action. See [sketch testing](sketch-maintenance.md). |
| Logs | Check load failures, plugin exceptions and mismatched slot names. Redact account and credential data. |

Verify affected model responses, audio capture and playback, or account validity through the corresponding live operation.

## Offline slot checks

`tests/ui-smoke-contract.test.mjs` compares source registrations with the slot definitions in `tests/fixtures/dsh-slots-<version>.json`. If the host adds or renames a slot, regenerate the snapshot with the target host packages and review the diff.

```sh
node scripts/refresh-slot-snapshot.mjs --modules <dir>/node_modules --dsh-version <version>
node --test tests/ui-smoke-contract.test.mjs
```

The [composer prediction fixture](../tests/browser/build-prediction-fixture.mjs) checks display, editor replacement and Tab behavior. Check live prediction requests and official Desktop behavior separately.

## Retired Web smoke script

`scripts/ui-smoke.mjs` prints migration guidance and exits with code **2**. Use the current checks above. The retired runner relied on `.codexModelSelectTrigger`, copied test credentials and could write settings to the host provided through `--url`.

When automating checks, record the host version, candidate commit and test profile. Use the host's supported picker and settings contracts. Report the surfaces actually exercised.
