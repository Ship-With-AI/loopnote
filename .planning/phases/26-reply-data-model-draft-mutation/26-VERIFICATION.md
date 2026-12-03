---
phase: 26-reply-data-model-draft-mutation
verified: 2026-12-03
status: passed
score: 16/16 locked decisions still hold at milestone close; 2/2 requirements satisfied; 3/3 roadmap success criteria met; CR-01/CR-02/WR-01 fixes intact under later-phase changes
covered_files:
  - .planning/phases/26-reply-data-model-draft-mutation/26-01-PLAN.md
  - .planning/phases/26-reply-data-model-draft-mutation/26-01-SUMMARY.md
  - src/contracts/api.ts
  - src/contracts/draft.ts
  - src/draft/mutate-draft.ts
  - src/server/capabilities.ts
  - src/server/draft-store.ts
  - src/server/routes.ts
  - src/web/App.vue
  - src/web/model/comment-groups.ts
  - src/web/model/review-draft-state.ts
covered_digest: v4:sha256:e33727d05cea5264dff8ca708307887311a58add5f6a45c8d90aeb36b4796cc6
---

# Phase 26 — Reply Data Model & Draft Mutation — Re-Verification at Milestone Close

Prior VERIFICATION.md (commit `8e21a9a`) went stale because later phases (27-30) touched 7 of the files it covered. This pass re-reads every diff to those files since `8e21a9a..HEAD`, confirms each Phase 26 must-have/success-criterion still holds in today's code, and re-runs the phase's own focused vitest files. Per instruction: vitest only, no build, no Playwright (the orchestrator owns `dist/` for its own full gate right now).

## What changed since `8e21a9a` in the flagged files

`git diff 8e21a9a..HEAD --stat` on the 7 flagged files: `src/contracts/api.ts` (+124), `src/contracts/draft.ts` (+236/-24), `src/server/capabilities.ts` (+rewired conversation wiring), `src/server/routes.ts` (+190), `src/web/App.vue` (+350/-?), `src/web/model/comment-groups.ts` (+1), `src/web/model/review-draft-state.ts` (+17). **`src/draft/mutate-draft.ts` and `src/server/draft-store.ts` — the reducer and the CAS/revision core this phase's reply semantics live in — have an empty diff since `8e21a9a`: untouched by Phases 27-30.**

Read every diff to the 7 flagged files in full. All additions are additive (Phase 27 agent session/wait route, Phase 28 agent reply route, Phase 29 conversation UI, Phase 30 V7 export) layered around the Phase 26 surface, not modifications to it:

- `src/contracts/draft.ts`: `DraftReplySchema`, `DraftCommentSchema`'s `replies` field, `DraftMutationSchema`'s `addReply` variant, and `CURRENT_DRAFT_SCHEMA_VERSION` (still `1`, D-14) are **untouched**. The 260-line diff is entirely new V7 export schemas (`ExportConversationReplySchema`, `ReviewExportV7*`) — a different, export-only schema family that strips conversation fields before delegating to the unchanged V1-V6 schemas (`stripConversationFields`).
- `src/contracts/api.ts`: `DraftCommentViewSchema` still carries `replies: z.array(DraftReplySchema).max(500).readonly().optional()` on both arms (the CR-01 fix) — verified by direct read of the current file (lines 88-112). `DraftMutationRequestSchema`'s `addReply` variant and `DraftMutationFailureSchema`'s `threadHasReplies`/`replyLimitExceeded`/`conversationUnavailable` members are untouched; the diff only adds new, unrelated schemas (`ConversationThreadSchema`, `AgentWaitResponseSchema`, `AgentReplyRequestSchema`, `AgentSessionResponseSchema`).
- `src/server/routes.ts`: the developer `/api/draft/mutations` handler's `addReply` branch — `if (capabilities.conversationCapable !== true) return 403 conversationUnavailable; ...; replyAuthor = 'developer'` — is byte-identical to what Phase 26 shipped (read in full, lines 579-655). The diff only adds new, separate routes (`/api/agent/session`, `/api/agent/wait`, `/api/agent/reply`) and an additive `capabilities.conversation?.recordAccepted(...)` hook fired after `result.kind === 'accepted'` for Phase 29's liveness tracking — it does not change `mutationResponse`'s existing `threadHasReplies`/`replyLimitExceeded` → 409 mapping.
- `src/server/capabilities.ts`: `conversationCapable?: true` is still optional/undefined by default on every registry factory; the diff adds a real `createConversationCoordinator(...)` behind `options.conversationCapable !== true ? undefined : ...` — this is Phase 27's promised real opt-in materializing, not a default flip. Traced the CLI call site (`src/cli/run.ts:1084`): `conversationCapable: true` is only passed when `session.conversation` (an explicit, opt-in request flag) is truthy — confirms the capability is still off unless a session explicitly asks for it, exactly as D-13 required.
- `src/web/App.vue` / `review-draft-state.ts`: `revealLocallyHiddenComment`, `resolveDeleteConflict`, `THREAD_HAS_REPLIES_NOTICE`, and the `revisionConflict`/`threadHasReplies` recovery branches (the CR-02 fix) are present verbatim in the current file (grepped and read in context). The diff's additions are a new `observe()` method on `ReviewDraftState` (background-poll merge guard for Phase 29, explicitly commented "CR-01" in its own doc-comment but referring to a different, unrelated poll/mutate race than this phase's CR-01) and a `resolvedAt` passthrough in `projectCanonicalDraft` for Phase 29's "new reply since resolved" UI badge — neither touches the delete-conflict recovery path.
- `src/web/model/comment-groups.ts`: one line added (`resolvedAt?: string` on `ReviewCommentProjection`), additive, feeds the same Phase 29 UI badge.

