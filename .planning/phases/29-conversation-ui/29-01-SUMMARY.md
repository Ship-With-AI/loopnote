---
phase: 29-conversation-ui
plan: 01
subsystem: ui
tags: [fastify, zod, vue, conversation, markdown, playwright]

requires:
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 04
    provides: "capabilities.conversationCapable registry flag, capabilities.conversation?.recordAccepted/recordReset, the 403 conversationUnavailable reply gate in /api/draft/mutations, GET /api/conversation/liveness as the sibling browser-token-only route this plan's revision probe is modelled on"
provides:
  - "SessionConversationCapabilitySchema (src/contracts/api.ts): z.strictObject({ enabled: z.literal(true) }).readonly() — the `conversation` optional member on all three SessionResponseSchema arms (Pinned/ExactPatch/Uncommitted), forwarded from capabilities.conversationCapable at all four SessionResponseSchema.parse call sites in capabilities.ts, omitted (not false) when the session is not conversation-capable"
  - "ConversationRevisionProbeResponseSchema (src/contracts/api.ts): discriminated union on `kind` — { kind: 'current', revision: RevisionSchema } | { kind: 'missing' } — nothing else (no comments, no cursor, no token)"
  - "GET /api/conversation/revision (src/server/routes.ts): registered inside `capabilities.conversation !== undefined`, browser-token-only (same placement as /api/conversation/liveness), EMPTY_QUERY_SCHEMA + the same query/body/header guard the liveness route uses; handler calls capabilities.draftStore.loadState() only — never draftView()/verifyAnchor — so it spawns zero git subprocesses per call (proven by a read-count spy in tests/api/conversation-revision.test.ts)"
  - "SessionClient.getConversationRevision() (src/web/api/client.ts): mirrors getSupportStatus's shape exactly — requestJson('/api/conversation/revision', 'GET', 'session') + ConversationRevisionProbeResponseSchema.safeParse + SessionClientError('session', SESSION_UNAVAILABLE_MESSAGE) on a failed parse. This is the method plan 29-03's poll must call — never a raw fetch of its own."
  - "WorkspaceComment.replies?: readonly DraftReply[] and WorkspaceComment.resolvedAt?: string (src/web/model/workspace-state.ts), carried through all four projection hops: reconcileDraftComment(s) (draft-reconciliation.ts), ReviewCommentProjection.replies?/.resolvedAt? (comment-groups.ts), projectCanonicalDraft (review-draft-state.ts), and App.vue's acceptedWorkspaceComments (takes both from the accepted draft, never the previous workspace comment, while still preserving the previous comment's `status`/verification)"
  - "ReviewDraftState.observe(draft: ReviewCanonicalDraft): boolean (src/web/model/review-draft-state.ts) — the background-merge entry point: returns false and changes nothing while a mutation is pending OR an unresolved conflict is held OR the incoming revision equals canonical.revision; otherwise installs the canonical draft (freezeCanonical) and returns true, leaving commentBuffers/summaryBuffer/retained* and the pending/conflict slots exactly as they were. Distinct from accept(), which unconditionally clears pending/conflict."
  - "App.vue's `conversationEnabled` computed (session.value?.conversation?.enabled === true) — the single place the capability is read; threaded as the `conversation` prop through DiffWorkspace.vue into the h(CommentThread, {...}) render call"
  - "CommentThread.vue message-list rendering behind `conversation && comment.replies.length > 0`: .thread-messages > .thread-message (original comment first, then replies in array order) each with .thread-message__meta > .thread-message__author (You/Agent) + <time :datetime>, and .thread-message__body rendered via the shared renderMarkdownPreview(); .thread-message--agent carries the accent rail. Unset/no-replies path renders exactly today's single <p>{{ comment.body }}</p> — no wrapper, no new class (D-11)."
  - "tests/integration/conversation-threads.spec.ts (new file): startAppServer()/openReview()/session()/draftLoad()/content()/metadata()/json() stub-harness helpers and the `conversationCapable` module-level toggle — plans 29-02/29-03/29-04 should extend this file (add fixtures/toggle more state) rather than re-deriving the harness or touching tests/integration/anchored-workspace.spec.ts (flagged nondeterministic, STATE.md)"
