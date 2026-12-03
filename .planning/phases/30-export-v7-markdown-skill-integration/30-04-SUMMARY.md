---
phase: 30-export-v7-markdown-skill-integration
plan: 04
subsystem: api
tags: [zod, vitest, fastify, export, conversation]

requires:
  - phase: 30-export-v7-markdown-skill-integration
    plan: 01
    provides: "ReviewExportV7RangeSchema/buildReviewExportV7Range, ExportCommentShape/refineExportComment, deliveryProjection(), the range registry's opt-in-gated prepare/finalize pattern, and the exported conversation fixture in tests/api/conversation-export.test.ts"
provides:
  - "ReviewExportV7PatchSchema / ReviewExportV7UncommittedSchema / ReviewExportV7StandaloneSchema (src/contracts/draft.ts): the three remaining V7 scope schemas, each strip-and-delegating to ReviewExportV3Schema/ReviewExportV5Schema/ReviewExportV6Schema respectively"
  - "ReviewExportV7Schema (src/contracts/draft.ts): the four-member union (Range|Patch|Uncommitted|Standalone) zodParseReviewExport dispatches schemaVersion===7 against; exported type ReviewExportV7 is its z.infer"
  - "stripConversationFields() (src/contracts/draft.ts): the one shared helper all four V7 refinements call to strip `conversation` and each comment's `replies`/`agent` before delegating to the prior-version schema (T-30-15)"
  - "buildReviewExportV7Patch / buildReviewExportV7Uncommitted / buildReviewExportV7Standalone (src/export/review-export.ts): the three remaining V7 builders, each delegating field assembly to its V3/V5/V6 counterpart"
  - "layerConversation() (src/export/review-export.ts): the one shared helper all four V7 builders call to layer conversation metadata + per-comment replies/delivery state onto a prior-version builder's `files`"
  - "Version-agreeing prepare/finalize at all four attached Finish sites in src/server/capabilities.ts (exact-patch, uncommitted, standalone registries now match the range registry plan 30-01 landed): prepare carries `document.schemaVersion` on the ready result, finalize asserts against that carried version instead of a hard-coded literal"
affects: [30-05]

actuals:
  tokens: 48000
  tasks: 2
  commits: 2
  plan_head_before: 2ab87ee3
  plan_head_after: 968b54ec3dca7a5d7e5c41e9a6db67c6b65c87d2

tech-stack:
  added: []
  patterns:
    - "Shared strip helper (T-30-15): stripConversationFields<T>(document) factors the conversation+replies+agent strip into one generic function all four V7 refinements call, so a later V7 field can't be stripped in three refinements and forgotten in the fourth."
    - "Shared conversation layering: layerConversation(files, acceptedDraft, delivery) factors the conversation-metadata + per-comment replies/delivery-state assembly into one function all four V7 builders call, mirroring the schema-side helper on the builder side."
    - "Public ReviewExport type stays ReviewExportV1-V6 + ReviewExportV7Range only (NOT the 4-member ReviewExportV7 union) — deliberate scope boundary so render-review-markdown.ts's existing schemaVersion===7 narrowing (range-only fields: comparison/drift/range) keeps type-checking untouched; zodParseReviewExport's schemaVersion===7 arm parses the full 4-member ReviewExportV7Schema for runtime correctness, then casts down to the public type at that one boundary. 30-05 is expected to widen render-review-markdown.ts's own narrowing and remove the cast."

key-files:
  modified:
    - src/contracts/draft.ts
    - src/export/review-export.ts
    - src/server/capabilities.ts
    - tests/unit/review-export.test.ts
    - tests/unit/__snapshots__/review-export.test.ts.snap
    - tests/api/conversation-export.test.ts

