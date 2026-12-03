---
phase: 30-export-v7-markdown-skill-integration
plan: 01
subsystem: api
tags: [zod, vitest, fastify, export, conversation]

requires:
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 04
    provides: "ackedCursor/lastCheckedAt bookkeeping in src/server/conversation.ts, MAX_CONCURRENT_WAITERS, the liveness() precedent this plan's deliveryProjection() mirrors at message granularity"
provides:
  - "ReviewExportV7RangeSchema / ReviewExportV7Range / ConversationMetadataSchema (src/contracts/draft.ts): V7 range export with ordered replies, per-message agent delivery state, strip-and-delegate validation to ReviewExportV2Schema"
  - "ExportCommentShape / refineExportComment (src/contracts/draft.ts): the extracted shape+refinement ExportCommentSchema now composes from, reused by the V7 comment schema without duplicating a field"
  - "buildReviewExportV7Range (src/export/review-export.ts): delegates field assembly to buildReviewExportV2, layers conversation metadata + per-message replies/agent flags"
  - "ConversationDeliveryInput (src/export/review-export.ts): { sessionId, lastCheckedAt, receivedMessageIds }"
  - "deliveryProjection() on ConversationCoordinator (src/server/conversation.ts): { lastCheckedAt: string | null, receivedMessageIds: ReadonlySet<string> }, reading the coordinator's own ackedCursor internally"
  - "LogEntry.messageId / RecordAcceptedInput.replyId (src/server/conversation.ts): per-message identity in the event log"
  - "conversation-export.test.ts exported fixtures: CONVERSATION_FIXTURE_REPLY_IDS, conversationFixtureReplies(), conversationFixtureDelivery()"
affects: [30-04, 30-05]

actuals:
  tokens: 32000
  tasks: 2
  commits: 2
  plan_head_before: 829c8bdc
  plan_head_after: 4dde758d998980329026233b8a752b2d8c909e9b

tech-stack:
  added: []
  patterns:
    - "Shape+refinement extraction (Pattern 1, 30-RESEARCH.md): ExportCommentShape (const field map) + refineExportComment (named superRefine body), ExportCommentSchema = z.strictObject(ExportCommentShape).superRefine(refineExportComment) — moved verbatim, no field added, so V1-V6 bytes are provably unaffected"
    - "Strip-and-delegate validation: ReviewExportV7RangeSchema.superRefine strips conversation + per-comment replies/agent, re-parses the rest against ReviewExportV2Schema with schemaVersion forced to 2"
    - "Opt-in-gated builder selection inside draftStore.settle's prepare, never before settle, so received/answered reflect the exact revision Finish freezes (Pitfall 3)"

key-files:
  created:
    - tests/api/conversation-export.test.ts
  modified:
    - src/contracts/draft.ts
    - src/export/review-export.ts
    - src/server/conversation.ts
    - src/server/capabilities.ts
    - src/server/routes.ts
    - tests/unit/review-export.test.ts
    - tests/unit/__snapshots__/review-export.test.ts.snap

key-decisions:
  - "V7 dispatch in zodParseReviewExport is a single schemaVersion===7 arm against ReviewExportV7RangeSchema (not yet a union) — 30-04 turns this into a discriminated union across range/patch/uncommitted/standalone when it adds the other three scope schemas."
  - "deliveryProjection() is synchronous (no I/O): it derives receivedMessageIds purely from the in-memory log and ackedCursor already held by the coordinator closure, exactly like liveness()'s per-thread derivation but at message granularity."
  - "LogEntry.messageId is populated for every kind (including 'resolved'/'reopened', where it equals threadId) to keep the type total; deliveryProjection() only ever reads it for 'comment'/'reply' entries, so the unused value for resolve/reopen is inert."
  - "The V1-V4 regression test's title still reads 'V1-V4 regression' even though the same block now also pins v5/v6 (and will later anchor v7 too in 30-04/30-05's work). This is deliberate (30-RESEARCH.md Pitfall 6 / the plan's own instruction): Vitest keys every snapshot by test title, so renaming it would silently re-baseline the v1-v4 keys at the exact moment they were meant to become authoritative. The title under-describes its scope on purpose; this note is the record of that discrepancy."

