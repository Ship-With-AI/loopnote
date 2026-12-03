---
phase: 29-conversation-ui
audited: 2026-12-03
status: secured
asvs_level: 1
blocking_threshold: high
threats_total: 20
threats_closed: 20
threats_open: 0
unregistered_flags: 0
---

# Phase 29 Security Audit — Conversation UI

> Threat register assembled from the `<threat_model>` blocks in all five plan
> files (`29-01-PLAN.md` … `29-05-PLAN.md`). No `## Threat Flags` section
> exists in any of the five SUMMARY.md files — no new attack surface was
> flagged during execution. Every claim below is re-derived directly from the
> phase's `feat/test(29-*)` commits (`git log --oneline 2be4d27..HEAD -- src
> tests`), not copied from the plans' mitigation-plan prose. `T-29-SC`
> (supply-chain, identical across all five plans) is deduplicated into one
> row, consistent with the Phase 28 precedent.

## Verdict

**SECURED.** All 20 unique threat rows (19 numbered plan-authored IDs plus
one deduplicated `T-29-SC` supply-chain row) close against the code as it
stands. `threats_open: 0` — nothing at or above the `high` blocking
threshold is open, and the two `low`/`accept` rows (T-29-07, T-29-13) have no
code-level mitigation to verify beyond the design choice itself, which the
implementation matches.

### Explicit cross-checks requested for this audit

- **Agent-authored reply bodies reach the DOM only through
  `renderMarkdownPreview()`'s hardened pipeline:** every `v-html` binding of
  a message/reply body in the phase (`ThreadMessages.vue:79`,
  `SummarySection.vue:235`'s `preview` computed at `SummarySection.vue:43`)
  calls the single shared renderer (`src/web/model/markdown-preview.ts:167`),
  which disables raw HTML (`html: false`, line 8), restricts link schemes to
  `https:`/`mailto:` (`validateLink`, line 15) and forces
  `target=_blank rel="noopener noreferrer"` on every link (lines 16-20), and
  swaps remote images for an inert text span instead of an `<img>` tag
  (`renderer.renderer.rules.image`, lines 142-157). `CommentsTab.vue`'s tab
  rows bind `reply.body`/`comment.body` as plain `{{ }}` text interpolation
  only (`CommentsTab.vue:154,173,194`) — no `v-html` exists in that file.
  Proven end-to-end against the packed production build: a script tag, an
  `onerror` image, and a `javascript:` link in a real agent reply all render
  inert, the good link keeps its hardening attributes, and no console error
  fires (`tests/e2e/conversation-reply.spec.ts:306-330`).
- **Revision probe and liveness routes are browser-token only and
  conversation-gated; agent token denied:** both routes are registered only
  `if (capabilities.conversation !== undefined)` (`routes.ts:274-316`) and
  sit outside `/api/agent/*`, so `security.ts:73`'s `AGENT_ROUTE_PATTERN`
  classifies them against the browser token only (`security.ts:140-144`).
  Directly tested: browser token 200s, agent token 401 with the generic
  denial envelope, and the route itself 404s outside a conversation-capable
  session (`tests/api/conversation-revision.test.ts:123-152`).
- **Probe never does a second expensive read path (no blob reads):** the
  revision handler calls only `draftStore.loadState()` and returns the
  revision, building no draft view and verifying no anchor
  (`routes.ts:308-313`). Proven, not just read: a real test counts object
  reads and shows the probe causes zero while a full `/api/draft` read on
  the same fixture causes at least one (`tests/api/conversation-revision.
  test.ts:154-173`).
- **The browser never sends `author`:** the browser-facing `addReply`
  mutation schema is a `strictObject` with exactly `{type, expectedRevision,
  commentId, replyId, body}` — no `author` field is schema-legal
  (`contracts/api.ts:78-84`) — and the route hardcodes `replyAuthor =
  'developer'` for every browser-originated reply (`routes.ts:631`),
  never reading an author from the request body.
- **No token in URLs beyond the existing launch fragment:** both new client
  methods (`getConversationRevision`, `getConversationLiveness`) call
  `requestJson(path, 'GET', 'session')` (`client.ts:197-209`), which sends
  the token only as an `Authorization` header; neither appears in the
  URL-token query-param path (`security.ts:92-99`'s `IMAGE_ROUTE_PATTERN`
  exception, pre-existing and unchanged by this phase — `git log
  --oneline 2be4d27..HEAD -- src/server/security.ts` is empty).
- **Poll cannot be driven into a tight loop by server responses:** the
  interval is a single fixed `window.setInterval(tickWhenVisible,
  intervalMs)` at a constant 2000ms (`useConversationPolling.ts:49,76`) —
  nothing in a tick's success or failure path adjusts `intervalMs` or
  reschedules the timer; a failed tick is swallowed by a bare `catch` and
  the *next* regularly-scheduled tick (≤2s later) simply retries
  (`useConversationPolling.ts:52-60`). No response content can shrink or
  accelerate this cadence. Proven live: a forced-failing probe produces no
  console error/banner/toast and the poll keeps ticking at its normal cadence
  until it succeeds again (`tests/integration/conversation-polling.
  spec.ts:511-526`).

## Threat Verification

| Threat ID | Status | Category | Severity | Disposition | Evidence |
|---|---|---|---|---|---|
| T-29-01 | CLOSED | Information disclosure | high | mitigate | `SessionConversationCapabilitySchema = z.strictObject({ enabled: z.literal(true) })` (`contracts/api.ts:500-502`) — one literal boolean, extra keys fail parse. Read only via `session.value?.conversation?.enabled === true` (`App.vue:237`). |
| T-29-02 | CLOSED | Elevation of privilege | high | mitigate | `message.body` renders only through `renderMarkdownPreview()` bound to `v-html` (`ThreadMessages.vue:79`); shared hardened renderer disables raw HTML (`markdown-preview.ts:8`). |
| T-29-03 | CLOSED | Tampering | medium | mitigate | `conversationEnabled` reads `session.value?.conversation?.enabled` only (`App.vue:237`) — no route-behavior/404 inference. |
| T-29-18 | CLOSED | Information disclosure | medium | mitigate | `ConversationRevisionProbeResponseSchema` is `discriminatedUnion('kind', [strictObject({kind:'current',revision}), strictObject({kind:'missing'})])` (`contracts/api.ts:491-496`) — no comment/cursor/token field possible. Response-shape test: `tests/api/conversation-revision.test.ts:104-121`. |
| T-29-19 | CLOSED | Denial of service | medium | mitigate | Handler calls only `draftStore.loadState()`, no anchor verification/draft-view build (`routes.ts:308-313`). Zero-object-read proof vs. a draft read that causes ≥1 read on the same fixture: `tests/api/conversation-revision.test.ts:154-173`. |
| T-29-SC | CLOSED | Tampering | high | mitigate | Not triggered — `git diff --stat 2be4d27..HEAD -- package.json package-lock.json` is empty; no package installed by any of the 5 plans. |
| T-29-04 | CLOSED | Elevation of privilege | high | mitigate | Same single `v-html`-bound `renderMarkdownPreview()` call site (`ThreadMessages.vue:79`); real-process e2e asserts a `<script>`/`onerror` payload in an agent reply renders inert under the production CSP, link hardening attributes intact (`tests/e2e/conversation-reply.spec.ts:306-327`). |
| T-29-05 | CLOSED | Information disclosure | medium | mitigate | Remote images render as an inert `<span>` text node, never an `<img>` (`markdown-preview.ts:142-157`); every link forced `target=_blank rel="noopener noreferrer"` (lines 16-20) — unchanged, no second renderer introduced (`git log --oneline 2be4d27..HEAD -- src/web/model/markdown-preview.ts` shows no Phase 29 commit touching this file). |
| T-29-06 | CLOSED | Tampering | high | mitigate | `addReply` request schema has no `author` field, `strictObject` (`contracts/api.ts:78-84`); `routes.ts:631` hardcodes `replyAuthor = 'developer'` for the browser route, never read from the request. |
| T-29-07 | CLOSED | Denial of service | low | accept | Documented accepted risk: reply cap enforced server-side only; UI renders the cap notice instead of a composer (no client-side rate limit added, matching the design choice declared in `29-02-PLAN.md`). |
| T-29-08 | CLOSED | Denial of service | medium | mitigate | One `setInterval` at fixed 2000ms, gated on `options.enabled` and `document.visibilityState === 'visible'` (`useConversationPolling.ts:49,62-63,73-76`); revision short-circuit `if (!forceRefresh && !revisionChanged) return;` skips the draft read/merge entirely (`App.vue:866-867`). Zero-draft-request-on-unchanged-revision proven live: `tests/integration/conversation-polling.spec.ts:397-405`. |
| T-29-09 | CLOSED | Information disclosure | medium | mitigate | Failed tick swallowed by a bare `catch {}` with no logging (`useConversationPolling.ts:57-59`); no `console.*` call exists anywhere in the polling/liveness path. Proven live — zero console entries (besides the expected HTTP 500 network log) on a forced probe failure: `tests/integration/conversation-polling.spec.ts:511-520`. |
| T-29-10 | CLOSED | Tampering | medium | mitigate | `getConversationRevision()` throws `SessionClientError` on a schema-parse failure before returning (`client.ts:197-202`), which the composable's `catch` turns into a dropped tick — `onTick`/merge never runs on a parse failure. |
| T-29-11 | CLOSED | Tampering | high | mitigate | `conversationPollTick` calls `reviewState.observe(projected)` (never `accept()`), which drops the merge when a mutation is pending or a conflict is held (`App.vue:874-875`). Proven live end-to-end: a tick arriving mid-mutation performs no merge, and the dropped reply merges on the next tick after the mutation resolves (`tests/integration/conversation-polling.spec.ts:407-432`). |
| T-29-12 | CLOSED | Elevation of privilege | high | mitigate | Tab rows bind `{{ reply.body }}`/`{{ comment.body }}` as plain text interpolation (`CommentsTab.vue:154,173,194`); no `v-html` exists anywhere in `CommentsTab.vue`. |
| T-29-13 | CLOSED | Information disclosure | low | accept | Documented accepted risk: rows are single-line/ellipsized per the UI-SPEC, panel's own scroller owns overflow (design choice declared in `29-04-PLAN.md`, matched by the implementation). |
| T-29-14 | CLOSED | Information disclosure | high | mitigate | Browser calls `getConversationLiveness()` on `/api/conversation/liveness` via the session token only (`client.ts:204-209`), never an `/api/agent/*` route. Real-process e2e asserts the agent token is absent from browser console output and from both of the session CLI process's stdout/stderr streams (`tests/e2e/conversation-reply.spec.ts:332-345`). |
| T-29-15 | CLOSED | Spoofing | medium | mitigate | `getConversationLiveness()` parses the response through `ConversationLivenessSchema.safeParse` and throws on failure (`client.ts:204-209`); `App.vue:840`'s `catch` treats that identically to a fetch failure (`conversationLivenessFailures += 1`) — never enters the derivation with unparsed data. |
| T-29-16 | CLOSED | Information disclosure | low | mitigate | `deriveLivenessDisplay` returns `{kind:'none'}` (render nothing) when `payload === undefined` (pre-first-success) and `{kind:'unavailable'}` once `consecutiveFailures >= FAILURE_THRESHOLD` (= 3) (`conversation-liveness.ts:42,54,56-58`). |
| T-29-17 | CLOSED | Elevation of privilege | high | mitigate | Same packed-build e2e as T-29-04: script/`onerror`/`javascript:` payload in an agent reply renders inert, zero console error, good link keeps hardening attributes, under the real production CSP (`tests/e2e/conversation-reply.spec.ts:306-330`). |

## Unregistered Flags

None. No `## Threat Flags` heading exists in any of
`29-01-SUMMARY.md` … `29-05-SUMMARY.md`.