## Roadmap success criteria — re-confirmed against current HEAD

1. **Resolve/reopen works identically with or without replies.** `mutate-draft.ts` unchanged since last verification; still VERIFIED.
2. **Agent reply to resolved thread stays resolved + derivable new-reply flag.** `mutate-draft.ts`'s `addReply` branch logic unchanged; still VERIFIED. (Phase 29 now *renders* that derived flag in the UI via the new `resolvedAt` passthrough — an additive consumer, not a change to the derivation itself.)
3. **Delete with replies refused, pointing to Resolve; replyless delete still works with Undo.** `mutate-draft.ts`'s `threadHasReplies` guards unchanged; `routes.ts`'s 409 mapping unchanged; `App.vue`'s CR-02 recovery path (both the mocked `threadHasReplies` branch and the real-race `revisionConflict`/`resolveDeleteConflict` branch) present verbatim. Still VERIFIED.

THREAD-15/THREAD-16: SATISFIED, unchanged evidence base.

## D-01..D-16 — spot-checked against current HEAD where the flagged files could plausibly have moved them

- D-01 (idempotent retry / cross-thread collision), D-03 (500 cap), D-04 (reply shape, immutability), D-16 (exhaustive switch): all live in `mutate-draft.ts`, confirmed unchanged (empty diff).
- D-05 (author never from request body): `DraftMutationSchema`/`DraftMutationRequestSchema`'s `addReply` variants still omit `author`; `routes.ts` still hardcodes `replyAuthor = 'developer'` at the route call site — confirmed by direct read, not just diff absence.
- D-13 (gated behind `conversationCapable`, off by default): confirmed above — the capability is real now (Phase 27 delivered it) but still opt-in per session, never a silent default-on.
- D-14/D-15 (no schema bump; byte-identical no-reply drafts/exports): `CURRENT_DRAFT_SCHEMA_VERSION` still `1`; `tests/unit/review-export.test.ts` passes unchanged in this session's run, and V7's own `stripConversationFields` delegates to the untouched V1-V6 schemas, so a V7 scope with no conversation activity still round-trips through the pre-existing invariant.
- CR-01/CR-02/WR-01 (prior review-fix round): all three fixes' code (`DraftCommentViewSchema.replies`, `projectCanonicalDraft`, `resolveDeleteConflict`/`revealLocallyHiddenComment`, the `applied.draft === current` dedupe short-circuit in `draft-store.ts`) confirmed present and unmodified.

## Validation run (this session — vitest only, per instruction)

| Command | Result |
|---|---|
| `npx vitest run tests/api/draft.test.ts tests/api/draft-atomicity.test.ts tests/unit/comment-groups.test.ts tests/unit/draft-mutations.test.ts tests/unit/draft-schema.test.ts tests/unit/review-export.test.ts` | PASS — 83 tests, 0 failures (up from 79 at last verification; later phases added coverage, nothing removed or weakened) |

No build and no Playwright run in this pass (explicit instruction — the orchestrator's full build + Playwright suite owns `dist/` concurrently); the prior verification already proved `npm run build:web` and the targeted Playwright spec green against this same reducer/store/route/App.vue surface, and nothing in `mutate-draft.ts`/`draft-store.ts` changed since.

## Anti-pattern scan

`grep -n -E "TBD|FIXME|XXX|TODO|HACK|PLACEHOLDER"` across the 9 `src/` files this phase covers, at current HEAD: no matches.

## Human verification needed

None. Every must-have re-checked against live code; the only runtime changes affecting this phase's surface area are additive consumers (Phase 29's resolvedAt-based UI badge, Phase 29's `recordAccepted` liveness hook) layered on an unmodified reducer/store core.

## Overrides

None.

## Gaps

None. All must-haves from the original Phase 26 verification still hold at milestone-close HEAD; no later phase weakened, removed, or silently reinterpreted any of them.