affects: [29-02, 29-03, 29-04, 29-05]

actuals:
  tokens: 0
  tasks: 4
  commits: 4
  plan_head_before: 2be4d27f
  plan_head_after: f893d44f

tech-stack:
  added: []
  patterns:
    - "Capability member forwarded as `...(options.X === undefined ? {} : { x: {...} })` at every SessionResponseSchema.parse call site — the same idiom the shipped `support` capability already used, now mirrored for `conversation`. Keeps a non-conversation payload byte-identical (D-11) because the key is omitted, not set false."
    - "A cheap read route lives beside its expensive sibling: /api/conversation/revision calls capabilities.draftStore.loadState() directly and returns only the stored revision, never routing through draftView()'s per-comment verifyAnchor loop (which is what spawns a git subprocess per comment on every /api/draft read)."
    - "Client probe/status methods are hand-written siblings, not a shared factory: getConversationRevision() is byte-for-byte the same shape as getSupportStatus() (same requestJson call, same schema parse, same error type) so plan 29-05's liveness fetch has one idiom to copy."
    - "observe() vs accept(): a poll-driven background merge must never clear pending/latestConflict — only explicit user actions (accept/conflict) own that transition. The short-circuit order (pending/conflict check, then revision check) is what makes a same-revision tick free."

key-files:
  modified:
    - src/contracts/api.ts
    - src/server/capabilities.ts
    - src/server/routes.ts
    - src/web/api/client.ts
    - src/web/model/workspace-state.ts
    - src/web/model/draft-reconciliation.ts
    - src/web/model/comment-groups.ts
    - src/web/model/review-draft-state.ts
    - src/web/App.vue
    - src/web/components/DiffWorkspace.vue
    - src/web/components/CommentThread.vue
    - src/web/styles.css
    - tests/api/session.test.ts
    - tests/unit/draft-reconciliation.test.ts
  created:
    - tests/api/conversation-revision.test.ts
    - tests/unit/review-draft-state.test.ts
    - tests/integration/conversation-threads.spec.ts
    - tests/unit/session-client.test.ts
  tests:
    - tests/api/conversation-revision.test.ts
    - tests/api/session.test.ts
    - tests/unit/draft-reconciliation.test.ts
    - tests/unit/review-draft-state.test.ts
    - tests/unit/session-client.test.ts
    - tests/integration/conversation-threads.spec.ts

key-decisions:
  - "ConversationRevisionProbeResponseSchema has exactly two members — { kind: 'current', revision } and { kind: 'missing' } — rather than mirroring every DraftLoadState kind (missing/malformed/schemaInvalid/newerUnsupported). The probe's handler maps any non-'current' loadState() result to 'missing': the probe exists only to answer 'what changed', and a corrupted-draft distinction belongs to /api/draft's richer DraftLoadResponseSchema, not to a zero-cost poll target."
  - "tests/unit/session-client.test.ts (new, moved out of tests/unit/token-contract.test.ts 2026-12-03 per orchestrator follow-up): this plan's client-side probe-parse and mutate-403 test cases now live here. The initial pass had landed them inside tests/unit/token-contract.test.ts per the plan's own files_modified list and acceptance-criteria commands — that file's existing content is CSS-custom-property token tests, unrelated to session bearer tokens, and the plan's read_first description of it ('where the client's parse and failure mapping are already exercised') never matched what was in the file at HEAD. Moved to a dedicated file (commit `f05e1949`); tests/unit/token-contract.test.ts is now restored byte-identical to its pre-29-01 content. Neither moved describe block touches a Vite dev server, so no `--no-file-parallelism` flag is needed for the new file."
  - "acceptedWorkspaceComments destructures replies/resolvedAt out of `previous` before spreading it (`const { replies: _p, resolvedAt: _r, ...rest } = previous`) rather than spreading-then-overriding, so a comment that loses its only reply (never possible via mutation today, but not an API invariant) can't leave a stale key behind — matches the 'no key when absent' idiom used throughout this plan's other projection hops."