patterns-established:
  - "buildReviewExportV{N}Range-style V7 builders delegate shared field assembly to the matching V{existing} builder, then layer only the new fields — do not reconstruct the comparison/drift/summary/counts logic a second time."
  - "A server-side opt-in capability flag (conversationCapable) gates which builder prepare() calls; finalize() asserts parsed.schemaVersion against the schemaVersion the ready result itself carried, never a hard-coded literal."

requirements-completed: [EXP-09, EXP-11]

coverage:
  - id: D1
    description: "V1-V6 canonical export bytes are pinned (adding V5/V6 to the existing V1-V4 snapshot block) before any contract file is touched, proving the shape extraction in Task 2 is inert."
    requirement: EXP-09
    verification:
      - kind: unit
        ref: "tests/unit/review-export.test.ts#V1-V4 regression: all pre-existing review-export fixtures still parse and serialize unchanged"
        status: pass
    human_judgment: false
  - id: D2
    description: "An attached range Finish on a session whose stdin request opted in (conversationCapable) delivers a canonical V7 document with ordered replies and per-message received/answered state; the same Finish on a non-opted-in session still delivers V2 with no conversation or reply field."
    requirement: EXP-09
    verification:
      - kind: integration
        ref: "tests/api/conversation-export.test.ts#attached range Finish (D-01, D-02, D-03) > opted-in session delivers a canonical V7 document with per-message receipt and answered state"
        status: pass
      - kind: integration
        ref: "tests/api/conversation-export.test.ts#attached range Finish (D-01, D-02, D-03) > a session that did not opt in still delivers V2, byte-identically shaped, with no conversation or reply field"
        status: pass
    human_judgment: false
  - id: D3
    description: "Every developer-authored message (the comment and its developer replies) carries received/answered derived from the coordinator's acknowledged-cursor bookkeeping, never stored in the draft; a V7 document is schema-rejected if an agent reply carries delivery state, a developer reply omits it, replies run out of order, an unknown key is present, or the stripped form is not a valid V2 export."
    requirement: EXP-11
    verification:
      - kind: unit
        ref: "tests/api/conversation-export.test.ts#buildReviewExportV7Range (D-02, D-03) > carries ordered replies with per-message receipt and answered state"
        status: pass
      - kind: unit
        ref: "tests/api/conversation-export.test.ts#ReviewExportV7RangeSchema validation (D-01, D-02, T-30-01, T-30-04)"
        status: pass
    human_judgment: false

duration: n/a
completed: 2026-12-03
status: complete
---

# Phase 30 Plan 01: V7 range export foundations and the first opt-in Finish

**Freezes V1-V6 export bytes under an extended snapshot pin, then ships `ReviewExportV7RangeSchema` / `buildReviewExportV7Range` and a per-message delivery projection so an opted-in attached range Finish delivers canonical V7 with ordered replies and received/answered state, while a non-opted-in Finish stays byte-identical V2.**

## Accomplishments
- V1-V6 canonical export bytes are now pinned under `toMatchSnapshot('v1'..'v6')` in the existing regression test, added to (never rewritten) — 0 deleted lines in the `.snap` diff.
- `ExportCommentSchema` is now composed from an extracted `ExportCommentShape` const + `refineExportComment` function, moved verbatim with no field added — the V1-V6 pin proves this refactor is inert.
- `ReviewExportV7RangeSchema` validates by stripping `conversation` and each comment's `replies`/`agent`, then delegating to `ReviewExportV2Schema` — a document whose stripped form is invalid V2 is rejected.
- `src/server/conversation.ts` gained per-message identity in its event log (`LogEntry.messageId`, `RecordAcceptedInput.replyId`) and a synchronous `deliveryProjection()` that never lets the opaque acknowledged cursor cross the coordinator boundary.
- The range registry's attached Finish (`src/server/capabilities.ts`) selects `buildReviewExportV7Range` vs `buildReviewExportV2` on `options.conversationCapable`, reading the delivery projection inside `prepare` (beside anchor verification, never before `settle`); `finalize` now asserts the parsed document's `schemaVersion` against the one `prepare` carried, instead of a hard-coded `2`.
- `tests/api/conversation-export.test.ts` proves both Finish outcomes end to end over real HTTP (`createSessionApp` + `app.inject`), plus 9 schema/builder-level cases, and exports a reusable conversation fixture for 30-04/30-05.

## Task Commits
1. **Task 1: Freeze V5/V6 export bytes** - `aba02748` (test)
2. **Task 2: One conversation range session, opt-in to V7 on stdout** - `4dde758d` (feat)

