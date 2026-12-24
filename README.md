# DingTalk Personal Copilot for Orca

[简体中文说明](README.zh-CN.md)

A free, unofficial Orca plugin (钉钉个人副驾驶) that routes selected DingTalk personal IM events to local Orca Bots and sends reviewed AI quote replies through the owner's personal account.

No enterprise robot or digital employee is created. Organization policy may still restrict CLI access, subscriptions and sending; this plugin does not bypass those controls.

## Screenshots

| Messages (Inbox & Review) | Rules (List & Priority) |
|---|---|
| <img src="docs/screenshots/messages.png" alt="Messages inbox and review card" width="320" /> | <img src="docs/screenshots/rules-list.png" alt="Rules list with drag reorder" width="320" /> |

| Rule Detail & Unified Picker | Settings & Safeguards |
|---|---|
| <img src="docs/screenshots/rule-detail.png" alt="Rule detail and unified group picker" width="320" /> | <img src="docs/screenshots/settings.png" alt="Settings, notifications and auto-reply safeguards" width="320" /> |

## UI and features

The panel has three tabs:

- **Messages (default)**: compact status line with one start/stop button, disabled-reason hint, recent ignored/rejected count with a quick jump to diagnostics, clickable review/unknown/active count chips, one-row filter/search/refresh bar, separate received/reply blocks, merged-message and manual-interjection badges, review shortcuts (⌘/Ctrl+Enter), regenerate, sync result from the original Orca chat, copy session ID, open in Orca, cancel a running job, collapse/expand long messages, confirmed bulk ignore for 2+ reviews, clear ended history, and paginated history search.
- **Rules**: inline enable toggle, review/auto/exec badges, scope/Bot/match-mode/trigger preview, listener state per row, and explicit first-match-wins hint; ⋯ menu offers duplicate (disabled copy), local test and delete with undo. Detail view includes dynamic scope/match-mode/permission/session hints, reply-instruction placeholder, live inline validation, removable trigger chips with Enter/blur normalization (regex text is left as typed), reply-instruction character counter, drag reorder (or Alt+↑/↓), and list/detail navigation with scroll restoration. Add, duplicate and local test open detail; only one enable toggle is visible. Common trigger/reply fields appear before advanced session settings. Changes need saving and can be undone.
- **Settings**: DingTalk account, discovery refresh, review/alert desktop notifications and auto-start toggle, auto-reply safeguards (automatic “收到” ack reaction on auto rules, cooldown and daily limit), CLI paths/timeouts with behavior hints, session reset, clear ended history, in-memory diagnostics for recent ignored/rejected events, and expired/expiring DingTalk login warnings with a copy-login-command action.

Reply drafts remain intact during live updates; counts update and a refresh hint appears. Empty unfiltered inboxes hide filters, and exhausted history hides load-more. Session resets require inline confirmation. Save configuration with Cmd/Ctrl+S. Settings shows today’s retained automatic-send attempts (including unconfirmed outcomes); clearing history also removes those records. Discovered names are cached per account in worker memory and exact repeated comma-separated names are deduplicated. Pickers adapt to content and viewport; the supplemental group-member action is inside the sender allowlist.

Key behavior:

