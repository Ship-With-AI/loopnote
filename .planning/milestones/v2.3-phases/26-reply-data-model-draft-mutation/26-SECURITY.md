---
phase: 26-reply-data-model-draft-mutation
audited: 2026-12-02
status: secured
asvs_level: 1
blocking_threshold: high
threats_total: 4
threats_closed: 4
threats_open: 0
unregistered_flags: 0
---

# Phase 26 Security Audit — Reply Data Model & Draft Mutation (independent re-audit)

> This supersedes the prior `26-SECURITY.md`, which was authored by the same agent
> that wrote the implementation. Every claim below was re-derived from the code at
> `git diff 7cee200..HEAD -- src` (includes review-fix commits `329e293`, `fbfcee1`,
> `5f37bf1`), not copied from that document.

## Verdict

**SECURED.** All 4 declared threat IDs close against the code as it stands after the
review-fix commits. No open high-or-above finding. ASVS L1 depth applied: each
mitigation verified present in the cited file at the correct boundary (schema
rejection before the trusted-value assignment, capability check before the store
call, auth hook before the route handler).

## Threat Verification

| Threat ID | Status | Category | Severity | Disposition | Evidence |
|---|---|---|---|---|---|
| T-26-01 | CLOSED | Spoofing | high | mitigate | Author never sourced from the request body on any path that persists it. |
| T-26-02 | CLOSED | Elevation of privilege | high | mitigate | `conversationCapable` is off by default on every capability-registry factory; no production call site sets it. |
| T-26-03 | CLOSED | Tampering | medium | mitigate | 500-reply cap and reply-body size bound enforced server-side, independent of client input. |
| T-26-04 | CLOSED | Denial of service | low | mitigate | Cross-thread collision scan and idempotent-retry handling are both bounded; a repeated identical `addReply` performs zero disk I/O and no revision churn. |

### T-26-01 — Author spoofing (never from request body)

- `DraftMutationRequestSchema`'s `addReply` member (`src/contracts/api.ts:76-83`) is a
  `strictObject` naming exactly `type, expectedRevision, commentId, replyId, body`; an
  `author` key on the wire is an unrecognized property and fails `safeParse` outright
  (400), not silently stripped. `DraftMutationSchema`'s internal `addReply` member
  (`src/contracts/draft.ts:693`) is equally strict.
- The route never reads an author from the parsed body: `src/server/routes.ts:407`
  declares `let replyAuthor: 'developer' | undefined;` and `:455` is the only
  assignment, a literal `replyAuthor = 'developer';` inside the `addReply` branch —
  a compile-time constant, not a value derived from `requestMutation.data`.
- `src/server/draft-store.ts:345` forwards `input.replyAuthor` (the trusted value the
  route constructed) into `applyDraftMutation`. The reducer
  (`src/draft/mutate-draft.ts:118`) throws if `replyAuthor === undefined` — there is no
  code path where a reply is persisted without the server-supplied value.
- `DraftReplySchema` (`src/contracts/draft.ts:133-139`) still validates `author`
  against `ReplyAuthorSchema` (`'developer' | 'agent'` only, `:17`) on every read, so a
  hand-edited on-disk draft with a forged author value fails to load (see "draft-on-
  disk validation" below) rather than being trusted silently.
- **Re-verified against review-fix regressions:** CR-01 (`329e293`) changed the
  *view* schema (`DraftCommentViewSchema`, `src/contracts/api.ts:97,108`) to also
  carry `replies`, so `GET /api/draft` round-trips a persisted reply without 500ing —
  this view schema is read-only output shaping and does not add a second input path
  for `author`; it reuses `DraftReplySchema` for validation, the same strict shape.
- Test evidence: `tests/api/draft.test.ts:392-393` POSTs `{ ...payload, author: 'agent'
  }` and asserts `400`; the accompanying test (`:375`) asserts the persisted reply's
  `author` is `'developer'` even though the request body never names an author.

### T-26-02 — `conversationCapable` default-off on every session factory

Grepped every capability-registry factory in `src/server/capabilities.ts` (there are
exactly 4, matching the 4 session kinds the app creates):

| Factory | Options type declares flag | Registry object passes it through |
|---|---|---|
| `createCapabilityRegistry` | `:182` | `:559` — `conversationCapable: options.conversationCapable` |
| `createExactPatchCapabilityRegistry` | `:227` (shared `CapabilityRegistry` type) | `:856` |
| `createUncommittedCapabilityRegistry` | (shared type) | `:1213` |
| `createStandaloneCapabilityRegistry` | (shared type) | `:1581` |

Every one of the 4 passthroughs is a verbatim `options.conversationCapable` — none
synthesizes, defaults, or hardcodes `true`. `rg "conversationCapable:\s*true"
src/` (production tree) returns zero matches; the only places that set it to `true`
are test fixtures (`tests/api/draft.test.ts:85,112` — `buildApp(..., true)`). No CLI
flag, env var, or constructor in this phase's diff wires a production `true` value;
Phase 27 is explicitly the phase that will add the real opt-in (per `26-01-PLAN.md`
objective).

The route gate itself (`src/server/routes.ts:450-452`) runs before any mutation
touches the store: `if (capabilities.conversationCapable !== true) return reply
.code(403).send(...conversationUnavailable...)`. This is a strict equality check
against the literal `true`, not a truthy check, so `undefined` (the default) denies.

Test evidence: `tests/api/draft.test.ts:349` — "rejects addReply without the
conversationCapable capability".

### T-26-03 — Input bounds (reply body, 500 cap, reply id format)

- `ReplyIdSchema` (`src/contracts/draft.ts:16`): `z.string().regex(/^reply_[0-9a-f-]
  {36}$/u)` — rejects any id not shaped like `reply_<uuid-like>`, closing the format
  bound asked for in this audit's focus list.
- Reply body reuses `CommentBodySchema` (same ≤100,000-char, non-blank bound already
  enforced for top-level comments) at both the mutation-contract layer
  (`src/contracts/draft.ts:693`, `src/contracts/api.ts:82`) and the persisted-shape
  layer (`DraftReplySchema`, `:137`).
- The 500-cap is enforced in two independent places, not just documentation: the
  schema ceiling `z.array(DraftReplySchema).max(500)` (`src/contracts/draft.ts:151,
  161`; mirrored in the view schema `src/contracts/api.ts:97,108`) and the reducer's
  own runtime check `src/draft/mutate-draft.ts:133` (`replies.length >=
  MAX_REPLIES_PER_THREAD` with `MAX_REPLIES_PER_THREAD = 500` at `:15`) which runs
  *before* the array would ever reach the schema parse, returning
  `replyLimitExceeded` rather than relying on the parse to reject an oversized array
  after the fact.
- Per-thread reply-id uniqueness and chronological `createdAt` ordering are enforced
  at load/write time by `ReviewDraftV1Schema`'s `superRefine` (`src/contracts/draft.ts`
  ~198-220, added this phase), independent of the reducer's own in-memory collision
  check.