key-decisions:
  - "ReviewExportV7PatchSchema/V7UncommittedSchema/V7StandaloneSchema each insert `conversation: ConversationMetadataSchema` in the same position the range schema did (right after acceptedDraftRevision, before the scope-specific member), and each `summary.markdown` field matches its own prior version's exact type (ExportStringSchema.min(1).nullable() for patch/uncommitted/standalone vs V2's/range's more permissive SummaryMarkdownSchema.nullable()) rather than copying range's field verbatim."
  - "The public `ReviewExport` type is intentionally NOT widened to the 4-member V7 union — see tech-stack pattern above. This is a load-bearing scope boundary: 30-05 (which touches render-review-markdown.ts) is expected to widen it there and drop the cast in zodParseReviewExport."
  - "buildReviewExportV7Uncommitted/Standalone place `delivery: ConversationDeliveryInput` as the second-to-last parameter (after `drift`, before `exportedAt`), matching the range/patch builders' same relative positioning (delivery immediately before exportedAt) rather than inserting it earlier in the parameter list."

requirements-completed: [EXP-09, EXP-11]

coverage:
  - id: D1
    description: "All four scope shapes (range, exact patch, uncommitted, standalone) have a V7 schema and builder that validates by stripping conversation/reply/agent fields and delegating to that scope's own prior-version schema (D-02)."
    requirement: EXP-09
    verification:
      - kind: unit
        ref: "tests/unit/review-export.test.ts#ReviewExportV7Range contract / ReviewExportV7Patch contract / ReviewExportV7Uncommitted contract / ReviewExportV7Standalone contract"
        status: pass
    human_judgment: false
  - id: D2
    description: "Each of the four V7 scope documents has a pinned canonical byte snapshot, and the pre-existing V1-V6 snapshot pins from plan 30-01 are unchanged (0 deleted lines in the .snap diff)."
    requirement: EXP-09
    verification:
      - kind: unit
        ref: "tests/unit/review-export.test.ts#V1-V4 regression: all pre-existing review-export fixtures still parse and serialize unchanged (toMatchSnapshot('v7-range'|'v7-patch'|'v7-uncommitted'|'v7-standalone'))"
        status: pass
    human_judgment: false
  - id: D3
    description: "An attached Finish on an opted-in session completes (not canonicalizationFailure) and delivers V7 with the conversation present, in every one of the four scopes."
    requirement: EXP-09
    verification:
      - kind: integration
        ref: "tests/api/conversation-export.test.ts#attached exact-patch Finish / attached uncommitted Finish / attached standalone Finish > opted-in session delivers a canonical V7 document with per-message receipt and answered state"
        status: pass
    human_judgment: false
  - id: D4
    description: "An attached Finish on a session that did not opt in still delivers that scope's prior version (V3/V5/V6), byte-identically shaped, with no conversation member and no reply/agent member on any comment (D-01)."
    requirement: EXP-09
    verification:
      - kind: integration
        ref: "tests/api/conversation-export.test.ts#attached exact-patch Finish / attached uncommitted Finish / attached standalone Finish > a session that did not opt in still delivers V3/V5/V6..."
        status: pass
    human_judgment: false
  - id: D5
    description: "No attached finalize in any of the four registries hard-codes a schema version any more — all four assert the parsed document's schemaVersion against the version prepare carried on the ready result."
    requirement: EXP-09
    verification:
      - kind: other
        ref: "grep -v '^\\s*//' src/server/capabilities.ts | grep -cE \"schemaVersion !== (3|5|6)\" reports 0"
        status: pass
    human_judgment: false

duration: n/a
completed: 2026-12-03
status: complete
---

# Phase 30 Plan 04: V7 for the remaining three scopes, and self-consistent attached Finish everywhere

**Ships `ReviewExportV7PatchSchema`/`ReviewExportV7UncommittedSchema`/`ReviewExportV7StandaloneSchema` + their builders behind two shared helpers (`stripConversationFields`, `layerConversation`), and fixes all three remaining attached `finalize` sites to assert the version `prepare` actually carried instead of a hard-coded literal — closing a hidden failure mode where a V7 `prepare` paired with a `finalize` still demanding V3/V5/V6 would fail every conversation Finish as a silent `canonicalizationFailure`.**