## Files Created/Modified
- `tests/unit/review-export.test.ts` / `tests/unit/__snapshots__/review-export.test.ts.snap` - V5/V6 snapshot pins added to the existing V1-V4 regression block
- `src/contracts/draft.ts` - `ExportCommentShape`/`refineExportComment` extraction; `ExportAgentDeliverySchema`, `ExportConversationReplySchema`, `ExportConversationCommentSchema`, `ExportConversationFileSchema`, `ConversationMetadataSchema`, `ReviewExportV7RangeSchema`; `ReviewExport` union extended
- `src/export/review-export.ts` - `ConversationDeliveryInput`, `answeredAfter`, `buildReviewExportV7Range`; `zodParseReviewExport` gained the `schemaVersion === 7` arm
- `src/server/conversation.ts` - `LogEntry.messageId`, `RecordAcceptedInput.replyId` (optional), `ConversationDeliveryProjection` type, `deliveryProjection()`
- `src/server/capabilities.ts` - range registry's attached `prepare`/`finalize` now opt-in-gated and schema-version-agreeing
- `src/server/routes.ts` - the one `recordAccepted(` call site now forwards `replyId` for `addReply` mutations
- `tests/api/conversation-export.test.ts` (new) - schema/builder/integration coverage + the exported conversation fixture

## Exported surfaces 30-04/30-05 bind to

**Contracts (`src/contracts/draft.ts`):**
```ts
export const ConversationMetadataSchema = z.strictObject({
  sessionId: z.string().min(1),
  lastCheckedAt: z.string().datetime().nullable(),
}).readonly();

export const ReviewExportV7RangeSchema = z.strictObject({
  schemaVersion: z.literal(7),
  kind, exportedAt, acceptedDraftRevision,
  conversation: ConversationMetadataSchema,
  comparison, drift, summary,           // identical shape to ReviewExportV2Schema's
  files: z.array(ExportConversationFileSchema).readonly(),  // comments carry ordered replies[] + agent
  counts: ExportCountsSchema,           // counts comments only — replies are never counted
  range: RangeReviewScopeSchema,
}).superRefine(/* strip conversation + per-comment replies/agent, delegate to ReviewExportV2Schema */).readonly();

export type ReviewExportV7Range = z.infer<typeof ReviewExportV7RangeSchema>;
export type ConversationMetadata = z.infer<typeof ConversationMetadataSchema>;
export type ReviewExport = ReviewExportV1 | ... | ReviewExportV6 | ReviewExportV7Range;
```
Each comment's `agent: { received: boolean; answered: boolean }` is always present; each reply's `agent` is present **iff** `author === 'developer'` (enforced by `ExportConversationReplySchema`'s own `superRefine`).

**Builder (`src/export/review-export.ts`):**
```ts
export interface ConversationDeliveryInput {
  readonly sessionId: string;
  readonly lastCheckedAt: string | null;
  readonly receivedMessageIds: ReadonlySet<string>;  // comment ids and reply ids, never a cursor
}

export function buildReviewExportV7Range(
  snapshot: AcceptedReviewSnapshotV1,
  range: RangeReviewScope,
  delivery: ConversationDeliveryInput,
  exportedAt: string,
): ReviewExportV7Range
```
30-04's patch/uncommitted/standalone V7 builders should copy this exact shape: delegate to the matching `buildReviewExportV{2,3,5,6}`, then layer `conversation` + per-comment `replies`/`agent` from the accepted draft's own `replies[]` — never reconstruct comparison/drift/summary/counts a second time.

**Coordinator (`src/server/conversation.ts`):**
```ts
export type ConversationDeliveryProjection = Readonly<{
  readonly lastCheckedAt: string | null;
  readonly receivedMessageIds: ReadonlySet<string>;
}>;
// On ConversationCoordinator:
deliveryProjection: () => ConversationDeliveryProjection;
```
Reads the coordinator's own `ackedCursor` (the same acknowledged-cursor identifier `liveness()` already compares against, landed in Phase 28-04) and `lastCheckedAt` internally — `deliveryProjection()` is synchronous (no I/O: it is a pure derivation over the in-memory `log` + `ackedCursor`, exactly like `liveness()`'s per-thread derivation, just at message granularity) and never lets either cross the boundary itself; only the resulting message-id set and the nullable timestamp do (T-30-02).