requirements-completed: [THREAD-10, THREAD-11, THREAD-12]

coverage:
  - id: D1
    description: "A conversation-capable session's payload carries { conversation: { enabled: true } }; a non-conversation session's payload has no `conversation` key at all (byte-identical to today, D-11)."
    requirement: "THREAD-10"
    verification:
      - kind: unit
        ref: "tests/api/session.test.ts#conversation capability on the session payload (D-11)"
        status: pass
    human_judgment: false
  - id: D2
    description: "GET /api/conversation/revision answers the browser token with the stored draft's revision (or 'missing' with no draft yet), rejects the agent token and any query key, is absent for a non-conversation session, and spawns zero object reads while a /api/draft read on the same fixture spawns at least one."
    requirement: "THREAD-10"
    verification:
      - kind: unit
        ref: "tests/api/conversation-revision.test.ts"
        status: pass
    human_judgment: false
  - id: D3
    description: "The session client exposes getConversationRevision(), parsing with the probe schema and mapping a malformed response to SessionClientError rather than a value."
    requirement: "THREAD-10"
    verification:
      - kind: unit
        ref: "tests/unit/session-client.test.ts#session client revision probe parse and failure mapping (D-07)"
        status: pass
    human_judgment: false
  - id: D4
    description: "Replies and resolve time survive reconcileDraftComment(s), ReviewCommentProjection/projectCanonicalDraft, and acceptedWorkspaceComments (taken from the accepted draft, not the previous workspace comment); a comment with no replies carries no replies key."
    requirement: "THREAD-10"
    verification:
      - kind: unit
        ref: "tests/unit/draft-reconciliation.test.ts"
        status: pass
    human_judgment: false
  - id: D5
    description: "In a conversation session, an expanded thread card with an agent reply renders two message rows in creation order, each with an author label and a <time datetime> element; the same draft in a non-conversation session renders the unchanged single-body card."
    requirement: "THREAD-10,THREAD-11"
    verification:
      - kind: e2e
        ref: "tests/integration/conversation-threads.spec.ts"
        status: pass
    human_judgment: false
  - id: D6
    description: "A background merge (observe) refuses while a mutation is pending or a conflict is unresolved, is a no-op on an unchanged revision, and otherwise replaces the canonical draft while leaving every buffer and retained value untouched."
    requirement: "THREAD-12"
    verification:
      - kind: unit
        ref: "tests/unit/review-draft-state.test.ts"
        status: pass
    human_judgment: false
  - id: D7
    description: "A reply mutation refused with 403 (conversationUnavailable) resolves as that result instead of throwing the generic security failure; every other 403 is unaffected."
    requirement: "THREAD-10"
    verification:
      - kind: unit
        ref: "tests/unit/session-client.test.ts#mutate() 403 handling: conversation-unavailable vs generic security failure (D-07, Gap 3)"
        status: pass
    human_judgment: false

duration: ~1 session
completed: 2026-12-03
status: complete
---

# Phase 29 Plan 01: Conversation Capability, Cheap Revision Probe, and the First Rendered Reply

**The browser can now tell a conversation session apart from a 2.2-style session by one boolean, poll a zero-git-subprocess revision probe, carry a reply through every projection hop, merge server state into an idle composer without clobbering in-flight work, and render one agent reply under its comment — with a non-conversation session's payload and card byte-identical to before.**

## Performance

- **Tasks:** 4/4 completed
- **Files modified:** 15 (12 production, 3 test), 3 new test files
- **Commits:** 4 task commits (`2050bc2`, `4e2cba5`, `4464cdd`, `f893d44`)