- Discover DingTalk accounts, Orca Bots, joined groups, recent direct-chat contacts, current-department company colleagues (including direct sub-departments) and personal friends. Sender pickers show these contacts by default without selecting a group first, with source filtering (all/recent/company/friend/group members), full company directory search, and a footer action to read selected group members inside allowlists. Discovery loads a fast phase then a cached full phase, with manual refresh under Settings.
- Group and person pickers use a unified container: an outer field header with selected count and clear action, followed inside the border by removable selected chips, a single-row search + sort/source-filter toolbar, a strict-match candidate list with compact relative timestamps, and a light status/refresh footer. Group choices default to newest-first and can switch to group name or member count (descending).
- Three top-level listen categories in the panel to avoid overlapping controls: **Group** (selected groups up to 20, or all groups on one connection including future groups), **Direct** (selected contacts up to 20 via per-peer `o2o`, or all direct chats on one connection), and **Mentions (`@me`)** (optional group filter). Existing legacy `sender` rules remain supported with a one-click migration to direct selected contacts.
- Sender allowlists apply to group, all-group and mention rules. Direct chats do not duplicate a sender allowlist because choosing contacts already scopes the sender (legacy `all-direct` rules with allowlists remain compatible with one-click migration).
- Rules sharing a scope share one listener process: groups/senders/all-direct/mentions use `dws event +listen-im`, while selected direct chats use `dws event consume user_im_message_receive_o2o`. When one event matches multiple rules, the first rule in list order wins.
- Rules support three trigger match modes: **contains** (default for new rules, keeps full message text across all scopes), **prefix** (default for legacy rules, case-insensitive and separator-tolerant), and **regex** (JavaScript regular expression, bare patterns are case-insensitive by default or `/pattern/flags` with `i/m/s/u` only; empty matches and obvious nested quantifiers are rejected). Contains/prefix rules accept up to 20 triggers separated by commas, Chinese commas/dunhao or semicolons (longest match wins), with live chips in the editor, noise/media-placeholder cleanup, and ASCII word-boundary checks: a trigger ending in a letter treats a following letter/underscore as glued (`bug` will not match `debug` or `bugfix`, but will match ticket IDs such as `bug1789`/`bug111`), and a trigger ending in a digit/underscore treats a following letter/digit/underscore as glued (`v1` will not match `v12`). Regex matching ignores media placeholders before testing and passes the cleaned full text to the Bot. Mention rules may leave triggers/regex empty.
- **Multi-message aggregation**: isolated by `(profile, conversation, sender)`, looks back up to 60s (max 5 consecutive messages), debounces follow-ups for 10s (30s cap), and waits up to 120s after a bare trigger for substantive context. Picks a high-information anchor message for quote replies and removes absorbed lookback messages from diagnostics.
- **Automatic screenshot download**: extracts image `mediaId` refs and downloads screenshots via `dws chat +messages-resource-download` into a temporary directory (up to 6 images/job, 20s timeout each, 24h auto-cleanup), passing local file paths in the Bot prompt. Non-image attachments are skipped.
- **Reply handling per rule**: `review` (default) drafts the Bot answer for approval before sending, `auto` sends it to DingTalk automatically with the optional safeguards, and `exec` only hands the message to the Bot — nothing is sent back to DingTalk, no “收到” ack reaction is added, and the task ends as `executed` with the Bot output kept in the inbox for inspection.
- Local simulation runs saved rule → simulated message → Orca Bot → draft in an isolated simulated session without starting listeners, writing real session mappings, or sending to DingTalk. Simulation stays in review even for `auto`/`exec` rules.
- Session mode per rule:
  - `continuous`: reuse a Bot chat keyed by account + rule + Bot + conversation + sender; probes whether an existing chat is still working before sending and starts a fresh isolated chat if busy; supports per-job reset or clearing all mappings.
  - `topic`: group messages into Bot chats by quote replies, message identifiers (such as `ABC-123`), or recent similar topics; unseen topics start a fresh named chat; supports per-job reset.
  - `single`: start a fresh Bot chat for every message and do not store a session mapping.
- Optional per-rule reply instructions (up to 1000 characters) layer with the Bot's `SOUL.md` prompt; they do not grant new local permissions.
- Different Bots can run concurrently. The same Bot is serial, and the same conversation never overlaps.
- Saving while running hot-updates listeners by scope: rule-only changes do not restart listeners, added/removed scopes start/stop individually, and only account/CLI path changes restart everything. Current Bot work is not aborted. If no rule is enabled, listeners stop and task history remains.
- Unexpected listener exits reconnect with 3s/10s/30s/60s backoff (after 5 consecutive failures it enters a 5-minute low-frequency probe without repeat alerts, and sleep/wake gaps rebuild active listeners scope by scope); optional auto-start on Orca launch is off by default.
- Review drafts and alert/connection notifications have independent desktop-notification switches. The status bar warns on reconnect/error states and unknown tasks; clicking it opens Rules. The Messages header shows ready/reconnecting/error counts and recent ignored/rejected count.
- Auto-reply safeguards include: optional automatic “收到” ack emoji reaction on incoming auto-rule tasks (disabled for review rules and simulations), duplicate-resend suppression for active or recent (2 min) identical text/image resends, per-conversation cooldown (0–86400s), daily auto-send limit (0–10000), and automatic switch to review if a manual user interjection is detected in the Bot chat.
- Errors record a stage (Bot/timeout/response/send/rule/storage/session/other) and redact tokens, Bearer values, long secrets and local home paths. Self-sent AI replies are silently filtered before diagnostics; Settings keeps the last 20 ignored/unmatched diagnostics.
- Transcript polling falls back to a pre-send baseline snapshot when `--limit 100` truncates older entries. Unknown jobs support **Sync Result** to read the original Orca chat without re-running the Bot, and **Regenerate** checks chat history first before re-invoking the Bot. Only unknown jobs with proven pre-send `bot`, `timeout`, `response` or `session` failures can be regenerated; send/storage/ambiguous failures remain blocked. Unknown outcomes are held for inspection with a redacted failure reason and never automatically retried. A continuous session is blocked until the task is dismissed or verified. Ended history can be cleared while preserving review/unknown/active tasks and session mappings.
- The resident worker starts stopped after Orca restarts unless auto-start is enabled; unfinished tasks are never replayed. No Orca workdir is required; Bot project binding supplies context.