**Ready-result shape (`src/server/capabilities.ts`, range registry's attached `prepare`):**
```ts
return { kind: 'ready' as const, bytes, revision: acceptedDraft.revision, schemaVersion: document.schemaVersion };
```
`finalize` now checks `document.schemaVersion !== prepared.schemaVersion` (was a hard-coded `!== 2`) — the emitted version travels with the prepared result instead of being re-asserted as a literal.

**Conversation fixture (`tests/api/conversation-export.test.ts`, exported for 30-04/30-05 to import rather than restate):**
```ts
export const CONVERSATION_FIXTURE_REPLY_IDS = { developerFirst, agent, developerTrailing } as const;
export function conversationFixtureReplies(): DraftReply[]        // one thread: dev reply → agent answer → trailing unanswered dev reply
export function conversationFixtureDelivery(overrides = {}): ConversationDeliveryInput  // acks the comment + first dev reply only
```

## Decisions Made
- V7 is a single schema (`ReviewExportV7RangeSchema`) at this point, not yet a union — `zodParseReviewExport`'s `schemaVersion === 7` arm parses directly against it. 30-04 is expected to widen this to a discriminated union once the other three scope schemas land.
- `deliveryProjection()` is synchronous; it does not read the draft store, matching the research doc's "derived, never stored" principle and keeping the prepare-time read (Pitfall 3) cheap and race-free with respect to `settle`.
- `LogEntry.messageId` is populated even for `resolved`/`reopened` events (set to the thread id) to keep the type non-optional and total; `deliveryProjection()` only reads it for `comment`/`reply` kinds, so the value is simply unused for the other two.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `RecordAcceptedInput.replyId` made optional instead of required**
- **Found during:** Task 2, running `npm run typecheck:tests:node`
- **Issue:** The plan's action text implies adding `replyId` to `RecordAcceptedInput`; an initial required `replyId: string | undefined` (a required key whose value may be `undefined`) broke every pre-existing `recordAccepted({...})` call site in `tests/unit/conversation-log.test.ts` and `tests/api/conversation-liveness.test.ts` (landed by Phase 28, out of this plan's file list) that never supplied it.
- **Fix:** Changed the field to `readonly replyId?: string` (truly optional) so every existing call site typechecks unchanged, while the two call sites this plan touches (`src/server/routes.ts`, `src/server/conversation.ts`'s own `reply()`) still pass it explicitly.
- **Files modified:** `src/server/conversation.ts`
- **Verification:** `npm run typecheck:tests:node` exits 0; `tests/unit/conversation-log.test.ts` and `tests/api/conversation-liveness.test.ts` unchanged and still green.
- **Committed in:** `4dde758d` (Task 2 commit)

**2. [Rule 1 - Bug] Test's `agentSession` mock widened to the full `AgentSessionResponse` shape**
- **Found during:** Task 2, running `npm run typecheck:tests:node`
- **Issue:** `tests/api/conversation-export.test.ts`'s `agentSession` mock initially returned only `{ sessionId }`; `AgentSessionResponseSchema`/`AgentSessionResponse` also require `mode` and `status`.
- **Fix:** Mock now returns `{ sessionId, mode: 'revisions', status: 'active' }`.
- **Files modified:** `tests/api/conversation-export.test.ts`
- **Verification:** `npm run typecheck:tests:node` exits 0.
- **Committed in:** `4dde758d` (Task 2 commit)

---

**Total deviations:** 2 auto-fixed (both Rule 1/3 — type correctness, caught by typecheck before any test ran). No scope creep.

## Issues Encountered
None beyond the two typecheck-caught deviations above.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- 30-04 (patch/uncommitted/standalone V7 + Markdown) can copy `buildReviewExportV7Range`'s delegation shape verbatim for the other three scopes, widen `ReviewExport`'s `schemaVersion === 7` dispatch into a discriminated union, and import `conversationFixtureReplies()`/`conversationFixtureDelivery()` from `tests/api/conversation-export.test.ts` rather than restating the fixture.
- 30-05 (skill integration) has the full exit-status/field-name surface it needs already landed in Phase 28-04 and this plan; no further server-side surface is expected from that plan.
- `src/server/export-store.ts` is unmodified, per this plan's own success criterion — V7 stays stdout-delivery-only.

---
*Phase: 30-export-v7-markdown-skill-integration*
*Completed: 2026-12-03*
