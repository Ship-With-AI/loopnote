---
phase: 26-reply-data-model-draft-mutation
verified: 2026-12-02
status: passed
score: 16/16 locked decisions implemented; 2/2 requirements satisfied; 3/3 roadmap success criteria met
covered_files:
  - .planning/phases/26-reply-data-model-draft-mutation/26-01-PLAN.md
  - src/contracts/api.ts
  - src/contracts/draft.ts
  - src/draft/mutate-draft.ts
  - src/server/capabilities.ts
  - src/server/draft-store.ts
  - src/server/routes.ts
  - src/web/App.vue
  - src/web/model/review-draft-state.ts
covered_digest: v4:sha256:b5f0f062a4d2c6d336d9e368f847afa32d093b51301e31dbfa2a32801cd9d04a
---

# Phase 26 — Reply Data Model & Draft Mutation — Independent Verification

This is a from-scratch re-derivation against the actual diff (`git diff 7cee200..f3f3db3 -- src`), not a review of the prior agent's own `26-VERIFICATION.md`. Every truth below was checked against live code and re-run tests in this session.

## Validation runs (this session)

| Command | Result |
|---|---|
| `npx vitest run tests/unit/draft-mutations.test.ts tests/unit/draft-schema.test.ts tests/api/draft.test.ts tests/unit/review-export.test.ts` | PASS — 59 tests, 0 failures |
| `npm run typecheck:tests` (`tsc` node + `vue-tsc` web) | PASS, exit 0 |
| `npm run build:web` | PASS, exit 0 |
| `npx playwright test tests/e2e/inline-comment-threads.spec.ts` | PASS — 7/7 |

## Roadmap success criteria (ROADMAP.md Phase 26)

1. **"Developer can resolve and reopen a comment thread that has replies, exactly as for a thread without replies."** VERIFIED — `resolveComment`/`reopenComment` cases in `mutate-draft.ts` are untouched by this phase's diff (no new guard added to them); `addReply`'s own reopen path (`mutate-draft.ts` `addReply` case) only fires for a developer reply to a resolved comment, leaving the existing resolve/reopen mutations exactly as they were for threads with or without replies.
2. **"An agent reply to a resolved thread is accepted, the thread remains resolved, and it is flagged as having a new reply."** VERIFIED — `addReply` case: `if (candidate.state === 'resolved' && replyAuthor === 'developer') { reopen } else { keep state/resolvedAt, append reply }` — an agent reply on a resolved comment takes the `else` branch, preserving `state: 'resolved'`/`resolvedAt`, and the new reply's `createdAt` is `> resolvedAt`, which is the derivable "has new reply" flag per D-07 (no stored field; confirmed no new persisted property was added to `DraftCommentSchema` beyond `replies`). `tests/unit/draft-mutations.test.ts` line ~254 exercises exactly this ("Agent answers while resolved") and the suite passes.
3. **"Deleting a comment that has replies is refused with a message pointing to Resolve; comments without replies still delete, with Undo, as today."** VERIFIED — `mutate-draft.ts` `deleteComment`/`editComment` cases both gain `if ((comment.replies?.length ?? 0) > 0) return { kind: 'threadHasReplies' }` ahead of the unchanged original body; `routes.ts` maps `threadHasReplies` to HTTP 409; `App.vue`'s `mutateReview` adds a `request.type === 'deleteComment' && result.kind === 'threadHasReplies'` branch that un-hides the comment via `locallyHiddenCommentIds` and calls `announce(...)` with a message pointing at resolving instead. The existing 5s delayed-delete/Undo path for replyless comments is untouched (diff shows only an added branch, no modification to the pre-existing delete/Undo code). `tests/api/draft.test.ts` line ~430/439 and the new Playwright test (line 556) both pass.

## Requirement ownership

| Requirement | Verdict | Evidence |
|---|---|---|
| THREAD-15 | SATISFIED | Covered by roadmap SC 1+2 above; reducer logic in `mutate-draft.ts`, tests in `draft-mutations.test.ts`. |
| THREAD-16 | SATISFIED | Covered by roadmap SC 3 above; reducer guards, route mapping, client restore, tests across unit/API/E2E layers. |

No orphaned requirements: REQUIREMENTS.md maps only THREAD-15/16 to Phase 26, both claimed by 26-01-PLAN.md's `requirements:` frontmatter.

## D-01..D-16 (26-CONTEXT.md) — independently checked against code

