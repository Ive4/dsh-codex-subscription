# User guide

[Back to README](../README.en.md) · [简体中文](GUIDE.zh-CN.md)

## Find what you need

| I want to… | Where to start |
| --- | --- |
| Install, sign in again or diagnose an account error | [Install](../README.en.md#install) · [Sign-in and quota status](#sign-in-and-quota-status) |
| Show remaining quota or use a reset | [Conversation footer quota](#composer-quota) · [Quota reset](#quota-reset) |
| Pick a search source or use a connected app | [Web search](#web-search) · [ChatGPT connectors](#connectors) |
| Set an OpenAI proxy or switch the main conversation runtime | [Network settings](#network-settings) |
| Change response speed or use Tab to fill a draft | [Codex speed](#codex-speed) · [Input predictions](#predictions) |
| Edit an image or draw on the canvas | [Images](#images) · [Sketch canvas](#sketch) |
| Pair a phone or start a voice conversation | [Phone remote control](#phone) · [Voice conversations](#voice) |
| Choose how long conversations are compacted | [Context compaction](#context-compaction) |

## Feature details

<a id="network-settings"></a>

### Network settings

Open **Settings → Codex Subscription → Network**. **OpenAI proxy** defaults to `http://127.0.0.1:7890` and starts off. Turn it on to give that address priority for OpenAI and ChatGPT requests. The proxy must be reachable from the machine running DSH. Turning it off keeps the address and returns to the environment or system proxy settings. You can edit the HTTP or HTTPS address whether the proxy is on or off. Click **Save** next to the address to apply the change without toggling the proxy.

**Main conversation mode** applies to the next main conversation request that uses a Codex subscription model.

- **DSH (default)** uses DSH tools and approvals.
- **Codex CLI** runs the turn through `codex exec`.
- **Codex App Server** streams the turn through a local App Server using standard input and output.

Switching to a Codex mode checks the local runtime without prompting for sign-in and shows its version and any models it reports. Prepare the runtime under **Web & tools → Subtasks** if it is unavailable. When you send a message, both modes still use the ChatGPT account selected in the plugin. DSH keeps conversation history and supplies the text and images for each turn. Codex uses its own tools within the current workspace sandbox and declines escalation requests. The subtask backend has its own setting.

### Add instructions while a task is running

Use DSH’s native message queue: messages sent during generation can wait for the next turn. Where the host offers interjection, its shortcut delivers queued input at the next step of the current turn. This does not immediately rewrite a response already being generated.

<a id="voice"></a>

### Voice conversations (Beta)

Enable voice conversations, then use the voice button while the composer is empty. You can speak while the assistant is talking. The voice conversation can change direction while the DSH task keeps running.

When DSH needs you to choose or confirm, use the question card in the chat. Spoken numbers or labels do not submit a choice. If DSH replaces the composer with the question card, you can resume voice in the same chat after answering. Free-text questions can still be answered aloud.

On Desktop, DSH posts background results in chat while the voice conversation continues. Ask about the result whenever you want to discuss it.

Choosing a voice or changing the answer language plays a sample in that language. “Same as you speak” uses an English preview while the conversation still follows your spoken language. Voices without a sample are marked unavailable.

### GPT-Reserve (Experimental)

When the account’s official catalog advertises `gpt-reserve`, it appears at the end of the model picker as an experimental option. Availability and billing are determined by the service; a successful response does not confirm use of a separate reserve allowance. Even when ordinary Codex usage reaches 100%, the service may list `gpt-reserve` in the model catalog without returning a separate Reserve quota bucket. In that case, Reserve quota is unknown; ordinary Codex quota is not a substitute. An “allowed” response does not prove that a request was charged to Reserve.

### GPT-6 Sol / Luna

GPT-6 Sol and GPT-6 Luna are listed in [OpenAI's Codex model guidance](https://learn.chatgpt.com/docs/models). The plugin reads available models and reasoning levels from the current account's Codex catalog, so no model ID needs to be added manually; models do not appear before the account gets access. Sol suits complex coding, while Luna suits focused, high-volume tasks. Their extended context limits and Fast availability follow the account catalog. Models marked for retirement in the catalog show their retirement date next to the model name; your selection is never switched automatically.

### GPT-6 Astra context

**Model-aware context** follows the model directory. Refreshes do not overwrite an unsaved draft.

When the official model catalog exposes GPT-6 Astra, Standard preserves the catalog window, Extended uses 872000 tokens, and Custom accepts 128000–872000 tokens (initially 272000). This limit follows the [official Codex model catalog](https://github.com/openai/codex/blob/6af345407d9c2a568da9d01b6c4b81a9e61495c0/codex-rs/models-manager/models.json#L33-L34), not the API model's total context capacity. These settings only adjust DSH's local context budget; they do not grant model access or guarantee an account's server-side capacity. Actual availability remains subject to the service.

### Default model

Choose the model a new conversation opens with under **Settings → Codex subscription → Models → Default model**. It writes DSH's own default-model setting, the same one a model switch inside a chat writes: every conversation created afterwards uses it, and switching to another model in a chat (including a non-subscription one) is reflected here as **Follow DSH default**.

Choose **Restore DSH default** in the menu to clear the saved selection in this profile and use its inherited default. Existing conversations are unchanged; this does not recover a personal selection that was previously overwritten. Restoration remains available without a model catalog when the native DSH configuration editor supports it; unsupported hosts disable the action.

<a id="sign-in-and-quota-status"></a>

### Sign-in and quota status

Under **Settings → Codex Subscription → Start**, expand **Add account** and choose **Sign in**. Use **Browser sign-in** or **Device-code sign-in**. While waiting, you can copy the browser link or cancel sign-in from the same section. Before starting, select **Add account** again to collapse it.

Under **Add account → Import**, select **Import from local Codex** to read the Codex CLI credentials on the machine running DSH. The host reads only `CODEX_HOME/auth.json` when an absolute `CODEX_HOME` is set, or `~/.codex/auth.json` when unset. It does not scan for files or read the system keychain. If no file is available, use the plugin's sign-in or the Cockpit import.

For **Cockpit Tools JSON**, paste the **Codex → Export → Cockpit Tools JSON** account export (not a settings backup) and select **Import accounts**. The textbox clears on submission; paste again if you need to retry.

Only ChatGPT OAuth accounts with refresh tokens are supported. Keep credentials private. The plugin validates up to 1 MiB and 100 accounts and saves them through the DSH credential service. Invalid batches are not saved; duplicates are skipped without replacing existing credentials. The first new account becomes active only when no accounts were saved. Import checks the format, not whether OpenAI still accepts the credentials. If needed, use **Sign in again**.

Automatic account switching is **off by default**. With multiple ChatGPT accounts saved, enable **Switch accounts on failure** to recover after quota exhaustion or repeated capacity errors. It changes the active account for future requests in all conversations while ongoing requests can finish. Each step has at most three recovery retries, including at most one retry on the same account; exhausted recovery ends with the original error.

| What you see in **Settings → Codex → Start** | What to do |
| --- | --- |
| **Not signed in** | Use the browser or device-code sign-in. |
| **Sign-in expired** | Use **Sign in again** on that saved account. |
| **Could not verify sign-in** or quota could not be updated | The check did not finish successfully. Try **Refresh** under **Subscription quota** after checking your connection. |
| A quota percentage with an earlier fetch time | The value is from the last successful read. Refresh before relying on it, especially after the reset time. |

<a id="composer-quota"></a>

### Conversation footer quota

On DSH versions with a conversation statistics footer, the selected account’s remaining Codex quota appears to the left of the statistics as `5H 80% · W 62%`. If only weekly data is available, the readout shows just `W 62%`; if only five-hour data is available, it shows just `5H 80%`. Missing windows have no placeholder. If neither window has data, the readout is hidden.

Under **Settings → Codex Subscription → Start → Quota display and alerts**, you can hide the footer readout or choose the current account, a specific account, or the first in the queue. If the selected account signs out, the display falls back to the first available account without changing which account is used for requests. When the readout is on, enabled quota alerts appear in the footer and use fresh data only.

The model picker no longer shows a separate model-specific quota. Spark keeps its independent quota; account usage details show only the quota groups and limits the service reports.

Turn on **Quota runway forecast (Beta)** in the same settings card to see an estimate in the account usage details. It uses locally stored quota readings from the past two hours, including unchanged readings. The estimate is not a guarantee of how long your quota will last.

<a id="web-search"></a>

### Web search

Under **Settings → Codex → Web & tools**, **Search source** finds pages and **Webpage reading source** opens a URL to retrieve its content. The two settings are independent.

On hosts that expose the shared provider settings, the search control edits the same search selection as **Plugins → Web search and fetch**. Webpage reading is independent of search. Search mode and domain filters apply to Codex subscription searches.

- **Auto** prefers subscription search for Codex models and DSH search for other models. It tries the other source only when sign-in or a key is missing, or the preferred service is unavailable.
- **DeepSeek (Legacy)** uses DeepSeek's model-side search. Only DeepSeek model tokens are billed. **DeepSeek Search API** costs CNY 5 per 1,000 successful searches. Older hosts show **DSH** and use its configured provider. [DeepSeek pricing](https://api-docs.deepseek.com/zh-cn/guides/search/#计费)
- **Codex** uses subscription search. With subscription features for other models turned off, non-Codex conversations use native DSH search.

#### Ordered webpage reading

Available from plugin **3.2.36**. The supported Node.js and DSH versions are defined by `engines.node` and `engines.dsh` in the [plugin manifest](../package.json).

- **Webpage reading source** is a separate section. Its numbered rows select atomic sources registered by the host, such as **HTTP**, **DeepSeek Fetch API** and **Codex**; the composite providers themselves are excluded. Sources are tried in order until one succeeds; unlisted sources are never used. Some sources may charge fees; menu details explain known sources. Missing or unavailable sources, recoverable service or network errors, non-success HTTP responses and empty bodies move on to the next source; cancellation, permission denial or other non-recoverable errors end the entire chain.
- The first row must select a source and never offers Stop. On existing rows, choosing a source already used swaps positions; choosing an unused source replaces that row. Stop on any later row removes it and the entire old tail. The final Stop row only offers unused sources to append. Once all sources are used, there is no append row. Each edit saves the whole order; ordinary save failures roll back. If partial writes cannot be restored or the saved state is uncertain, editing pauses until you refresh settings as prompted and try again.
- Newly registered sources only become candidates; they are never added automatically. Missing or unavailable selections retain their positions with a warning so you can correct them. An empty catalog has an explicit empty state. Unsupported or read-only hosts show a notice and cannot edit the order.
- Search stays independent. The chain's source order is configured in its own Codex settings section, not through the old shared reader dropdown or fixed Codex → DSH combination. To use only one source, keep the first row; if further sources are already selected, choose Stop on the second row to remove them. If search returns links without page text, check whether the sources in your order can access the URL. An error is reported if all sources fail.

<a id="connectors"></a>

### ChatGPT connectors

Set **ChatGPT connectors** under Web & tools to Read-only, Write after asking or Write directly, and every DSH model (DeepSeek included) gains three tools: `chatgpt_connectors_search` finds tools in the apps you connected in ChatGPT, `chatgpt_connectors_describe` shows their arguments, and `chatgpt_connectors_call` runs one. Apps such as GitHub, Gmail, Google Drive and Google Calendar work as far as your account has them connected.

Under **Use account**, the default follows the current Codex sign-in. You can instead pin a saved ChatGPT account for connectors without changing the model account. All access modes apply to the selected connector account. Writes use that account's app permissions, and a missing or unauthorized account does not fall back to the active one. Connector results can enter the current model's context and DSH conversation history, including when the model uses a different account. Pin an account only if those data flows are allowed.

- **Read-only** runs only tools the app marks read-only (search mail, read files, look up pull requests).
- **Write after asking** requires DSH approval before changing data. If no prompt appears, open the current session's permission menu in the composer or run `/permission`. On the standard DSH profile, **Workspace Write** allows prompts and **Full access** disables them. A change runs only after approval.
- **Write directly** runs the same changing calls immediately with no approval; a mistake cannot be undone. Use it only when you trust the model and the task.
- What an app returns is third-party content and models are told not to follow instructions inside it. Account, safety and plugin-management tools of ChatGPT are not exposed.
- Connect the apps in ChatGPT first. Off by default; the tool list is cached for 10 minutes.

### Usage overview

Under the quota card, "Usage overview" shows the official usage statistics: lifetime tokens, busiest day, current and longest streak, conversations, most used reasoning level, fast mode share, longest turn, and a half-year heatmap of daily token use (darker is busier, hover for the day's number). Only the numbers are read, never the profile picture or user name; it loads when expanded and is cached for 30 minutes.

### Where the allowance went

Under the quota card, "Where the allowance went (weekly)" shows how each week's allowance was spent: by model, by surface (desktop app and so on), by source (your chats, subtasks, memory upkeep) and by trigger, as a percentage of that period's allowance. It comes from the official usage report, so only periods that have been counted show a split, usually a day or two late; accounts without the report do not show the section. It is read only when you expand it and does not affect normal quota refreshes.

<a id="quota-reset"></a>

### Safe quota reset

If ChatGPT reports available quota resets, Settings shows each one in its own compact row with its disclosed name and expiry.
You may deliberately try it before a quota reaches 100%, which is useful for a reset nearing expiry. ChatGPT still
decides whether a window needs resetting and may return **nothing to reset** without spending the reset. The final
action requires an acknowledgement checkbox and five-second cooldown. Cancel never consumes a reset, rapid repeated
clicks are single-flight, and an uncertain network result is never retried automatically.

<a id="images"></a>

### Image generation and editing

A basic viewer derived from `dsh-image-viewer` is now built in, with no extra installation required. Plugin-generated image cards use the built-in viewer to keep annotation and continue-editing actions available. You can zoom, pan, fit, add region notes, and download the image. The standard **Download** action retrieves the permission- and integrity-checked exact original by default; only legacy sessions without an exact original fall back to the conversation preview.

New and edited images return the exact original path on the current DSH host in the tool result, so a model or Agent can read or copy the file. The path is on the host running DSH, not a browser download link; original downloads remain session-authorized. Uninstalling the plugin does not delete generated originals.

Use **Annotate** to add numbered notes. Press **Enter** to save a note or **Shift+Enter** for a new line. Closing the viewer preserves the notes for the current DSH page session. **Add to composer** attaches the image and, when annotated, a numbered reference with the notes. Review the draft and send it when ready. Every marker needs a note before the draft can be prepared.

A new image request does not silently include earlier images. GPT Image 2 can take longer than a normal text turn, and detailed text, exact composition, or repeated-character consistency may still need another pass.

<a id="sketch"></a>

### Sketch canvas (Beta)

Use the composer pen button for manual drawing. Selecting `@sketch` only inserts the Agent entry into the composer; the Agent opens the board after you send your drawing request. You can also choose Open in sketch from an enhanced image preview. Attachment intake and removal use the native DSH component.

Sketch supports local drafts, image layers, aspect ratios, three brushes (solid ink, grainy pencil and translucent highlighter), lines and shapes, two erasers, undo/redo, pan/zoom and configurable shortcuts. Smoothing processes a completed stroke only after release. Up to 20 drafts stay in the current browser; attaching a sketch never sends it automatically. Its image panel manages only the current sketch, not the conversation library.

The board supports editable shapes and text, native curves, and a side control for size/opacity. During Agent drawing, you can view, zoom, close the panel or stop drawing; manual edits unlock when it finishes. Automatic completion previews are off by default and can be enabled under Images & sketch. Drawing continues when you switch conversations, and multiple conversations can draw independently. Each board keeps its document, history and run state when you return. Save your draft before a full-page reload or exit.

**Sketch to image**: draw, click Attach, describe the desired result in the composer, then send; the sketch is the reference image and the composition is kept.

**Agent drawing from a reference**: attach the reference and send `@sketch` plus a request. The agent first puts the reference on the board as a hidden layer with `reference`, then draws in stages; every batch reports how the error changed, and it can compare side by side, read a difference heat map, zoom into a region, measure colours and edge positions, and undo. The board's Replay redraws the process stroke by stroke and can record it as a video (previewed first, saved only when you click Save video). Measured comparisons are in the README's "Sketch drawing, measured", the log is in [Drawing experiments](archive/sketch-drawing-experiments.md). The agent prefers the SVG command to draw a whole stage at once; the import still produces editable native strokes.

Image 2.5 and 2.6 Flare and Sunburst are experimental request options. Open the tool result details to see the requested model and the model reported by the service, if available.

For a new animation, explicitly ask for an animated GIF. If the subscription service returns an animation, open its preview to play it and download the original. If your connection does not yet have GIF access, you can try [ChatGPT Images](https://chatgpt.com/images) separately.

<a id="predictions"></a>

### Input predictions (Beta)

Enable **Input predictions** under **Settings → Codex subscription → Models**. The feature is off by default. The plugin checks the account's current Codex model catalog and prediction capability for the selected model. OpenAI lists supported models for its desktop app in [Composer predictions in Codex](https://help.openai.com/en/articles/20001601-composer-predictions-in-codex).

After a completed reply, an empty draft can receive a suggested next message based on the current conversation text. Focus the composer to see the grey suggestion; Tab inserts it as an editable, undoable draft without sending. Briefly losing focus preserves the same request and result. Editing the draft, switching conversations or accounts, or disabling predictions invalidates the old suggestion. The model may return no suggestion.

If you undo or clear an accepted draft without sending, the empty composer shows the same cached suggestion without another model request. Only one suggestion for the current context is retained, for up to five minutes; changing models, conversations, accounts or turns invalidates it.

**Suggest next step** is a separate switch on the same page and is off by default. When a supported model returns a suggestion, the composer shows **Send with Tab**. Press Tab to send the displayed message. If both switches are on, Tab sends the suggestion directly.

[OpenAI states](https://learn.chatgpt.com/docs/features/composer-predictions) that generating predictions in official Codex does not count toward usage limits or consume credits; sending an accepted prediction is metered normally. DSH makes additional prediction requests, and the same exemption for this third-party integration is unconfirmed, so the plugin does not promise free predictions. Predictions neither retrieve other conversations nor run tools.

<a id="codex-speed"></a>

### Codex speed

Choose speed and output verbosity under **Settings → Codex subscription → Models**. You can also adjust them in the subscription model menu when the selected model supports them. The default **Auto** menu mode yields to another picker or Claude Style. Choose **DSH standard** to give control of the picker to DSH or another plugin. Fast mode prioritizes requests and can use more Credits. [OpenAI Codex Speed documentation](https://learn.chatgpt.com/docs/agent-configuration/speed).

On DSH 0.2.2-rc.2, the subscription plugin adds speed and output detail through the model menu's extension slots, preserving DSH's Agent Teams control. Fast mode uses the inline lightning icon when the menu renders DSH's label slot and no other plugin owns that label. Third-party menus decide which host extensions they render; the subscription plugin does not change their settings or inject controls into their private UI. Speed and output detail remain available in subscription settings even when the active menu does not display them.

Under **Settings → Codex subscription → Models → Composer speed shortcut**, choose **Lightning**, **On hover**, or **Speed name** for one-click switching between Standard and Fast. The shortcut appears for supported Codex models and defaults to **Off**.

**Ultrafast (Beta).** The speed setting offers “Ultrafast” only when the current account's catalog lists an `ultrafast` tier for that model (at the developer event: GPT-6 Astra on Pro 500 only). If you chose Ultrafast and switch to a model without it, requests go out on the standard tier; the plugin never substitutes Fast for you. It is the fastest tier and uses allowance and Credits faster. It stays Beta because it has not been run on a Pro 500 account yet.

### Ultra proactive delegation

Supported models offer **Ultra** in the composer's reasoning-effort menu. You can also choose it under **Settings → Codex subscription → Models → Default reasoning effort**. In DSH mode, Ultra requires the host's runtime-context and tool-policy services and a subagent tool in the selected Agent preset. Codex CLI and Codex App Server use the subagents built into the installed Codex runtime. With Ultra as the default, models without Ultra in the account catalog use their own default reasoning effort.

Ultra uses the reasoning effort from the account's model catalog and encourages the model to delegate suitable independent work to subagents. The model can handle simple tasks directly. Additional subtasks can increase usage and completion time.

DSH mode uses the host's approval, sandbox, concurrency and depth limits. Both Codex modes inherit the parent turn's sandbox and approval restrictions and allow up to two concurrent subagents at one level of depth. Cancelling the turn stops its runtime. Switching to an ordinary effort disables Ultra delegation on subsequent requests.

Real-account tests on the DSH **0.2.1-rc.3** host verified GPT-6.1-Sol completing a subtask, cancellation, restoring Ultra and switching back to High in DSH mode.

<a id="phone"></a>

### Phone remote control (Beta)

Turn it on under **Settings → Codex → Phone & more → Phone remote control**. Click **Show pairing code**, then scan the QR code or enter the manual code in Codex in the ChatGPT mobile app. After pairing, select this computer in the app. Settings show paired devices and active connections separately. The pairing code disappears after use.

To reconnect an already paired phone, open Codex in the ChatGPT app and select this computer.

- From the phone you can browse history, start and continue conversations, interrupt, queue, fork, archive and unarchive conversations, and switch model (including DeepSeek and other third-party models), reasoning level and permissions (workspace write / full access).
- DSH workspaces appear as projects on the phone, and a new chat can start in one; usage limits, plan and context usage are shown too.
- Replies appear as they are written; commands, file edits (with diffs), the task list and generated images use the phone's native views.
- You can send photos from the phone (with or without text) when the selected model reads images, and the folder picker browses real folders on the computer.
- On the phone, `@` searches files in the conversation's folder and `/` picks a DSH skill.
- Conversations can be searched by title (and by message text when DSH has its message index on), keywords can be found inside an opened conversation and jumped to, and the phone's usage page shows your Codex lifetime usage and daily heatmap.
- The changes view works: the phone's requests run only inside the conversation's folder, and only a short list of read-only git commands (status, diff, log, ...) is allowed; everything else is refused.
- After a dropped connection, what the phone has not acknowledged is sent again on reconnect; a half-dead connection (sleep, network switch) is noticed within about a minute and reconnected.
- Settings lists the paired phones and lets you remove any of them.
- When DSH needs a tool approval or asks you a question, the phone shows the choices; if the phone dropped, reopening the conversation within two minutes asks again, otherwise the computer handles it.
- Model errors (missing key, exhausted quota, ...) are shown on the phone.
- Only a host identifier is stored locally; pairing credentials are never written to disk, and turning the switch off disconnects.
- This feature is a third-party host compatibility layer built on the Codex Remote Control protocol and uses OpenAI's remote connection service. Connecting DSH as a third-party host is not something OpenAI has explicitly committed to support and may be affected by later service updates, hence Beta. It does not mean OpenAI has certified or endorsed it. For safety the phone cannot run arbitrary commands on the computer, only the read-only git described above.

<a id="reuse-cache-when-changing-effort"></a>

### Reuse cache when changing effort

For GPT-6.2 and later, reusable system instructions are automatically sent as a leading `developer` message in Responses `input`, rather than uncached top-level `instructions`. No switch is needed. Newer pi-ai versions that already use this layout are preserved. Editable custom preferences and request-scoped instructions supplied by middleware remain separate, so editing preferences does not rewrite the cached system prefix or replay items. After upgrading an existing conversation, the first request can establish a new prefix and lose earlier cache or reasoning reuse; later requests reuse the new layout. Cache hits still depend on the server and an unchanged prefix. See [OpenAI's caching guide](https://developers.openai.com/api/docs/guides/prompt-caching).

Public API cache controls are not necessarily accepted by the ChatGPT subscription endpoint. The plugin does not add `prompt_cache_options` or explicit cache breakpoints; these are separate from moving reusable instructions into the cacheable input.

**Reuse cache when changing effort** is under **Settings → Codex → Models → Advanced**. It is on by default and can be turned off; saved Off choices are preserved. It applies only to standard, single-agent models explicitly supported by the current account catalog; support is never inferred from model names. Ordinary prompt caching is automatic and still works when this switch is off.

The request-level `reasoning.effort` stays at the current context window's initial value. Changes are recorded as `configuration_update` items in new history and replayed in their original positions. This can reduce cache invalidation when switching effort; it does not guarantee cache hits, faster replies or quota savings. The response-level effort can still report the initial value.

- **Cloud auto-compaction and Unlimited retries disable this feature.** The UI explains the conflict; your compaction, retry, authentication, connection and cache-key settings are never changed automatically.
- Successful responses save small, text-free state alongside DSH's existing replay metadata for restart, resume and forks. Successful local compaction changes the prefix; after checking DSH's committed history replacement, the plugin establishes a fresh baseline at the selected effort. Failed compaction keeps the previous state.
- Enabling an existing chat or returning to a supported model establishes a baseline only when the complete input matches DSH's native session history. The first request may lose the old cache. Unverifiable history, unsupported models, account changes and resource limits use ordinary requests with your selected effort.
- The same-process pending state freezes an already dispatched input even if it fails or is cancelled. Selecting a different effort for that exact retry reports an error; keep its original effort or send a new message. Failed attempts have no durable successful-response checkpoint, so preserving their cache prefix across a process restart or plugin reload is not guaranteed.
- Disabling restores ordinary requests without retrofitting updates into old logs. Update history is never sent to `/responses/compact`. Pro, multi-agent, automatic truncation and automatic compaction are not supported.
- The feature is bounded to 20,000 input items, 16 MiB of fingerprinted input/envelope data, 128 updates and 256 active/pending sessions. Boundary or history validation failures stop preservation, not your selected reasoning effort.

This uses configuration updates documented in OpenAI's [reasoning guide](https://developers.openai.com/api/docs/guides/reasoning); see [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) for cache requirements. Support follows the current account catalog and actual responses. Backend parameter rejections are surfaced, never retried with an old effort or an API key.

<a id="context-compaction"></a>

### Choose a context compaction mode

Choose the mode under **Settings → Codex → Models → Advanced → Cloud compaction**. SSE is the standard connection mode.

| What you want | Recommended setup | What happens to history |
| --- | --- | --- |
| Let DSH manage long conversations | Leave **Cloud compaction** off (default). | DSH replaces an older range with a text summary and can retain recent turns. Reasoning items from the replaced range leave the request. On GPT-6.2 Sol, a changed prefix can also cause the server to drop recent reasoning items that DSH still sends. |
| Prefer Codex server checkpoints | Enable **Cloud compaction (Beta)** and exclude these conversations from third-party summarization. | The plugin uses SSE and replays the encrypted checkpoint returned by Codex. DSH keeps its own history and can still compact it locally. If that rewrites the checkpoint's prefix, the plugin sends the DSH summary and builds a fresh checkpoint when the server next returns one. |
| Use billion-context for compression | Leave **Cloud compaction** off, select SSE, and follow the [billion-context setup](#dedicated-codex-sse-proxy). | The proxy rewrites history before it reaches the server. This may remove some reasoning items during forwarding, and the server may drop others when their prefix has changed. |

Prompt cache hits and a coherent reply measure different things from reasoning-item replay. The subscription SSE responses in [#264](https://github.com/WSL043/dsh-codex-subscription/issues/264) reported reasoning-item removals as `prefix_mismatch` after DSH and billion-context compression. An empty `input_transformations` array means the server reported no removals. Internal reasoning use is not observable from that field. In the combined cloud and DSH test, the plugin discarded the stale checkpoint, then replayed its replacement on the following turn.

### Dedicated Codex SSE proxy

For an advanced network setup, set `DSH_CODEX_SSE_PROXY` to a trusted HTTP or HTTPS CONNECT proxy, such as `http://127.0.0.1:8787`, in the environment that launches DSH. Restart DSH after changing it. When set, it takes precedence over the general proxy and `NO_PROXY` for Codex model SSE. An invalid or unreachable proxy fails the affected request.

Sign-in, usage, phone remote control, and WebSocket keep their existing routes. Normally leave the variable unset: model SSE follows the host/SDK fetch middleware, with the ordinary proxy applied below fetch. A middleware's local handoff is not sent through the external proxy. If that middleware forwards through another process, that process owns its upstream proxy settings; a successful local handoff does not prove which upstream exit it used. The explicit variable selects a dedicated transport instead of this normal fetch chain. If a local proxy inspects TLS, configure its CA using the proxy’s instructions.

For billion-context compression, use subscription plugin **3.2.14 or later**, enable billion-context, select **SSE**, and leave `DSH_CODEX_SSE_PROXY` unset. If billion-context needs to discover the Windows system proxy for its upstream connection, set its upstream proxy mode to `auto` and make sure its running proxy has loaded the setting. Check billion-context's log for a model request and a compression block for the affected conversation. A successful response or an available `acp_status` tool alone does not confirm compression. See [#254](https://github.com/WSL043/dsh-codex-subscription/issues/254) for the tested configuration.


### Advanced experiments

Opt in under **Models → Advanced**. SSE and DSH subtasks remain the defaults:

- Set **Input image detail** under **Settings → Codex subscription → Models**. It defaults to Auto; higher detail uses more input tokens.
- Set **Stream inactivity timeout** in the same area (default: 10 minutes). It limits time without streamed data, not the overall response duration; lower values may interrupt slow but valid reasoning and hand the request to DSH retry handling.
- **WebSocket** reuses connections and eligible context transfers. Failed handshakes can fall back to SSE; interrupted responses surface an error without automatic replay. Applies to the next request, does not expand context limits, and is not guaranteed to be faster.
- **Codex independent subtasks** reuse your subscription login and the official DSH Codex provider. Prepare the optional runtime as described below. Subtasks inherit the current subscription model and workspace permissions by default. Turn on model selection under Plugins → Subagent, tick the allowed models and start a new session to specify the child model and reasoning effort in chat. Non-subscription sessions must explicitly select a subscription model. Shared-context subtasks remain with DSH. A Codex subtask gets the workspace tools only: the apps connected to your ChatGPT account (calendar, site deploys and so on), plugin installs and browser or computer control are switched off, because the subtask runs with automatic approval.

<a id="codex-subtask-runtime"></a>

## Optional Codex subtask runtime

### Installation, disabling and removal

Subscription chat, images, and native DSH subtasks do not need Codex CLI. Only **Codex independent subtasks (Beta)** require the optional official runtime. The plugin never downloads it in the background.

Install **Codex Subagent** from the official entries in DSH's **Plugins** page. If you only use it with your subscription, switch the official entry off after installation to leave the package installed and its standalone tool disabled.

Then choose **Codex (subscription)** in **Settings → Codex → Web & tools → Independent subtasks**. The plugin reuses a compatible CLI bundled with the official component and follows its updates without requiring a second installation. If an existing profile-owned `dsh-codex-subtask-cli` is newer, it is retained. Subscription login and saved child defaults stay in DSH.

On Windows, the child CLI prefers Codex's MXC sandbox when the CLI, device and policy support it. Otherwise it needs Codex's configured legacy Windows sandbox. Subtasks retain the DSH session's file policy; the plugin does not fall back to unrestricted execution when sandbox setup is unavailable.

### Manual installation and offline preparation

Use the same profile as the subscription plugin. Install the official component matching the DSH host version; do not substitute `@next`. For example, on DSH `0.2.3-alpha.3`:

```sh
dsh plugin --profile web add @deepseek-ai/dsh-subagent-codex@0.2.3-alpha.3
```

If the bundled CLI is unavailable or too old for the required sandbox, use **Prepare CLI** if shown, or install the latest stable CLI explicitly. Windows requires at least `0.167.0`; the minimum on other platforms is `0.153.4`:

```sh
dsh plugin --profile web add dsh-codex-subtask-cli@npm:@openai/codex@latest --save-exact --ignore-scripts
```

This saves an exact version in the profile; startup never downloads an update. The CLI alias is a plain dependency, not a plugin to enable. Restart afterwards. The actual executable version and app-server transport are checked before a child starts. Offline preparation requires a complete runtime installed and verified on the target OS and architecture; copying only the subscription plugin or Codex launcher is insufficient. Model requests still need connectivity.

### When you no longer need it

To stop using the subscription for subtasks, choose **DSH** under **Independent subtasks**. After any running child finishes, remove **Codex Subagent** from DSH's Plugins page if you no longer use it. To remove the subscription-only CLI as well, run the command below with the corresponding profile, then restart DSH.

```sh
dsh plugin --profile web remove dsh-codex-subtask-cli
```

Subscription chat, image generation and native DSH subtasks work without these optional components.

### Storage and cleanup

Uninstalling does not clear shared package caches or guarantee a fixed amount of reclaimed space. DSH or Portable manages those caches centrally; this plugin does not delete shared directories. Sketches, conversation history, generated originals and sign-in data are not package caches. Use their respective management controls when you want to remove them.

**Phone & more → Storage and cache** displays the quota forecast cache size and lets you confirm clearing its local history. New samples are required afterwards. After reproducing a problem, use **Phone & more → Support diagnostics → Create report** to copy or download a JSON report with recent operation outcomes, available connection evidence and host extension slots. For a startup failure, include the startup error in the bug report. The recorded fetch path describes where the subscription plugin handed off the request. Check any third-party middleware's own diagnostics to verify what it did after handoff.