## Accomplishments

- `conversation` capability on the session payload, forwarded from the existing `conversationCapable` registry flag at all four `SessionResponseSchema.parse` sites, mirroring the shipped `support` idiom exactly.
- `GET /api/conversation/revision`: a browser-token-only, zero-object-read probe (`capabilities.draftStore.loadState()` only, no `draftView()`, no anchor verification) that answers `{ kind: 'current', revision }` or `{ kind: 'missing' }` — proven zero-cost against a multi-write fixture by spying on `objectReader.read`.
- `SessionClient.getConversationRevision()`, hand-built as the exact sibling of `getSupportStatus()`.
- `replies`/`resolvedAt` carried through `reconcileDraftComment(s)`, `ReviewCommentProjection`, `projectCanonicalDraft`, and `acceptedWorkspaceComments` (sourced from the accepted draft, never the stale previous workspace comment, while still preserving the previous comment's verification `status`).
- One `conversationEnabled` computed in `App.vue`, threaded as a `conversation` prop through `DiffWorkspace.vue` into `CommentThread.vue`'s `h(CommentThread, {...})` render call — the only place the capability is read.
- `CommentThread.vue` renders a minimal message list (`.thread-messages > .thread-message`, `__meta`/`__author`/`__body`, agent accent rail) behind `conversation && replies.length > 0`, through the shared `renderMarkdownPreview()`; unset/no-replies renders exactly today's single body, no new wrapper or class.
- `ReviewDraftState.observe(draft): boolean` — the background-merge entry point a poll tick can call every 2s: refuses on an unchanged revision, refuses while pending/conflict is held, otherwise installs the canonical draft leaving every buffer untouched.
- `mutate()`'s allowed failure statuses widened to include 403, so a `conversationUnavailable` reply refusal resolves as a normal result instead of throwing the generic security failure; every other 403 (session/draft/files reads) is unaffected.

## Task Commits

1. **Task 1: The server contract — conversation capability and the cheap revision probe** - `2050bc2` (feat)
2. **Task 2: End-to-end "an agent reply is visible under its comment" — one path only** - `4e2cba5` (feat)
3. **Task 3: A background merge that cannot cancel in-flight work** - `4464cdd` (feat)
4. **Task 4: A refused reply reads as a session outcome, not a security failure** - `f893d44` (feat)

## Files Created/Modified

- `src/contracts/api.ts` — `SessionConversationCapabilitySchema`, `conversation?` on all three session arms, `ConversationRevisionProbeResponseSchema` + inferred type.
- `src/server/capabilities.ts` — forwards `conversationCapable` into `conversation` at all four `SessionResponseSchema.parse` sites.
- `src/server/routes.ts` — `GET /api/conversation/revision`.
- `src/web/api/client.ts` — `getConversationRevision()`; `mutate()`'s allowed failure statuses widened to `[403, 404, 409, 500]`.
- `src/web/model/workspace-state.ts` — `WorkspaceComment.replies?`/`.resolvedAt?`.
- `src/web/model/draft-reconciliation.ts` — `reconcile()` carries `replies`/`resolvedAt`.
- `src/web/model/comment-groups.ts` — `ReviewCommentProjection.resolvedAt?`.
- `src/web/model/review-draft-state.ts` — `ServerCanonicalDraft.resolvedAt?`, `projectCanonicalDraft` carries it, new `observe()`.
- `src/web/App.vue` — `conversationEnabled` computed, `CanonicalReviewDraft.resolvedAt?`, `acceptedWorkspaceComments` sources replies/resolvedAt from the accepted draft.
- `src/web/components/DiffWorkspace.vue` — `conversation?: boolean` prop, threaded into the `h(CommentThread, {...})` call.
- `src/web/components/CommentThread.vue` — `conversation` prop, message-list template branch, `authorLabel`/`absoluteTime` helpers.
- `src/web/styles.css` — `.thread-message`, `+ .thread-message`, `--agent`, `__meta`, `__author`, `__body` (+ wide-content/heading rules).
- `tests/api/conversation-revision.test.ts` (new), `tests/api/session.test.ts`, `tests/unit/draft-reconciliation.test.ts`, `tests/unit/review-draft-state.test.ts` (new), `tests/unit/session-client.test.ts` (new, moved out of `tests/unit/token-contract.test.ts` — see Deviations), `tests/integration/conversation-threads.spec.ts` (new).

## Decisions Made

See `key-decisions` in frontmatter: the probe response's two-member shape; `tests/unit/session-client.test.ts` as the dedicated home for the new client-side test cases (moved there from `tests/unit/token-contract.test.ts` after the initial pass, per orchestrator follow-up); `acceptedWorkspaceComments`'s destructure-then-spread idiom for dropping stale `replies`/`resolvedAt`.

## Deviations from Plan

**Post-landing correction (2026-12-03, orchestrator follow-up, commit `f05e1949`):** Tasks 1 and 4 initially landed their client-side probe-parse and mutate-403 test cases inside `tests/unit/token-contract.test.ts`, following that file path literally from the plan's own `files_modified` list and acceptance-criteria commands. That file's pre-existing content is CSS-custom-property token tests, unrelated to session bearer tokens — the plan's `read_first` description of it ("where the client's parse and failure mapping are already exercised") never matched what was in the file at HEAD. Moved the two describe blocks and their client imports to a new `tests/unit/session-client.test.ts`; `tests/unit/token-contract.test.ts` is now restored byte-identical to its pre-29-01 content (`git diff 2050bc2~1 -- tests/unit/token-contract.test.ts` is empty). No `--no-file-parallelism` flag carried over — neither moved describe block touches a Vite dev server, which is the only reason that flag was ever needed for the old file. `29-01-PLAN.md`'s file lists and verify/acceptance commands updated to match (commit `docs(29-01): session-client test home`).

## Issues Encountered

None.

## Next Phase Readiness

For plan 29-03 (the poll loop) and any other plan binding to this one's shipped surface:

- **Session capability:** read `session.conversation?.enabled === true` — never re-derive it per component; `App.vue`'s `conversationEnabled` computed is the one place.
- **Revision probe:** call `sessionClient.getConversationRevision()` — returns `{ kind: 'current', revision: number } | { kind: 'missing' }`. Never issue a raw `fetch('/api/conversation/revision')`.
- **Background merge:** call `reviewState.observe(canonicalDraft)` on every poll tick (it is cheap and safe to call unconditionally); skip the whole `workspace.replaceComments()` step when it returns `false`.
- **Reply/resolve-time fields:** `WorkspaceComment.replies?: readonly DraftReply[]`, `WorkspaceComment.resolvedAt?: string`; `ReviewCommentProjection` carries the same two optional fields.
- **Mutation 403:** `client.mutate(...)` now resolves `{ kind: 'conversationUnavailable' }` as a normal result instead of throwing — plan 29-02's composer can branch on it directly.
- **Playwright harness:** `tests/integration/conversation-threads.spec.ts`'s `startAppServer()`/`openReview()`/`session()`/`draftLoad()`/`content()`/`metadata()`/`json()` helpers and its `conversationCapable` toggle are the pattern to extend (new fixtures, more toggles) rather than re-deriving a harness or touching `tests/integration/anchored-workspace.spec.ts`.
- Not yet built (explicitly out of scope for this plan, per Task 2's action text): the 2s poll loop itself, `.thread-messages`' scroller/`max-height`/scroll-anchoring CSS, the reply composer, and any liveness-derived UI — all plan 29-02/29-03 work.

---
*Phase: 29-conversation-ui*
*Completed: 2026-12-03*

## Self-Check: PASSED
