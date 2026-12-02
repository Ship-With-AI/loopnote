---
phase: 26-reply-data-model-draft-mutation
verified: 2026-12-02
status: passed
score: 16/16 locked decisions implemented; 2/2 requirements accounted for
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

# Phase 26 — Reply Data Model & Draft Mutation Verification

## Goal verdict

**Functional goal achieved.** A comment can hold a durable, ordered reply thread (`DraftReplySchema`); `addReply` exists in the mutation contract and reducer with the full resolve/reopen/delete/edit legality matrix from `26-CONTEXT.md`; the developer mutation route is wired end to end but stays rejected (`conversationUnavailable`) until a `conversationCapable` capability opt-in exists — which Phase 27 will supply. No visible UI was added beyond the one in-scope delete/Undo race fix (D-11).

No UI-SPEC gate applies to this phase: `26-CONTEXT.md` states "this phase has no new visible UI beyond restoring a hidden comment on `threadHasReplies` (D-11)"; that one client change is covered below and in `tests/e2e/inline-comment-threads.spec.ts`, not a UI-SPEC/UI-REVIEW cycle. Human verification is **not applicable** for this phase.

## Validation run

| Command | Result | Evidence |
|---|---|---|
| `npm run build:node` (`tsc --project tsconfig.json`) | PASS | Exited 0 — includes the exhaustive-switch `never` check over `DraftMutation` compiling clean. |
| `npm run typecheck:web` (`vue-tsc --project tsconfig.web.json`) | PASS | Exited 0. |
| `npm run typecheck:tests` | PASS | Both `typecheck:tests:node` and `typecheck:tests:web` exited 0. |
| `npx vitest run --no-file-parallelism` | PASS | 95 test files, 1022 tests passed. 0 failures. (The known `token-contract.test.ts` Vite-dev-server-reload flake, documented in `STATE.md`, only reproduces under default file-parallelism and is avoided by this exact command.) |
| `npm run build:web` then `npx playwright test tests/e2e/inline-comment-threads.spec.ts` | PASS | 7/7 Chromium tests passed, including the new `threadHasReplies` delete-race test and every pre-existing test in the file, unchanged. |

## Requirement ownership

| Requirement | Owning plan | Verdict |
|---|---|---|
| THREAD-15 | 26-01 | VERIFIED — `tests/unit/draft-mutations.test.ts` "a developer reply to a resolved comment reopens it..." and "an agent reply to a resolved comment keeps it resolved and is detectable as unseen" exercise exactly this; `mutate-draft.ts:144-148` implements the reopen/stay-resolved split. |
| THREAD-16 | 26-01 | VERIFIED — `mutate-draft.ts:62-64,75-77` refuse `editComment`/`deleteComment` with `threadHasReplies` when `(comment.replies?.length ?? 0) > 0`; proved end to end at the API layer by `tests/api/draft.test.ts` "refuses editComment and deleteComment on a thread with a reply" and client-side by the new Playwright test restoring the hidden comment. |

## Locked decisions (26-CONTEXT.md)

