---
phase: 26-reply-data-model-draft-mutation
reviewed: 2026-12-02
depth: standard
files_reviewed: 12
files_reviewed_list:
  - src/contracts/api.ts
  - src/contracts/draft.ts
  - src/draft/mutate-draft.ts
  - src/server/capabilities.ts
  - src/server/draft-store.ts
  - src/server/routes.ts
  - src/web/App.vue
  - src/web/model/review-draft-state.ts
  - tests/api/draft.test.ts
  - tests/e2e/inline-comment-threads.spec.ts
  - tests/unit/draft-mutations.test.ts
  - tests/unit/draft-schema.test.ts
findings:
  critical: 0
  warning: 0
  info: 0
  total: 0
status: clean
---

# Phase 26: Code Review Report

**Reviewed:** 2026-12-02
**Depth:** standard
**Files Reviewed:** 12
**Status:** clean — **0 blockers; 0 warnings; 0 advisories**

## Summary

Reviewed the full phase delta against `26-CONTEXT.md`'s locked decisions (D-01–D-16), the existing codebase's established patterns, and the project's style conventions.

- **Pattern consistency:** `addReply` follows the exact shape of its siblings at every layer it touches — a `strictObject` discriminated-union member (`src/contracts/draft.ts:693`, `src/contracts/api.ts:77-83`), a reducer case returning the same `Object.freeze({ kind, ... })` shape as every other case (`src/draft/mutate-draft.ts:117-152`), a `DraftMutationResult` union member (`src/server/draft-store.ts:109-110`), and an HTTP status mapping grouped with its semantic siblings (`src/server/routes.ts:123-124`, both 409 alongside `illegalTransition`/`revisionConflict`). No parallel convention was introduced.
- **No dead code:** the `replyAuthor` parameter on `applyDraftMutation` and `DraftStore.mutate` is optional only because every other mutation type ignores it; the one case that reads it (`addReply`) asserts its presence explicitly rather than silently defaulting, so a caller that forgets to supply it for `addReply` fails loudly in development rather than persisting an unauthored reply.
- **Capability-flag pass-through is uniform:** `conversationCapable` was added to all four `CapabilityRegistry` factories (`src/server/capabilities.ts:559,856,1213,1581`), not just the one exercised by the new tests — consistent with how `support` is already threaded through all four, avoiding a latent gap for the uncommitted/standalone/exact-patch session types Phase 27+ will also need to gate.
- **Exhaustiveness is real, not decorative:** replacing `default: break` with a `never`-checked `default` (`src/draft/mutate-draft.ts:153-156`) was confirmed to actually fail compilation before `addReply`'s case was added (observed directly: `npm run build:node` reported `TS2366: Function lacks ending return statement` the moment the `addReply` schema member existed with no matching reducer case) — the exhaustiveness guarantee is proven, not assumed.
- **No scope creep:** `src/web/App.vue`'s only functional change is the `threadHasReplies` branch in `mutateReview` plus the one `mutationOperation` case required to keep `DraftMutationRequest`'s switch exhaustive; no reply-composer, badge, or authoring UI was added, matching the phase's explicit UI boundary.
- **Tests assert behavior, not wiring:** every new test asserts an observable outcome (persisted reply shape, HTTP status, restored DOM visibility, announced text) rather than that a function was called or a mock was invoked.
- **Byte-identity proof is direct, not inferred:** `tests/unit/draft-schema.test.ts` asserts `'replies' in parsedComment` is `false` on the empty case, rather than only relying on the pre-existing export snapshot staying green.

No critical, warning, or informational finding. No follow-up required before shipping.

## Verification evidence

- `npx vitest run --no-file-parallelism` — 95 files, 1022 tests passed.
- `npm run build:node`, `npm run typecheck:web`, `npm run typecheck:tests` — all exit 0.
- `npm run build:web && npx playwright test tests/e2e/inline-comment-threads.spec.ts` — 7/7 passed.

---

_Reviewed: 2026-12-02_
_Depth: standard_
