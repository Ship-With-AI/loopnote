---
phase: 26-reply-data-model-draft-mutation
plan: 01
subsystem: draft-contracts
tags: [zod, draft, mutation, cas, replies, vue]
provides:
  - Reply schema (`reply_<uuid>`, author developer|agent, body, createdAt) on both DraftComment arms, omitted when empty
  - addReply mutation with idempotent retry (no revision bump), cross-thread collision rejection, 500-per-thread cap
  - threadHasReplies refusal for edit/delete; developer reply auto-reopens; agent reply keeps resolved
  - conversationCapable gate (default off) on the developer addReply route
  - Replies carried through DraftCommentViewSchema / GET /api/draft and projectCanonicalDraft()
  - Delayed-delete Undo race recovery from threadHasReplies and real revisionConflict
affects: [27-agent-capability-session-discovery, 28-wait-reply-protocol-delivery-queue, 29-conversation-ui, 30-export-v7-markdown-skill-integration]
actuals:
  tasks: 4 (+3 review fixes)
  commits: 9 code/test + docs
tech-stack:
  added: []
  patterns: [exhaustive never-checked mutation switch, server-assigned author, identity no-op short-circuit in draft-store]
key-files:
  created: []
  modified:
    - src/contracts/draft.ts
    - src/contracts/api.ts
    - src/draft/mutate-draft.ts
    - src/server/draft-store.ts
    - src/server/capabilities.ts
    - src/server/routes.ts
    - src/web/App.vue
    - src/web/model/review-draft-state.ts
key-decisions:
  - "Failure kinds: threadHasReplies, replyLimitExceeded, conversationUnavailable"
  - "Reply-id uniqueness and chronological order validated in ReviewDraftV1Schema.superRefine"
  - "revisionConflict on a delayed delete refetches canonical state: replies → restore + notice; none → retry once; gone → drop"
duration: ~70min (incl. independent review/fix)
completed: 2026-12-02
status: complete
---

# Phase 26 Plan 01: Reply Data Model & Draft Mutation Summary

**Comments now hold durable, ordered developer/agent reply threads with explicit resolve/reopen/edit/delete rules, gated off until Phase 27's conversation opt-in.**

## Performance
- **Tasks:** 4 planned + 3 review fixes
- **Files modified:** 8 source, 6 test files

## Accomplishments
- Reply data model and `addReply` reducer implementing CONTEXT D-01..D-16; drafts and V1–V6 exports without replies stay byte-identical (golden snapshot unchanged).
- Developer route wired behind `conversationCapable` (false in every current session factory).
- Independent code review (563005c) found and the fixer closed CR-01 (GET /api/draft 500 with replies), CR-02 (Undo race left comments hidden on revisionConflict), WR-01 (idempotent retry bumped revision).

## Task Commits
1. **Reply schema + addReply contract** - `10112a0`
2. **addReply request variant + failure kinds** - `e800ce0`
3. **Reducer semantics, threadHasReplies guards, exhaustive switch** - `2422418`
4. **draft-store replyAuthor + result kinds** - `f3cd74f`
5. **conversationCapable gate + route wiring** - `3b533e3`
6. **Undo-race restore on threadHasReplies** - `cc8bbe7`
7. **Fix CR-01** - `329e293` · **Fix CR-02** - `fbfcee1` · **Fix WR-01** - `5f37bf1`

## Files Created/Modified
- `src/contracts/draft.ts` - reply schemas, addReply mutation, superRefine invariants
- `src/contracts/api.ts` - failure kinds, DraftCommentViewSchema replies
- `src/draft/mutate-draft.ts` - addReply/edit/delete rules, exhaustive switch
- `src/server/draft-store.ts` - trusted replyAuthor, no-op short-circuit
- `src/server/capabilities.ts`, `src/server/routes.ts` - conversationCapable gate
- `src/web/App.vue`, `src/web/model/review-draft-state.ts` - projectCanonicalDraft, resolveDeleteConflict, single un-hide path

## Decisions & Deviations
- Process deviation: the first phase agent could not spawn subagents and performed planner/executor/verifier/reviewer roles itself; its "clean" self-review was superseded by an independent review, fixer, re-verification (8e21a9a) and security audit.
- No deviations from CONTEXT decisions.

## Next Phase Readiness
- Phase 27 lifts `conversationCapable` for opt-in sessions and passes the trusted author for the agent route (Phase 28).