| Decision | Verdict | Evidence |
|---|---|---|
| D-01 Reply IDs, idempotent retry, cross-thread collision | VERIFIED | `ReplyIdSchema` (`draft.ts:16`); idempotency and cross-thread checks `mutate-draft.ts:120-129`; tests `tests/unit/draft-mutations.test.ts` "a repeated addReply..." and "rejects addReply whose replyId already exists on a different thread"; API-level idempotent retry proved in `tests/api/draft.test.ts`. |
| D-02 Reply bodies use `CommentBodySchema` | VERIFIED | `DraftReplySchema.body: CommentBodySchema` (`draft.ts:137`). |
| D-03 500-reply cap, distinguishable failure | VERIFIED | Schema cap `draft.ts:151,161`; reducer cap + `replyLimitExceeded` kind `mutate-draft.ts:131-132`; test "rejects the 501st addReply on one thread". |
| D-04 Reply shape (`id`/`author`/`body`/`createdAt`), immutable | VERIFIED | `DraftReplySchema` (`draft.ts:133-140`); no edit/delete-reply mutation exists; `applyDraftMutation`'s switch has no case that mutates an existing reply. |
| D-05 Author from a trusted server argument, never the request body | VERIFIED | `addReply` request/mutation schemas carry no `author` field (`api.ts:77-83`, `draft.ts:693`); `applyDraftMutation`'s 4th parameter (`mutate-draft.ts:21`); `routes.ts:455` hardcodes `'developer'`. Proved by the "spoofed" 400 case in `tests/api/draft.test.ts`. |
| D-06 Agent reply to a resolved thread stays resolved | VERIFIED | `mutate-draft.ts:144,148` — the reopen branch only fires `if (... && replyAuthor === 'developer')`; agent replies fall to the `else` branch that preserves `state`/`resolvedAt`. Test: "an agent reply to a resolved comment keeps it resolved...". |
| D-07 "Has new reply" derived, not stored | VERIFIED | No new persisted field; `comment.resolvedAt`/`comment.replies[].createdAt` alone make the flag derivable. Test asserts `comment.replies![0]!.createdAt > comment.resolvedAt` directly, proving derivability without a stored flag. |
| D-08 Developer reply to resolved reopens atomically | VERIFIED | `mutate-draft.ts:144-147` drops `resolvedAt`, sets `state: 'open'`, bumps `updatedAt`, and appends the reply in the same `ReviewDraftV1Schema.parse` call. Test: "a developer reply to a resolved comment reopens it and removes resolvedAt". |
| D-09 Developer can resolve anytime; later replies follow D-06/D-07 | VERIFIED | `resolveComment`'s existing `comment.state !== 'open'` guard is unchanged by this phase; nothing in `addReply` blocks on reply history before resolve. |
| D-10 Delete refused with `threadHasReplies` | VERIFIED | `mutate-draft.ts:75-77`; added to `DraftMutationFailureKind` (`mutate-draft.ts:9`), `draft-store.ts:109`, `api.ts:193`, `routes.ts:123-124` (409 mapping). |
| D-11 Undo race restores the hidden comment + notice | VERIFIED | `App.vue:832-839`; proved by the new Playwright test intercepting the `deleteComment` response with `threadHasReplies` and asserting the thread reappears and the live region announces the notice. |
| D-12 Edit refused with `threadHasReplies` | VERIFIED | `mutate-draft.ts:62-64`; same failure-kind plumbing as D-10. Test: "rejects editing a comment that already has a reply" (unit) and the API-level edit case. |
| D-13 Developer route rejects `addReply` until a capability opt-in exists | VERIFIED | `routes.ts:449-452` gates on `capabilities.conversationCapable !== true` → 403 `conversationUnavailable`; the flag is off by default in all four capability-registry factories; only test wiring sets it. Chosen name is `conversationUnavailable` (documented here and in `26-SECURITY.md`). |
| D-14 No `schemaVersion` bump | VERIFIED | `CURRENT_DRAFT_SCHEMA_VERSION` unchanged at `1` (`draft.ts:166`); `replies` is `.optional()`, never `.default([])`. |
| D-15 Byte-identical drafts/exports when no replies | VERIFIED | `tests/unit/draft-schema.test.ts` "a comment with no replies round-trips with no replies key present"; `tests/unit/review-export.test.ts` and its snapshot (`tests/unit/__snapshots__/review-export.test.ts.snap`) pass **unchanged** — `git diff` against the pre-phase commit on both `review-export.ts` and the snapshot is empty. V1–V6 export builders (`review-export.ts`) list comment fields explicitly and never spread the full draft comment, so they cannot pick up `replies` even accidentally. |
| D-16 Exhaustive switch, not `default: break` | VERIFIED | `mutate-draft.ts:153-157` — `default: { const exhaustive: never = mutation; throw ...}` replaces the old fall-through; `npm run build:node` compiling clean with the new `addReply` member proves the exhaustiveness check is live (it would fail to compile on an unhandled future mutation type). |
| Claude's Discretion — failure-kind names | RECORDED | `threadHasReplies` (verbatim from context's own wording), `replyLimitExceeded`, `conversationUnavailable` — all three documented in `26-SECURITY.md` and this file. Per-thread reply validation (unique ids, chronological order) implemented in `ReviewDraftV1Schema.superRefine` (`draft.ts:181-215`), the schema-level option the context offered. |

## Transition-pair test coverage (26-CONTEXT.md `<specifics>`)

Every pair the context explicitly names has a test:

| Transition pair | Test |
|---|---|
| addReply on an open comment, developer author | `tests/unit/draft-mutations.test.ts` "adds a developer reply to an open comment" |
| addReply on an open comment, agent author | "adds an agent reply to an open comment" |
| addReply on a missing comment | "rejects addReply on a missing comment" |
| addReply on a resolved comment, developer (reopen) | "a developer reply to a resolved comment reopens it and removes resolvedAt" |
| addReply on a resolved comment, agent (stays resolved, derivable unseen) | "an agent reply to a resolved comment keeps it resolved and is detectable as unseen" |
| delete/edit refused with replies | "rejects editing/deleting a comment that already has a reply" (unit) + `tests/api/draft.test.ts` "refuses editComment and deleteComment on a thread with a reply" |
| duplicate reply-id idempotency | "a repeated addReply with an existing reply id on the same thread is idempotent" (unit) + API-level retry assertion |
| 500 cap | "rejects the 501st addReply on one thread" |
| byte-identical drafts without replies | `tests/unit/draft-schema.test.ts` round-trip test + unchanged `review-export.test.ts` snapshot |

## Phase boundary check

- No agent credential, session discovery, `wait`/`reply` CLI, conversation UI, or export V7 code was added — all remain Phase 27/28/29/30 scope, matching `26-CONTEXT.md`'s explicit exclusions.
- `src/web/App.vue`'s only change is the `threadHasReplies` branch inside the existing delete/Undo flow (D-11) plus the one new `mutationOperation` case required for the `DraftMutationRequest` type to stay exhaustive — no new composer, badge, or reply-authoring UI was added.

## Deviations from CONTEXT decisions

None. All 16 locked decisions (D-01–D-16) are implemented as specified; the two Claude's-Discretion items are recorded above.