### T-26-04 — DoS via idempotent retries

- Cross-thread id collision scan (`src/draft/mutate-draft.ts:121-124`) is `O(comments
  × replies-per-comment)`, bounded by the pre-existing 10,000-comment cap and the
  500-reply-per-thread cap — no unbounded iteration count is reachable from client
  input.
- **Re-verified against WR-01 (`5f37bf1`):** a *repeated* `addReply` with a replyId
  the thread already holds (the realistic retry-after-timeout case for an idempotent
  write) is the one case that could have turned into a disk-write amplification
  primitive. The reducer (`src/draft/mutate-draft.ts:126-129`) returns the caller's
  own `current` draft object *by reference* on that path. The store
  (`src/server/draft-store.ts:349-353`) checks `applied.draft === current` and, if so,
  returns `{ kind: 'accepted', draft: current }` **without bumping `revision` or
  calling `commit()`** — confirmed by reading the code, not inferred from the
  changelog. This closes the DoS surface the prior (self-authored) audit asserted
  only via its 500-cap argument, not via this specific identity check. Test evidence:
  `tests/api/draft-atomicity.test.ts` (per `26-REVIEW-FIX.md` WR-01) asserts zero
  `open()` filesystem calls and an unchanged revision on a repeated `addReply`.

## Focused Boundary Check — Undo-race client logic cannot resurrect or hide a comment improperly

This is new client logic added across the base commits and the CR-02 fix
(`fbfcee1`), not present in the prior audit's scope at all (the prior audit predates
the fix and only covered the server-side threat register).

- `resolveDeleteConflict(latestComments, commentId)`
  (`src/web/model/review-draft-state.ts`) is a **pure function over the server's own
  authoritative `revisionConflict.latest` draft** — it never consults client-local
  state to decide the outcome. The three outcomes (`alreadyDeleted`,
  `retryDelete`, `threadHasReplies`) are derived solely from whether the target
  comment still exists in the server's `latest` snapshot and whether it has replies
  there.