## Accomplishments
- All four scope shapes now have a V7 form: `ReviewExportV7RangeSchema` (from 30-01) plus the three new `ReviewExportV7PatchSchema`/`ReviewExportV7UncommittedSchema`/`ReviewExportV7StandaloneSchema`, unioned as `ReviewExportV7Schema` and dispatched to from `zodParseReviewExport`'s `schemaVersion === 7` arm.
- One shared `stripConversationFields()` helper performs the strip-and-delegate for all four V7 refinements (T-30-15); one shared `layerConversation()` helper performs the conversation-metadata + per-comment replies/delivery-state assembly for all four V7 builders.
- `tests/unit/review-export.test.ts` pins a canonical byte snapshot for each of the four V7 scopes (`v7-range`, `v7-patch`, `v7-uncommitted`, `v7-standalone`) inside the existing regression test, plus four new describe blocks asserting each schema rejects an extra key, another scope's member, and a broken prior-version delegation. The `.snap` diff is +8/-0 lines — V1-V6 pins untouched.
- The exact-patch, uncommitted, and standalone registries in `src/server/capabilities.ts` now match the range registry's pattern from 30-01: `prepare` selects the V7 builder when `conversationCapable` is set, reads the delivery projection beside anchor verification (inside `prepare`, never before `settle`), and carries the emitted `schemaVersion` on the ready result; `finalize` asserts the parsed document's `schemaVersion` against that carried value instead of a hard-coded `3`/`5`/`6`.
- `tests/api/conversation-export.test.ts` gained three new describe blocks (one per remaining scope) proving both Finish outcomes end to end over real HTTP, reusing the shared `CONVERSATION_FIXTURE_REPLY_IDS` from 30-01 and two new local helpers (`runOptedInConversationFinish`, `runNotOptedInConversationFinish`) factoring the identical HTTP sequence out of three copies.
- Fixed a pre-existing latent bug (Rule 1) in the uncommitted registry: building the uncommitted export scope with `baseCommitOid: scope.baseCommitOid` left an explicit `baseCommitOid: undefined` key on the object for `sourceKind: 'unstaged'` sessions (which carry no base commit), which `canonicalizeReviewExport` rejects outright (`"Canonical JSON accepts only I-JSON primitives..."`) — this crashed **every** unstaged attached Finish, V5 or V7, not just the new V7 path. Fixed by omitting the key entirely when undefined, matching the schema's own optional-field contract.

## Task Commits
1. **Task 1: V7 for exact patch, uncommitted and standalone** - `ffcc7755` (test)
2. **Task 2: Every attached Finish agrees with itself about the version** - `968b54ec` (feat)

## Files Created/Modified
- `src/contracts/draft.ts` - `stripConversationFields()`, `ReviewExportV7PatchSchema`/`ReviewExportV7UncommittedSchema`/`ReviewExportV7StandaloneSchema`, `ReviewExportV7Schema` union, new type exports; `ReviewExportV7RangeSchema`'s own refinement refactored onto the shared helper; public `ReviewExport` type deliberately kept at `ReviewExportV7Range` (not the union) — see key-decisions
- `src/export/review-export.ts` - `layerConversation()` shared helper; `buildReviewExportV7Patch`/`buildReviewExportV7Uncommitted`/`buildReviewExportV7Standalone`; `buildReviewExportV7Range` refactored onto the shared helper; `zodParseReviewExport`'s `schemaVersion === 7` arm now parses `ReviewExportV7Schema` and casts to the public `ReviewExport` type
- `src/server/capabilities.ts` - exact-patch/uncommitted/standalone registries' attached `prepare`/`finalize` now opt-in-gated and schema-version-agreeing, matching the range registry; uncommitted registry's scope-building Rule 1 fix
- `tests/unit/review-export.test.ts` / `tests/unit/__snapshots__/review-export.test.ts.snap` - four new V7 describe blocks, four new snapshot pins added to the existing regression test
- `tests/api/conversation-export.test.ts` - three new attached-Finish describe blocks (exact-patch/uncommitted/standalone) plus their app-builder and shared-sequence helpers

