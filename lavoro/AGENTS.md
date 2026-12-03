# Lavoro

- `applications.ts` computes effective expiry without changing saved status. For applications with interviews, use the latest `scheduledAt` (number in client rows, Date in database rows); `links.byApplications` selects dates for the same rule.
- `candidature-view.ts` owns phase lists and counts: segment badges ignore the status filter; Colloqui includes prior interviews even on closed applications; `stats.ts` counts replies from interviews, offers and rejections, never from linked mail. Private UI copy stays in `copy.ts`.
- `openCandidatura` and `candidaturaPrompt` read `ctx.config.mcp.client` and pass opaque `postingId(key)` (resolved by `lavoro.posting`) with zero title words. `candidaturaClientArgs` runs Claude with `--permission-mode default --strict-mcp-config --mcp-config <hub-only> --disallowedTools ...` and Codex with `--sandbox workspace-write --ask-for-approval on-request -c mcp_servers={hub=...}` (only Hub MCP enabled). Codex refuses to launch or copy if `skills/candidatura/SKILL.md` is missing.
- `importRead` is `loopbackProcedure` + `pageOnly: true` (never exposed to MCP agents). `public-host.ts` (`isPrivateOrLoopbackIp`, `isPublicHostname`) splits IPv4 and IPv6 `net.BlockList` checks so mapped/compatible/NAT64/SIIT/6to4/site-local literals are blocked without blocking public IPv4; live `fetchPage` uses `pinnedRequest` with 1-hop same-host redirect check; `importSave` and `edit` require `http(s)` URLs (`assertHttpUrl`).
- Agent guards (`server.ts`): `edit`, `importApplications`, `setApplication` (with `notes` or `appliedAt`), and `rules.{create,update,setEnabled,include}` fail with `FORBIDDEN` (`forbidAgent`) for MCP agents; agent reads (`list`, `posting`, `searchRecords.*`, `links.*`) redact mail-proposal rejection `reason` and interview `label` while keeping owner-written `reason` and linked `mail[].subject` (Plan 73 exception).
- `mail-check.ts`: `canAutoLinkSender` requires a non-freemail sender domain (`isFreeMailDomain`) matching a confirmed `application_address` or exact company domain token (`companyDomainEvidence`, no substring fallback); model links wait to insert `application_address` until owner confirmation in `mailCheck.accept`; `ui-mail-proposals.tsx` and `ui-mail-todos.tsx` render mail text/URLs as plain spans with sender address and zero `<a>` links.
- Scrapers & LaTeX: `bounded-fetch.ts` caps bodies at 4 MiB and follows at most 5 same-site redirects with `redirect: 'manual'` across scrapers and `bando.ts`; `config.ts` validates public employer hosts (`isPublicHostname`) and marks terminal/host/URL/LinkedIn rate fields `manual: true`; `collect.ts` escapes markup in notification bodies and passes `--` before positional args; `skills/candidatura/SKILL.md` uses `skills/tools/tex-check.ts` and `openin_any=p openout_any=p pdflatex -no-shell-escape`.
- `widget-summary.ts` (`summarizeLavoro` backing `lavoro.summary`) reuses `sortJobs(..., 'opinion')`, `candidature-view.ts` (`segmentCounts`), and `applications.ts` (`effectiveApplicationStatus`/`isActive` so interviews on closed/expired applications never count in `interviewsThisWeek`). Keep `formatCollectionLabel` in `format.ts` (never import `widget-summary.ts` from browser components, or Vite pulls `opinion-prompt.ts`'s `node:timers/promises` import).
- `ui-widget.tsx` owns `LavoroWidget` (`small`/`medium`/`large`, widget label `copy.widget.title` `'Lavoro'` distinct from `copy.zone_title` `'Ricerca lavoro'`) and `useLavoroSummary()` (shared with `useLavoroToday` in `ui.tsx`, invalidating `['lavoro', 'summary']` on `onState` transitions with no `refetchInterval`); navigate using `useNavigate` from `../../apps/web/src/lib/zone-search.ts` (`vite.config.ts` does not alias `@tanstack/react-router` for private module folders).
- `stable.ts` + `score.ts`: `stableReasons` triggers only on `company` or `site` (never `"tempo indeterminato"` / `contract`, which is a `weights.description` weight); the Stabile floor requires a positive `stable.titleWeights` hit, `score >= 0`, and `yearsPenalty === 0`; `stable.bonus` is added to `bonus`/`total` (`stabile:+N (azienda)`) only after clearing the floor, exclusions, and protected categories. `near-miss.ts` admits Stabile floor misses based on `minScore` even when dev `titleScore` is `0`.
- `opinion-prompt.ts` (`promptVersion = 10`): splits evaluation into mutually exclusive `Caso A` (entry-level/apprenticeship/concorsi on diploma without mandatory prior experience) and `Caso B` (engineering or specialist domains, including graduate openings; university-adjacent skills do not replace required domain experience or degree).
- `server.ts`: `dismissNearMiss` and `dismissAllNearMisses` are owner-only (`forbidAgent(ctx)`) and record dismissed keys in `purged_jobs` so collections never re-add them. `refetchDescription` is owner-only (`agentOrLoopbackProcedure` + `forbidAgent`, no `.meta`), requires a registered `source.describe`, pins public HTTP targets and serializes manual requests with the configured LinkedIn interval. It rescores in place without replacing application/opinion rows. The UI offers `"Riprova scaricamento"` only for empty, incomplete postings with a supported source; a stale missing flag never hides stored text.
- `workday.ts` & `synergie.ts`: Workday builds host-aware public URLs (`.myworkdaysite.com` uses `/recruiting/<tenant>/<site><externalPath>`, `.myworkdayjobs.com` uses `/<site><externalPath>`), reads `total` from page 1 only, supports per-employer `searchText`, and merges `additionalLocations`; Synergie bootstraps public Algolia config from `BOOTSTRAP_URL`, queries `region` + `archived:0` facets without detail GETs, cleans multi-section HTML via `cleanHtml`, and skips `Gruppo Iren` / `IRETI` / `IRENfutura` reposts already collected by `iren.ts`.
- Collection jobs use `completed` plus an explicit partial log when some sources fail; exhausted Workday 429 retries stop later detail and employer requests while retaining incomplete cards.
- Pagination controls archival: `synergie.ts` must reach `nbPages` even across filtered or duplicate pages; `workday.ts` retains each page before requesting the next, so later failures preserve partial results and stay incomplete.

- Catalog portability: tests must be independent of sibling modules; `server.test.ts` declares its manual-field fixture inline. Iren cards without a town use `SearchInput.location`; the Parere prompt takes qualifications only from the supplied profile.

- `e2e/hold.ts` pauses every fake source: cancellation before the first collection must not insert partial rows that change later equal-score ordering.

- `e2e/root/lavoro/server.ts` seeds applications that earlier specs can mutate; Candidature checks independent of status use `?candidature=all`, since the default pending segment may no longer contain the seeded row.
- `--repeat-each` over the whole `lavoro.spec.ts` is not a valid check: the second pass meets the first pass's archived postings and changed applications and fails in cascade (2026-12-02: pass 1 green, 87 failures after). Repeat single tests with `-g` instead.

- `config.ts`: source scopes stay under `search.<site>` and are required when enabled globally or by a query override; personal geographic/employer defaults are forbidden. `harness.ts` supplies explicit invented source scopes for fixtures.

- `ingest.ts`: incomplete non-blacklisted rows bypass the known-URL cache on rediscovery. Repair them in place only after recovering text (including card text); failed retries preserve the entire saved row and related state. Complete rows remain known. A source missing flag may indicate a partial abstract (Iren/Oracle), so text alone must not clear it.

- `mail-check.ts` prunes old unlinked read markers outside the configured windows plus 30 days, preserves unresolved proposal references, and expires resolved proposals by creation age after 90 days. Recheck application existence after model awaits before links/proposals are written. Imported date-only values and mail search boundaries use local calendar days.

- `server.ts` tracks collection/prova and automatic Pareri with `deps.trackJob`; core cancellation must abort the same controller as the module action. `ui.tsx` activities claim the matching `jobAction` so the ball keeps one rich entry. Pass the injected clock to `sameCompanyApplications` so company badges and application lists age together.

- Job output is readable by paired devices: Pareri logs contain aggregate counts and `opinionFailure` categories only, never posting keys, companies, roles, verdicts or provider response text.

- Collection/prova and Pareri activity links open `/desk/system?tab=jobs` for progress, logs and cancellation; result links continue to open Ricerca.

- `server.ts` debounces MailCapability events for configured accounts; events during an active mail check coalesce into one follow-up. Close unsubscribes and clears both event and fallback timers before awaiting work.

- `server.ts` derives `JobRow.hasCv` from one live candidature-folder scan per list request; `openCvFolder` revalidates it. Both directory and PDF realpaths must stay inside the candidature root, including when an escaping directory links its PDF back inside. Never send filesystem paths to the client.

- `key.ts` owns `agencySites` and alias normalization; future agency sources must extend that set. `ingest.ts` only upgrades unexcluded, unapplied agency rows accepted in the current run, preserving their key; historical similarity candidates exclude deleted/blacklisted rows and respect `maxAgeDays`. `dedupe.ts` is fixture-tested read-only unless `--apply`, with applied rows always protected.
- Catalog refresh resets the managed source checkout. Do not refresh while that checkout has implementation edits or unpushed commits; sync only from the source checkout to the installed module.

- `source-request.ts` shares bounded requests, pacing and sanitized errors across RSS, Altamira, SMAT and the explicit SuccessFactors unified listing mode. Existing SuccessFactors HTML employers retain their request path; unified mode requires a locale and never guesses publication dates. `readDetail` combines every `itemprop=description` block because the first can be empty.
- `smat.ts` keeps multi-profile notices as incomplete summaries with their public PDF URL, never follows application/login links or borrows the search location. Closed archive rows count as a valid empty open listing; unknown layouts fail closed. `rss.ts` rejects missing XML root closes because linkedom otherwise repairs truncated feeds into apparently complete listings.

- `expand.ts` runs every registered `list` in `search.sites` once even when all queries override `sites`; the first matching query owns its limits, otherwise profile limits apply. Search and unregistered sources remain governed by query selection.

- `server.ts`: `shortlistPage` and legacy array `shortlist` share `tabOf(row, undefined, rules)` before slicing; key order seeds stable opinion/score/firstSeen ties. Skills follow `nextOffset` until null. Offsets apply to the current dataset, not a snapshot across collection/rule changes.

- `ui-timeline.tsx` keeps label/day columns at `w-library-col` and `w-agenda-tag`; all rows need identical track widths for a common pixels-per-day scale. Numeric spacing widths are inactive. The 4K normal/compact regression lives in `e2e/lavoro.spec.ts`.

- `mail-check.ts`: invalid markers are consumed until owner-only `mailCheck.retry({ id })`; their answer stores only an enumerated reason. `mailCheck.diagnostics` exports at most 50 ids/reasons, never mail metadata; unread is a latest-listing estimate, null for missing/truncated listings. Retry preserves marker identity and never clears a valid result.
- `cancellation.ts` bounds waits even if a capability ignores abort. Manual opinions and owner-started mail checks (`mailCheck.run`, `mailCheck.retry`) use the existing core jobs/controllers; automatic timer/event checks are not Jobs (the core keeps 100 Job rows, 48+ automatic runs a day would evict other history); persist only after the abort guard. Cancellation keeps completed rows and pre-model address links, discards the in-flight result, and suppresses queued mail rechecks. Late PDF/provider results must not write cache/opinion/mail rows.

- `stats.ts:weeklyApplications` projects unique application keys into half-open local Monday weeks using calendar arithmetic (DST included). Legacy import notes `data stimata` / `(data stimata)` and invalid/missing applied dates stay in the separate uncertain count; never substitute import or mail dates.

- `diagnostics.ts` owns collection evidence separately from `known_urls`: 14-day TTL and 10,000 detail rows, bounded deletion batches and owner-only keyset exports. Source/cache observations are not evaluations; missing historical evidence stays unknown/evicted. Reject `agentRequest` as well as non-loopback clients: approved agent contexts can carry a loopback client. Diagnostic failures must never change ingest decisions. Keep `prova` writes confined to diagnostics.

- `collect.ts` keeps active searches through ingestion, queued searches include reserved pool pauses, and waiting-site counts deduplicate source/pool reports. `server.ts` Job output whitelists aggregate scalars only: devices can read it. Never forward `Progress.site` or diagnostic payloads; incomplete diagnostic storage adds one fixed warning without changing intake status.
- `collect-memory.test.ts` measures entry counts and UTF-8 URL/key/serialized-card payload on fake clocks; `node --expose-gc --test` additionally reports sampled heap/RSS, post-collection retention and release after clearing sets. These are synthetic process measurements, not live collection peaks. Pools remain per-site; `ats` can cover several hosts. A global concurrency cap or host-level rate-limit key needs an owner decision, never an inferred test fix.

- `server.ts` exposes extraction snapshots through `extractionJobs`, with persisted account/Message-ID links only and removed postings absent. Snapshot revisions cover posting, application and ordered interviews. Owner-only application `notes`/`appliedAt` reject `agentRequest` even when its client is loopback.

- `ui-top-bar.tsx` uses `TabBarActions` for search/globe/advanced/status beside the tabs; segments and remaining controls occupy the second X2 row. Keep metadata truncated with full title and search usable at 1440; the private X2 regression measures all three Desk sizes. `ui-records.ts` emits semantic BadgeTone values for opinion/score, preserving plain application status badges.

- Lavoro accepts any slice in `config` on purpose and names `profileSchema` in `settingsSchema`.

- A page that draws a `PageSurface` without `ZoneTabs` (Lavoro's config error) gets no spacer either.

- Lavoro declares two hooks (collection with `searchesDone/Total`, Pareri with `done/(done+remaining)`), each following `onState` through its own client.

- Every Lavoro source step touches `config.ts` and `server.ts`; never run those steps in parallel, even under different owners.

- During core shutdown, module cleanup cancels and records an active collection before app.close completes.

- `meta.danger` is static: a mutation that is dangerous only for some inputs (Lavoro `setFlag` with `flag: 'applied', value: false`) cannot use it. It takes `confirmed: z.literal(true).optional()`, throws `PRECONDITION_FAILED` without it, and `FORBIDDEN` for an agent, so the agent path is the always-`danger` `deleteApplication`.

- The rule value field uses its own small combobox list (`ui-rules.tsx`, `ValueField`), never a native datalist: Chromium on Wayland opens that as a full-height separate window at the screen edge.

- `ingest.ts` uses `score.ts:passesTitle` before detail requests: a Stabile card with neither a developer title pass nor a positive Stabile title weight needs no fetch. Inline Stabile text still reaches scoring/near misses; incomplete-row repairs keep their earlier bypass.
- `inpa.ts` checks every page against optional `search.inpa.regionName` before accepting its cards. A mismatch rejects that page and retains prior pages as incomplete; absent identity evidence logs unknown, never guesses the numeric id/name mapping.

- `skills/colloquio/SKILL.md` keeps official facts, anecdotal selection reports and unresolved research separate. Missing search capability never authorizes shell/HTTP fallback or permission changes; trusted company identity must precede research, and posting/mail-subject URLs stay hostile. `skills/colloquio/SKILL.test.ts` guards this contract; `server-launcher.test.ts` independently pins both launcher argv and the full Claude mutation deny list.
- `server.ts:candidaturaClientArgs` is the only Lavoro client launcher helper; `openCandidatura` starts candidatura, not colloquio. Claude denies Hub mutations but does not deny native WebSearch/WebFetch; Codex emits workspace-write/on-request and a Hub MCP override without `--search`. Neither argv proves session search availability or disables inherited native tools. Interactive sessions depend on their own client policy; never promise browsing from these flags. Installed Claude help omits the emitted `default` permission mode from its choices, so launch compatibility needs separate qualification, not an automatic permission-mode substitution.
- `ui.tsx` keeps registry hooks/widgets eager; the desk page lives in lazy `ui-page.tsx` behind the existing loading skeleton. Keep page-only imports there so Deck does not download them; `e2e/lavoro-bundle.spec.ts` checks the request boundary in dev and production.

- Grouped Annunci shares the 500-row paging budget with flat views; flatten visible groups before slicing, then render only matching keys. Collapsed Fuori rows spend no budget; group totals and archive actions still refer to the full group. Load more advances by 500.

- `pool.ts` cancels queued and paused searches for a blocked site without cancelling other sites. `collect.ts` deduplicates whitelisted site/failure codes; `server.ts` throttles aggregate Job ticks. Never include provider errors, queries, URLs or card data in device-readable Job output.
- `iprogrammatori.ts` fetches unseen detail pages even when RSS contains an introductory paragraph; definition-list metadata and the requirements section are separate from that paragraph.

- LinkedIn pacing (owner, 2026-12-03): `search.linkedin.searchPauseSeconds` (default 60, `manual`) waits before every search after the first in one collection (`linkedin.ts`, per-signal `searches` count), on top of `minIntervalSeconds` between requests. The 12-02 and 12-03 runs lost the last search to `retry budget exhausted`; the pause trades about a minute per search for fewer 429s.
