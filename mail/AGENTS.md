# Mail

- Self-contained mail module over `himalaya` CLI (`server.ts`, `ui.tsx`, `package.json`, `pnpm-lock.yaml`). Config lives under `modules.mail`.
- Provides capability `'mail'` (`MailCapability`), registered in `module.ts` `create` before returning when `modules.mail` is configured. When unconfigured, `create` returns an empty router, no poller starts, and no capability is published.
- Uses `linkedom` as a per-module npm dependency for HTML-to-text conversion (`himalaya.ts`).
- Every call runs `himalaya --json -a <account> ...` through `run` with 20 s timeout. Reading never passes `--seen`; sending (`compose`, `reply`), `replyDraft`, `archive`, `unarchive`, `list`, `search`, `searchRecords`, `read`, `threads` stay loopback-only; sending and archiving set `pageOnly: true` so MCP/palette cannot invoke them.
- A paired device gets only `accounts` (anonymized `#1`, `#2`, empty labels), `state`/`onState` (unread counts, `latest: []`), `refresh`, and `setSeen`/`setFlagged`.
- Web `ui.tsx` exports `useAvailable`, `widgets` (`MailWidget`), `deck` (`MailTile` at `desk` index 8), `sections` (`PostaSection` in `messages`, `fill: true`), `todayItems` (`useMailTodayLines`), and `records` (`mailMessages`). Italian copy lives in `copy.ts`.

- `live.ts` keeps the full 100-row listing in internal `MailSnapshot.window` for notification identity checks; `router.ts` strips it for both PC and paired clients. Never restore a sender-date watermark: future or delayed mail must not suppress new IDs. `notify.ts` compares UIDs instead: they only grow, so an unread row below the newest one known slid into the full window after an archive and is not new.

- `module.ts` starts the shared watcher for notifications or capability listeners; listener errors log only a fixed warning. The first successful snapshot per account is a baseline, including when notifications are off.

- `inbox-list.tsx` and `reader.tsx` clip their rounded frames with the matching radius-lg token and reserve stable gutters on the large scrollers. Keep existing right insets (inbox `pr-sm`, reader `px-xl`) rather than adding another padding wrapper; compact compose/reply forms keep automatic gutters. Three-size coverage lives in `e2e/pane-layout.spec.ts`.

- `lookup.ts:lookupMail` is shared by `find` (assistant) and `searchRecords` (palette): subject and sender/recipient as separate searches (himalaya combines filters with AND). Only `find` passes `text`: then `body` is searched under 3 header rows, killed after 8 s, header rows are never pushed out by text rows and unanswered accounts are in `partial`. The palette stays headers only (it answers while the owner types). Total is a lower bound for bounded pages. The words go in through `quoteValue`, which matches himalaya's quoted pattern (only `\\` and `\"` escape).

- A non-owner caller gets `#1`, `#2`, empty labels and `latest: []` through `forClient` and `accounts` in `router.ts`; only unread counts stay for the deck. The owner test is `isOwner` (loopback or an `owner-desk` paired PC browser), not `kind === 'loopback'`: on a server the PC's browser is a paired device, and anonymized ids made `mail.inbox` answer "Mail account not configured" (2026-12-15).

- `record-ref.ts` identities combine account, normalized Message-ID (or a missing marker) and a subject/date/from fingerprint. Resolution always requires that fingerprint and a unique match, so moved envelopes work but identical duplicates or changed metadata stay unavailable. Legacy envelope refs are not promoted silently.
- `router.ts:record` is loopback-only and searches at most 200 envelopes per known folder within the Step 81 60-day window; `feed.ts` instead sorts the complete first 200 inbox envelopes per account before applying its positional cursor. These bounds are separate from the 100-row notification freshness window in `live.ts`.

- `envelope-cache.ts` stores only inbox envelopes per account through `ctx.db`; commit a refresh only after the entire bounded window succeeds. Cold reads return persisted rows immediately; `posta-section.tsx` polls while refresh is pending and retains rows with a safe retry error after failure. `refreshCached` (after an archive or a flag) waits for a running listing and reads again, since that listing may predate the change. Explicit refresh must also retry accounts with no cached snapshot. Filtered inbox searches keep their direct IMAP path.

- New-mail notifications go through `deps.desktopNotify` only (`notify.ts`): the core picks the PC over the link or this machine (hub plan 238). Before 193 the secondary PC ran its own mail watcher, so this doubled every notification (2026-12-10); a trimmed secondary now creates mail with no watcher.

- `router.ts:find` is the assistant's mail lookup (`mail.search` is the UI's paged filter, do not reuse the name). The sent folder is looked up per account in `mailbox list`: the one with `role: "sent"` first, else the first /sent|inviat/i name, never hardcoded. Gmail and iCloud name it differently, and iCloud also lists an empty "Sent Items" before the real "Sent Messages". Note `thread` code still assumes a folder called `sent`.

- Sending (`himalaya.ts:himalayaSend`, 60 s): himalaya sends first and saves the copy after, so "Message sent, but saving a copy" is a sent mail (`copySaved: false`, a toast), and a timeout is unknown, not failed. The form says to look in Inviata before trying again; never turn either back into a plain failure, the owner would send twice.
- Under 48rem the account filter is a `PillSelect` in `TabBarRow`, Scrivi a round button, and the open message hides the zone's tabs (`HideTabBar`).
- `clean-text.ts:cleanText` cleans the read text once, inside `himalaya.ts:plainTextOf` (reader, `mail.read`, `readMessageText` for Lavoro and extraction; not the reply quote himalaya builds). It keeps links and keeps the text when in doubt, and every step must stay linear on a 1 MB body.
- The reader shows a URL as its host only (`links.ts:splitLinks`, rendered in `reader.tsx:LinkedText`); the server text keeps full URLs, so never shorten them there.

- Drafts (`compose.tsx`, `reply-form.tsx`, `lib/drafts.ts`): the new mail and one reply per account+id survive every close; only a successful send, or the reply's Annulla, clears them. The send error lives in the draft, so a reopened form still warns that a cut send may have left, and `send` refuses while the same mutation is pending (a reopened form must not send twice).

- Under 48rem the card, not the form inside it, carries `overflow-y-auto pb-phone-clear` (compose pane, message panel, list card), so the card itself fades above the floating bar (`index.css`). A truncated line in that scrolling column needs `shrink-0` or it shrinks to nothing. The list card adds `pb-0!`: its rows keep scrolling under the fade.