## Decisions Made
See `key-decisions` in frontmatter: the public `ReviewExport` type boundary (not widened to the 4-member union, to keep `render-review-markdown.ts` untouched and type-checking), the `conversation` field position in each new schema, and the `delivery` parameter position in the two four-argument-plus-delivery builders.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Uncommitted export scope carried an explicit `baseCommitOid: undefined` for unstaged sessions**
- **Found during:** Task 2, running the new `attached uncommitted Finish` integration tests
- **Issue:** `src/server/capabilities.ts`'s uncommitted registry built `uncommittedScope` as `{ sourceKind, baseCommitOid: scope.baseCommitOid, pathspecs, reviewKey, snapshotChain }`. For `sourceKind: 'unstaged'` sessions, `scope.baseCommitOid` is `undefined`, so the object literal carried an own `baseCommitOid: undefined` key. `canonicalizeReviewExport`'s `serializeCanonicalJson` enumerates every own key via `Object.keys()` and throws `TypeError: Canonical JSON accepts only I-JSON primitives, arrays, and objects.` on any `undefined` value — this crashed `prepare` for **every** unstaged attached Finish, the pre-existing V5-only path included, not just the new V7 path this plan adds. It had never been caught because no prior committed test exercised an unstaged attached Finish end-to-end.
- **Fix:** Changed the construction to `{ sourceKind, ...(scope.baseCommitOid === undefined ? {} : { baseCommitOid: scope.baseCommitOid }), pathspecs, reviewKey, snapshotChain }` — omits the key entirely rather than setting it to `undefined`, matching `UncommittedExportScopeSchema`'s own optional-field contract (`baseCommitOid: GitObjectIdSchema.optional()`).
- **Files modified:** `src/server/capabilities.ts`
- **Verification:** `npx vitest run tests/api/conversation-export.test.ts tests/api/uncommitted-session.test.ts` exits zero; the new "opted-in"/"not opted in" uncommitted Finish tests (both exercising `sourceKind: 'unstaged'`) pass.
- **Committed in:** `968b54ec` (Task 2 commit)

---

**Total deviations:** 1 auto-fixed (Rule 1 — pre-existing bug surfaced by new test coverage, not introduced by this plan's changes). No scope creep.

## Issues Encountered
- Widening the internal `ReviewExportV7Schema` union to all four scopes initially broke `npm run typecheck:tests:node` in `src/export/render-review-markdown.ts`, whose existing `schemaVersion === 7` branch reads range-only fields (`comparison`/`drift`/`range`) and can no longer be narrowed to just `ReviewExportV7Range` once the union has four members sharing the same `schemaVersion: 7` literal (TypeScript cannot discriminate members that share their discriminant value). Resolved per the plan's own success criterion ("`render-review-markdown.ts` is untouched") by keeping the *public* `ReviewExport` type unwidened (see key-decisions) rather than editing that consumer — left as an explicit, documented boundary for 30-05 to widen when it touches Markdown rendering for the new scopes.
- The exact-patch scope's Finish test initially failed with a 409 (`scopeInvalid`) because the mocked `GroundedExactPatch` fixture has no real on-disk content at `snapshotParent`, and `materializePatchSnapshot`'s default drift observation compares against the real filesystem when `observePatchTarget` is omitted. Fixed by passing `observePatchTarget: async () => false` in the test's app builders (matching the existing pattern in `tests/api/exact-patch.test.ts`'s own `buildApp`), not a production-code change.

## User Setup Required
None - no external service configuration required.

## Next Phase Readiness
- 30-05 (Markdown + skill integration) can bind to: the four V7 schema/type/builder names, `ReviewExportV7Schema` (the 4-member union) for any code that needs to inspect any V7 document regardless of scope, and the now-uniform ready-result shape `{ kind: 'ready', bytes, revision, schemaVersion }` at all four attached Finish sites.
- 30-05 is expected to widen `render-review-markdown.ts`'s own `schemaVersion === 7` narrowing to cover all four V7 scopes (not just range) and, once it does, can drop the `as unknown as ReviewExport` cast in `zodParseReviewExport` and widen the public `ReviewExport` type to the full `ReviewExportV7` union — see the documented boundary comments in `src/contracts/draft.ts` and `src/export/review-export.ts`.
- `src/export/render-review-markdown.ts` and `src/server/export-store.ts` are unmodified by this plan, per its own success criteria.

---
*Phase: 30-export-v7-markdown-skill-integration*
*Completed: 2026-12-03*