| Decision | Verdict | Evidence (code, not narrative) |
|---|---|---|
| D-01 caller-supplied reply id, idempotent same-thread retry, cross-thread id = `invalidTarget` | VERIFIED | `mutate-draft.ts` `addReply`: `existsOnAnotherThread` check → `invalidTarget`; `replies.some(... === mutation.replyId)` → `{ kind: 'applied', draft: current }` unchanged. `ReplyIdSchema = /^reply_[0-9a-f-]{36}$/u` in `draft.ts`. |
| D-02 reply body = `CommentBodySchema` | VERIFIED | `DraftReplySchema.body: CommentBodySchema` in `draft.ts`. |
| D-03 500-reply cap, distinguishable failure | VERIFIED | `MAX_REPLIES_PER_THREAD = 500` in `mutate-draft.ts`; `replies.length >= MAX_REPLIES_PER_THREAD → { kind: 'replyLimitExceeded' }`; schema also caps `.max(500)` independently in `draft.ts`. |
| D-04 reply shape `id/author/body/createdAt`, immutable | VERIFIED | `DraftReplySchema` strictObject with exactly those 4 fields; no mutation case edits or removes an existing reply (`addReply` only appends). |
| D-05 author from trusted server arg, never request body | VERIFIED | `DraftMutationSchema`'s `addReply` variant and `DraftMutationRequestSchema`'s `addReply` variant both omit `author` (strictObject, so an extra `author` key fails `.parse`); `applyDraftMutation`'s 4th param `replyAuthor?: ReplyAuthor`; `routes.ts` hardcodes `replyAuthor = 'developer'` at the route-handler call site, never reading it off `requestMutation.data`. |
| D-06 agent reply to resolved thread stays resolved | VERIFIED | `addReply`'s `else` branch (condition is `state === 'resolved' && replyAuthor === 'developer'`, so `replyAuthor === 'agent'` always takes `else`), preserves `state`/`resolvedAt`. |
| D-07 "has new reply" derived, not stored | VERIFIED | No new field beyond `replies` was added to `DraftCommentSchema` (diff confirms only `replies: z.array(...).optional()` added to both arms — no `hasUnseenReply` or similar). Derivable via `resolvedAt < replies[].createdAt`. |
| D-08 developer reply to resolved reopens atomically | VERIFIED | Same `addReply` branch: destructures out `resolvedAt`, sets `state: 'open'`, `updatedAt: timestamp`, appends reply — all in one `ReviewDraftV1Schema.parse` call (atomic, single return). |
| D-09 developer can resolve anytime; later replies follow D-06/D-08 | VERIFIED | `resolveComment` case is unmodified by this phase's diff — no new precondition referencing reply state was added to it. |
| D-10 delete refused with `threadHasReplies` | VERIFIED | Guard added to `deleteComment` case in `mutate-draft.ts`; `DraftMutationFailureKind` extended; `routes.ts` `mutationResponse` maps `threadHasReplies` → HTTP 409. |
| D-11 Undo race restores hidden comment + notice | VERIFIED | `App.vue` `mutateReview` branch described above, plus new Playwright test intercepting the deleteComment response with `threadHasReplies` (409) and asserting the comment reappears and the announcement fires. Ran this exact spec in this session — PASS. |
| D-12 edit refused with `threadHasReplies` | VERIFIED | Identical guard added to `editComment` case. |
| D-13 developer route rejects `addReply` until capability opt-in | VERIFIED | `routes.ts`: `else if (type === 'addReply') { if (capabilities.conversationCapable !== true) return 403 conversationUnavailable }`; `conversationCapable` is `?: true` (absent = falsy) on all four capability-registry factories (`createCapabilityRegistry`, `createExactPatchCapabilityRegistry`, `createUncommittedCapabilityRegistry`, `createStandaloneCapabilityRegistry`) — confirmed by direct `git diff` inspection, each only forwards `options.conversationCapable`, never defaults it to `true`. Only test code sets it. |
| D-14 no `schemaVersion` bump | VERIFIED | Diff does not touch `CURRENT_DRAFT_SCHEMA_VERSION`; `replies` field is `.optional()` with no `.default(...)` anywhere in the diff. |
| D-15 byte-identical drafts/exports with no replies | VERIFIED | `git diff 7cee200..f3f3db3 -- src/export/review-export.ts tests/unit/__snapshots__/review-export.test.ts.snap` is **empty** — the export builder and its golden snapshot were not touched by this phase at all, and `tests/unit/review-export.test.ts` passes unchanged in this session's run. `tests/unit/draft-schema.test.ts` additionally proves a comment with no replies round-trips with `'replies' in parsed === false`. |
| D-16 exhaustive switch replacing `default: break` | VERIFIED | `mutate-draft.ts` diff: old `switch` had `default: break` (silent no-op); new code ends `default: { const exhaustive: never = mutation; throw new Error(...) }`. `npm run typecheck:tests` (which type-checks against the same `DraftMutation` union) passes in this session, proving the `never` assignment type-checks against the current union with `addReply` included. |
| Claude's discretion (failure-kind names, validation location) | RECORDED | `threadHasReplies`, `replyLimitExceeded`, `conversationUnavailable` — distinguishable, descriptive names, used consistently across `draft.ts`'s absence (not needed there), `mutate-draft.ts`, `draft-store.ts`, `api.ts`, `routes.ts`. Reply-id uniqueness / chronological-order validation implemented in `ReviewDraftV1Schema.superRefine`, confirmed present in the diff. |

## Anti-pattern scan (changed files)

`grep -n -E "TBD|FIXME|XXX|TODO|HACK|PLACEHOLDER"` across all 8 changed `src/` files: no matches. No debt markers, no stub patterns.

## Phase boundary check

Diff touches only the 8 files declared in `26-01-PLAN.md`'s `files_modified` (minus the test files, which are not under `src/`). No agent-credential, session-discovery, CLI, conversation-UI, or export-V7 code appears in the diff — confirms the phase stayed inside its declared boundary.

## Human verification needed

None. Every must-have truth is backed by a passing, behavior-exercising automated test (unit reducer tests for state transitions, API-layer tests for route/capability wiring, Playwright for the one in-scope client behavior change) that this session re-ran and observed pass — not inferred from the prior agent's narrative.

## Overrides

None applied; no deviations found.

## Gaps

None. All ROADMAP success criteria, both requirements, and all 16 locked decisions are independently confirmed VERIFIED against live code and passing focused test runs performed in this verification session.