- `mutateReview`'s conflict branch (`src/web/App.vue`, around the `if (request.type
  === 'deleteComment')` block) only ever calls `revealLocallyHiddenComment` (restore
  visibility) — there is no code path in this branch that re-hides or deletes a
  comment client-side without a corresponding server-confirmed `accepted` or
  `threadHasReplies`/`revisionConflict` response. A comment can only leave the
  locally-hidden set, never re-enter it, from this logic.
- The one-shot retry guard (`deleteRetryAvailable = true` parameter, defaulted
  `false` on the recursive call) prevents an infinite client-driven retry loop: a
  second conflict on the same delete always falls through to "restore and park,"
  never retries again. This closes a potential client-side amplification loop
  against the server (bounded to exactly one extra request per delete).
- The retry, when it does fire, resends the *same* `deleteComment` mutation with the
  server-supplied `result.actualRevision` — it cannot be redirected to delete a
  different comment or resurrect a different one; `request.commentId` is unchanged
  from the original user-initiated request, not reconstructed from attacker-
  controlled state.
- Net effect: the comment a user is actually viewing and the comment the server's
  canonical draft actually holds can never diverge in a way that hides a reply-
  bearing comment from the developer or silently resurrects a legitimately deleted
  one — the server's `latest`/`actualRevision`/`kind` fields are the sole source of
  truth consulted.

## Focused Boundary Check — No new route reachable without the session token

- `/api/draft/mutations` (which the `addReply` branch lives inside,
  `src/server/routes.ts:446-456`) is registered via `registerSessionRoutes(app,
  capabilities)` (`src/server/app.ts:163` et al.), and every one of the app's 4
  session-creation paths calls `registerSessionSecurity(app, options)`
  (`src/server/app.ts:158`) **before** `registerSessionRoutes`. That function
  installs a global Fastify `onRequest` hook (`src/server/security.ts:113-140`) that
  runs for every request, checks `host`/`origin` match the bound loopback target,
  and for any `isApiRequest` path requires `hasBearerToken(...)` (or the narrow
  image-route query-token carve-out, which `IMAGE_ROUTE_PATTERN` restricts to exactly
  `/api/files/:id/image` — `addReply`'s URL does not match it) — otherwise `401`.
- This hook is unmodified by Phase 26's diff (not in the file list of `git diff
  7cee200..HEAD -- src`); the `addReply` branch is a new `else if` inside an
  already-registered, already-guarded handler, not a new route registration. No new
  unauthenticated surface is introduced.

## Focused Boundary Check — Draft-on-disk validation of replies (corrupt/tampered drafts fail explicitly)

- `classifyDraft` (`src/server/draft-loader.ts:125-168`), the sole entry point that
  turns raw bytes on disk into a usable draft, runs `ReviewDraftV1Schema.safeParse
  (value)` at `:157`. On failure it returns `invalidState(...)` (`kind: 'invalid'`
  with the Zod issues attached, bounded/redacted via `bounded(...)`) — never a
  partially-trusted or defaulted draft.
- Because `ReviewDraftV1Schema` now includes (this phase): `DraftReplySchema`'s
  strict shape (id format, `author` enum, body bound, `createdAt` ISO datetime), the
  `max(500)` array ceiling, and the `superRefine` per-thread uniqueness/chronological-
  order check — any of the following corruptions in a hand-edited or tampered draft
  file fail to parse and surface as `invalid`, not silently accepted: a reply with a
  non-`reply_` id, an `author` outside `{developer, agent}`, a duplicate reply id
  within one thread, out-of-order `createdAt` values, or more than 500 replies on one
  thread.
- `draft-store.ts:456` performs the same `ReviewDraftV1Schema.safeParse(parsed)` on
  the recovery path, so a tampered draft cannot re-enter through drift/recovery
  handling either.

## Unregistered Flags

None. `26-REVIEW-FIX.md` documents three code-review findings (CR-01, CR-02, WR-01)
that were fixed before this audit; none describes attack surface outside the
declared threat register — CR-01/CR-02 are correctness bugs in already-declared
mitigations (view-schema omission, race-condition branch not firing on the real
concurrency path) and WR-01 is a resource-amplification bug inside the already-
declared T-26-04 disposition. No `## Threat Flags` section exists in any phase
output for 26.

## Accepted Risks

None. Every declared threat closes to `CLOSED` with code evidence; no residual risk
requires acceptance at ASVS L1.

## Divergence From the Prior (Self-Authored) Audit

The prior document's evidence (`src/server/routes.ts:455`, `src/draft/mutate-
draft.ts:117-152`, etc.) was re-checked line-by-line against the current tree and
found accurate in substance, but it predates three correctness fixes
(`329e293`/`fbfcee1`/`5f37bf1`) that changed line numbers and added the view-schema
replies field, the `resolveDeleteConflict` pure function, and the idempotent-retry
disk-write-avoidance check cited above. This audit re-derives every citation against
`HEAD` rather than trusting the prior line numbers, and adds three boundary checks
(Undo-race abuse, route auth coverage, on-disk tamper handling) the prior document
did not explicitly scope.

## Scoped Verification

Evidence drawn from reading `src/contracts/draft.ts`, `src/contracts/api.ts`,
`src/draft/mutate-draft.ts`, `src/server/draft-store.ts`, `src/server/capabilities.ts`,
`src/server/routes.ts`, `src/server/security.ts`, `src/server/draft-loader.ts`,
`src/server/app.ts`, `src/web/App.vue`, `src/web/model/review-draft-state.ts`,
`src/web/model/comment-groups.ts`, and `tests/api/draft.test.ts` directly, plus
`git diff 7cee200..HEAD -- src` for the full phase delta (base + 3 review-fix
commits). No test suite was re-run as part of this audit (code-presence/placement
verification only, per ASVS L1 scope); `26-REVIEW-FIX.md` records the gate results
for the fix commits (`npx vitest run ...` 152 passed, `npm run build:node`/
`typecheck:web`/`typecheck:tests` clean, Playwright 8 passed).