## Install

Requires Orca >= 1.4.311, an authenticated official `dws` and a local Bot. macOS/Linux are the initial targets; Windows is unverified. CLI contracts were checked against DWS v1.0.69.

```sh
orca plugin validate .
orca plugin dev load .
```

Review the printed permissions and approve the exact fingerprint. Open **钉钉个人副驾驶**, choose the discovered account under Settings, add a rule under Rules, save, then start under Messages.

The worker runs with your OS user's access; `storage:own` is not an OS sandbox. Replies use your identity with an AI disclosure. Review gates DingTalk sending, not the Bot's own tools.

## Scopes

The editor groups listen scopes into three mutually exclusive categories (**Group**, **Direct**, **Mentions**):

| Category | Granularity / `kind` | Targets | Listener |
|---|---|---|---|
| **Group** | Selected groups (`group`) | At least one group, multi-select (≤20) | One `group` listener per group; optional sender allowlist |
| **Group** | All groups (`all-group`) | None | One `all-group` listener (includes future groups); optional sender allowlist |
| **Direct** | Selected contacts (`direct`) | At least one contact, multi-select (≤20) | One `event consume user_im_message_receive_o2o --open-dingtalk-id ... --flatten` listener per person |
| **Direct** | All direct chats (`all-direct`) | None | One `all-direct` listener |
| **Mentions** | Mentions (`at-me`) | Optional group filter | One `at-me` listener; optional sender allowlist |

Legacy saved `sender` rules (direct + group combined) and allowlisted `all-direct` rules continue to run and offer one-click conversion to Direct → Selected contacts in the editor.

Real round-trip testing still needs a second DingTalk account in a dedicated test chat because DWS filters messages sent by the current account. Auto mode authorizes direct sending for that rule.

## Storage and limits

At most 20 rules, 20 simultaneous listener scopes, 20 targets per rule, 20 trigger prefixes per rule and 100 allowlisted senders. The plugin keeps at most 20 unfinished/review/unknown tasks, 120 tasks total, 5000 dedupe keys and 200 session mappings. Historical question/answer fields are trimmed after terminal states to fit Orca's 256KB per-value and 5MB total plugin storage limits. Data is split across keys.

Legacy single-key `runtime`, singular rule `target` and old empty-target enabled rules migrate on load: empty enabled group rules become `all-group`; empty enabled sender rules become `all-direct`. Legacy `workdir` is dropped. Resetting a session removes only the Bot chat mapping, not Orca chat history.

## Verification

```sh
npm test
orca plugin test .
orca plugin check . --json
orca plugin validate . --json
```

Tests cover configuration migration and the three scope categories with legacy compatibility, contains/prefix/regex triggers with word boundaries, selected-direct `event consume user_im_message_receive_o2o` listeners and scope filtering, multi-message lookback/debounce aggregation and high-info anchor selection, automatic screenshot download, auto ack emoji reactions, duplicate-resend suppression, busy-session isolation, manual-interjection review fallback, `--limit 100` transcript fallback, sync-result and history-first retry, listener args, isolated simulation, fake-CLI discovery, reviewed/auto/exec replies, session reset, scoped hot-save diff, listener reconnect/auto-start, auto-reply protection, notification switches, diagnostics and lookback cleanup, cancel/retry/open-chat, error redaction, login-expiry state, clear-history semantics, per-Bot/per-conversation scheduling, unknown dismissal, drag/keyboard rule ordering and panel model helpers. A local Playwright/Chrome-mocked harness exercises panel interactions and captures screenshots. **No real DingTalk messages are sent by tests.** Live subscriptions and delivery still need a dedicated test conversation.

No runtime npm dependencies, build step, credentials, hardcoded accounts or telemetry. Data lives outside this source tree in Orca plugin storage.

See [configuration guide](README.zh-CN.md) and [release guide](RELEASE.md).

Design reference: [im-copilot](https://github.com/taobinxian/im-copilot), reimplemented without copying source. Built against official Orca CLI and DingTalk DWS contracts. Not endorsed by DingTalk or Orca.
