# Phase 26: Reply Data Model & Draft Mutation - Context

**Gathered:** 2026-12-02
**Status:** Ready for planning

<domain>
## Phase Boundary

Comments become threads: a comment can hold an ordered list of replies written by the developer or the agent, persisted in the repository-local draft through the existing server-authoritative CAS mutation path. This phase delivers the reply schema, the `addReply` mutation with its legality rules (resolve/reopen/delete/edit interactions), and the developer's mutation route wiring — gated off until Phase 27 adds the conversation opt-in.

Not in this phase: the agent credential and session discovery (27), `wait`/`reply` CLI and agent routes (28), any visible UI for replies (29), export V7 (30). Requirements: THREAD-15, THREAD-16.

</domain>

<decisions>
## Implementation Decisions

### Reply record
- **D-01:** Reply IDs are `reply_<uuid>` supplied by the caller, mirroring `commentId` (`src/contracts/draft.ts:15`). Re-sending `addReply` with an existing reply ID on the same thread must not create a duplicate (idempotent retry); the same ID on a different thread is `invalidTarget`.
- **D-02:** Reply bodies use the same limits as comments: `CommentBodySchema` (≤100 000 chars, not blank).
- **D-03:** At most 500 replies per thread; the 501st `addReply` is refused (new failure kind or `illegalTransition` — planner's choice, but it must be distinguishable in tests).
- **D-04:** A reply carries `id`, `author: 'developer' | 'agent'`, `body`, `createdAt`. Replies are immutable in v2.3 (no edit/delete of replies — REPLY-02 deferred).
- **D-05:** Author is assigned by the server from the calling path, never taken from the request body. The developer mutation route always writes `developer`; the mutation function takes the author as a separate trusted argument so Phase 28's agent route can pass `agent`.

### Resolved threads
- **D-06:** An agent reply to a resolved thread is accepted and the thread stays resolved (THREAD-15).
- **D-07:** "Has a new reply" on a resolved thread is derived, not stored: a resolved thread is flagged while it has a reply whose `createdAt` is later than `resolvedAt`. Resolving again (after a reopen) clears it naturally. No new persisted field.
- **D-08:** A developer reply to a resolved thread reopens it (state → open, `resolvedAt` removed, `updatedAt` bumped) in the same atomic mutation.
- **D-09:** The developer can resolve a thread at any time, including while the agent has not answered; later agent replies follow D-06/D-07.

### Delete & edit with replies
- **D-10:** `deleteComment` on a comment with ≥1 reply is refused with a NEW failure kind `threadHasReplies` (added to `DraftMutationFailureKind`, `draft-store.ts`, `contracts/api.ts:182` result union, and `routes.ts:121` mapping) so the UI can show "Resolve instead". Comments without replies delete exactly as today.
- **D-11:** Undo race: the browser's 5 s delayed delete (`App.vue:418-432`) stays as is. If a reply landed during the window, the server refuses the delete with `threadHasReplies`; the client must restore the locally hidden comment and surface a notice that the agent replied and the thread can be resolved instead. (Minimal client handling belongs here so the comment never stays hidden; the polished notice copy can be finished in Phase 29.)
- **D-12:** `editComment` on a comment with ≥1 reply is refused (`threadHasReplies`); the developer adds a reply instead. Editing a comment without replies is unchanged.

### Phase scope & compatibility
- **D-13:** Phase 26 delivers: reply schema on both arms of `DraftCommentSchema`; `addReply` in `DraftMutationSchema` + `applyDraftMutation`; draft-store/API/route plumbing for the developer path. The developer route rejects `addReply` (e.g. `invalidTarget` or a dedicated `conversationUnavailable` — planner decides, documented) in every session until Phase 27 provides the conversation opt-in; tests may enable it through the server's capability wiring.
- **D-14:** No draft `schemaVersion` bump (`CURRENT_DRAFT_SCHEMA_VERSION` stays 1): `replies` is optional and normalizes to `[]`.
- **D-15:** When a comment has no replies, the `replies` key is omitted on write, so drafts and V1–V6 exports of non-conversation sessions stay byte-identical (existing golden-hash tests must pass unchanged). V1–V6 export builders never emit replies.
- **D-16:** Replace the `default: break` fall-through in `applyDraftMutation` with an exhaustive switch (TypeScript `never` check) so an unhandled mutation type is a compile error, not a silent no-op.

### Claude's Discretion
- Exact failure-kind name for the 500-reply cap and for "conversation not enabled".
- Whether replies are validated inside `DraftCommentSchema` superRefine (unique reply IDs per thread, chronological order) or in the mutation function — both are acceptable if invalid on-disk drafts fail explicitly on load.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `CommentIdSchema` / `CommentBodySchema` (`src/contracts/draft.ts:15-19`) — pattern for `ReplyIdSchema` and reply bodies.
- `applyDraftMutation` (`src/draft/mutate-draft.ts`) — pure function returning `applied | invalidTarget | illegalTransition`; add `addReply` here.
- `draft-store.ts` CAS/`revision` + atomic write; failure union at `draft-store.ts:106-107`.

### Established Patterns
- Strict Zod objects, discriminated unions, `.readonly()`; server-authoritative canonical draft returned after each mutation (Key Decision: "Accept only server-returned canonical draft state").
- Caller-supplied IDs (`commentId`) for idempotent client mutation.
- Browser mutation request: `DraftMutationRequestSchema` (`src/contracts/api.ts:47`) carries `expectedRevision` + mutation; route `/api/draft/mutations` (`src/server/routes.ts:390`), result mapping at `routes.ts:121-124`.

### Integration Points
- `src/contracts/draft.ts:130-150` (DraftCommentSchema), `:650` (DraftMutationSchema).
- `src/contracts/api.ts:182-183` mutation failure kinds exposed to the browser.
- `src/server/capabilities.ts` (draft mutation capability; note `:1269` handles `invalidTarget` during comment re-add).
- `src/web/App.vue:418-445` delete/Undo flow; must handle `threadHasReplies` by restoring the hidden comment.
- Export builders (`src/export/review-export.ts`) must keep ignoring replies for V1–V6.

</code_context>

<specifics>
## Specific Ideas

- Milestone decisions (PROJECT.md Current Milestone): replies come from the launching agent; only the developer resolves; Loopnote stays model-free; additive within 2.x.
- Research: `.planning/research/SUMMARY.md` (Resolved Conflict 3: no schema bump; Pitfalls 10 and 15: reply-vs-edit/delete/resolve races as explicit tested state-machine rules; exhaustive mutation switch).
- Tests must cover every transition pair: addReply on open/resolved/missing comment, developer vs agent author, reopen-on-developer-reply, delete/edit refused with replies, duplicate reply ID idempotency, 500 cap, byte-identical drafts without replies.

</specifics>

<deferred>
## Deferred Ideas

- REPLY-02: developer edit/delete of own replies (future milestone).
- Edit events re-delivered to the agent (rejected for v2.3 by D-12).

</deferred>

---

*Phase: 26-reply-data-model-draft-mutation*
*Context gathered: 2026-12-02*
