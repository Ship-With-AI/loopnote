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

# Phase 26 Security Audit — Reply Data Model & Draft Mutation

## Verdict

**SECURED.** All 4 declared threat IDs resolve to `MITIGATED`. No implementation gap blocks shipment; no high-severity finding.

## Threat Verification

| Threat ID | Status | Category | Code evidence |
|---|---|---|---|
| T-26-01 | MITIGATED | Spoofing | `src/contracts/api.ts:77-83` defines the browser-facing `addReply` request as a `strictObject` with no `author` field; a client-supplied `author` is an unrecognized key and fails `safeParse` with 400 (proved by `tests/api/draft.test.ts` "accepts addReply when conversationCapable..." — the `spoofed` request asserts 400). The developer route hardcodes `replyAuthor: 'developer'` at the call site (`src/server/routes.ts:455`), never reading it from `request.body`. `src/draft/mutate-draft.ts:117-152`'s `addReply` case takes `replyAuthor` only as the function's 4th parameter, never from the parsed `mutation` object. |
| T-26-02 | MITIGATED | Elevation of privilege | `src/server/routes.ts:449-452` gates the `addReply` branch on `capabilities.conversationCapable !== true` → `403 conversationUnavailable` before any mutation reaches the store. `src/server/capabilities.ts:182,227` declare the flag optional and off by default (`undefined` unless explicitly passed); all four registry factories (`:559,856,1213,1581`) only pass it through verbatim from `options.conversationCapable` — none sets it implicitly. No CLI flag or route in this phase can set it; only test wiring (`tests/api/draft.test.ts`'s `buildApp(..., true)`) does. Proved by `tests/api/draft.test.ts` "rejects addReply without the conversationCapable capability". |
| T-26-03 | MITIGATED | Tampering | The 500-reply-per-thread cap is enforced server-side, independent of client input, in `src/draft/mutate-draft.ts:125,132` (`replies.length >= MAX_REPLIES_PER_THREAD` → `replyLimitExceeded`) and mirrored as a hard schema ceiling in `src/contracts/draft.ts:151,161` (`z.array(DraftReplySchema).max(500)`). Reply bodies reuse `CommentBodySchema` (`src/contracts/draft.ts:18-21,137`), bounding them to the same ≤100,000-character, non-blank rule already enforced for comments. Proved by `tests/unit/draft-mutations.test.ts` "rejects the 501st addReply on one thread". |
| T-26-04 | MITIGATED | Denial of service | The cross-thread reply-id collision scan (`src/draft/mutate-draft.ts:120-123`) is `O(comments × replies-per-comment)`, bounded by the pre-existing `ReviewDraftV1Schema` caps of 10,000 comments (`src/contracts/draft.ts:179`, unchanged) and 500 replies per thread (`:151,161`). No new unbounded loop, recursion, or externally-controlled iteration count was introduced; the bound is the same order of magnitude as the pre-existing `addComment` anchor-uniqueness scan (`mutate-draft.ts:24`, unchanged). |

## Focused Boundary Checks

### Client-supplied author (the core trust boundary this phase adds)

- `DraftMutationRequestSchema`'s `addReply` member (`src/contracts/api.ts:76-82`) is a `strictObject` naming exactly `type`, `expectedRevision`, `commentId`, `replyId`, `body` — Zod's `strictObject` rejects any additional key, so `author` cannot ride along even as dead data; the request is rejected outright (400) rather than silently stripped.
- `DraftMutationSchema`'s `addReply` member (`src/contracts/draft.ts:693`) is equally strict for the server-internal mutation shape.
- The only place `author` enters a persisted reply is `src/draft/mutate-draft.ts:134` (`author: replyAuthor`), where `replyAuthor` is a function parameter supplied by `src/server/draft-store.ts:345` from `input.replyAuthor`, which in turn is supplied by `src/server/routes.ts:455` as the literal `'developer'` — a compile-time constant, not a runtime value derived from the request body.
- `DraftReplySchema` (`src/contracts/draft.ts:133-140`) still validates `author` against `ReplyAuthorSchema` (`'developer' | 'agent'`) on every read, so a hand-edited or legacy on-disk draft with an invalid author value fails to load rather than being silently trusted.

### Reply-id reuse and idempotency

- `src/draft/mutate-draft.ts:120-129` distinguishes "same id, same thread" (idempotent — returns `applied` with the draft unchanged, no new reply created) from "same id, different thread" (`invalidTarget`). Neither path lets a client overwrite or duplicate another thread's reply, and neither depends on any value the client can forge beyond the ids it already owns from its own prior request.

### Conversation feature gate

- `conversationCapable` is a capability-registry-level flag, not a request-level or session-storage-level one — it cannot be toggled by any browser request in this phase. The only route that reads it (`src/server/routes.ts:450`) is the existing authenticated `/api/draft/mutations` route, already behind the existing bearer-token session check; this phase adds no new unauthenticated surface.

## Accepted Risks

None. Every declared threat resolved to `MITIGATED` with no residual risk requiring acceptance.

## Unregistered Flags

None. `26-01-SUMMARY.md` contains no `## Threat Flags` section or unmatched threat flag.

## Scoped Verification

`npx vitest run tests/unit/draft-mutations.test.ts tests/unit/draft-schema.test.ts tests/api/draft.test.ts` passed: 3 files, 73 tests. This exercises the author-spoofing rejection, the `conversationCapable` gate, the 500-reply cap, and the cross-thread id-collision check directly. The full repository gate (`npx vitest run --no-file-parallelism`, 95 files / 1022 tests) also passed, confirming no regression elsewhere.
