# Phase 29: Conversation UI - Research

**Researched:** 2026-12-02
**Domain:** Vue 3 workbench UI — live polling/merge, Monaco view-zone growth, hardened Markdown in thread bodies, unread/liveness surfaces
**Confidence:** HIGH for in-repo mechanics (every claim below opened with `read` this session); MEDIUM for the Phase 28 payload (a planned contract, not landed code)

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

#### Thread presentation
- **D-01:** GitHub-style stacked list: the original comment first, then replies in order. Each message shows an author label ("You" / "Agent") and a relative time (absolute time on hover/accessible name). Agent messages get a subtle left accent bar using existing semantic tokens — no new colour roles.
- **D-02:** Open threads in conversation sessions end with a "Reply…" composer reusing `CommentComposer.vue` conventions (keyboard save/cancel as today). Developer replies to resolved threads reopen them (Phase 26 D-08) — the UI must reflect the server-returned state.
- **D-03:** Reply bodies render Markdown through the existing hardened `renderMarkdownPreview()` pipeline under the production CSP (THREAD-13); never a new `MarkdownIt()` instance.
- **D-04:** Inline view-zone cards grow with replies via the existing paired-zone resize helper; long conversations stay contained (scroll inside the card past a max height) without overlapping following code.
- **D-05:** A resolved thread that has a reply newer than `resolvedAt` (Phase 26 D-07, derived) shows a "New reply" marker on its collapsed card and in the Comments tab.
- **D-06:** Deleting/editing a thread with replies is refused by the server (`threadHasReplies`); the UI hides Delete/Edit for such threads and offers Resolve, and finishes the Phase 26 restore-notice copy for the Undo race.

#### Live updates
- **D-07:** In conversation sessions only, poll the canonical draft (and the Phase 28 liveness/delivery data) every 2 s while the document is visible; merge server state without clobbering an in-progress composer or its focus/selection. Agent replies appear within 5 s (THREAD-12). Non-visible tab: pause polling, refresh immediately on visibility.

#### Unread & notification
- **D-08:** When an agent reply lands in a thread the developer is not currently viewing, show unread badges on the file-tree row and in the Comments tab; one polite live-region announcement via the existing single announcement owner. No toast. Unread state is session-scoped (browser memory) and clears when the thread is expanded and on screen, or selected from the Comments tab.

#### Agent liveness
- **D-09:** Status bar item: "Agent listening · checked 12 s ago" while a `wait` is in flight or the last check was within 2 minutes; otherwise "Agent not listening (last checked 4 min ago)" / "Agent hasn't connected yet". Text updates without causing per-second announcements.
- **D-10:** Threads whose latest message is developer-authored and that are open show a static "Waiting for agent" label (Phase 28 D-10); the Comments tab can filter to them.

#### Non-conversation sessions
- **D-11:** No reply composer, no agent status, no new labels — the workbench is visually and behaviourally identical to 2.2 (existing Playwright suites must pass unchanged).

### Claude's Discretion
- Exact copy within the above meanings, icons, the max inline-card height, filter control placement in the Comments tab — follow DESIGN.md and the UI-SPEC produced for this phase.

### Deferred Ideas (OUT OF SCOPE)
- Toast with "Go to thread"; chat-bubble layout; replies in non-conversation sessions; REPLY-02 edit/delete own replies.

**UI-SPEC authority:** `29-UI-SPEC.md` is approved (2026-12-02) and is authoritative for copy, tokens, geometry and states. Where this research and the UI-SPEC appear to differ, the UI-SPEC wins — except for the one factual correction in **Gap 1** below, which the UI-SPEC states as an assumption about Phase 28 and which this research refutes.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description (`.planning/REQUIREMENTS.md:13-23`) | Research Support |
|----|-------------|------------------|
| THREAD-10 | In a conversation session, the developer can reply in any comment thread; replies are listed in order under the original comment in both the inline thread and the Comments tab. | Pattern 2 (reply projection through `WorkspaceComment`), Pattern 5 (`ReplyComposer` + `addReply` client call), Pattern 7 (Comments-tab nesting). Contract already landed: `addReply` in `DraftMutationRequestSchema` (`src/contracts/api.ts:79-85`). |
| THREAD-11 | Every message in a thread shows whether the developer or the agent wrote it, and when. | `DraftReplySchema` carries `author` + `createdAt` (`src/contracts/draft.ts:133-140`); Pattern 2 explains why both fields are currently dropped before reaching the view and where to restore them. |
| THREAD-12 | An agent reply appears in the open browser within 5 seconds without a reload and without disturbing an in-progress composer. | Pattern 3 (poll loop), Pattern 4 (composer-safe merge), Pitfalls 1–5. |
| THREAD-13 | Reply bodies render as Markdown through the existing hardened Markdown pipeline under the production CSP. | Pattern 6 + Pitfall 9 (`renderMarkdownPreview` empty-string behaviour). |
| THREAD-14 | When an agent reply lands in a thread the developer is not viewing, the file tree and Comments tab show an unread badge until the developer opens that thread. | Pattern 8 (badge plumbing through `openCommentCounts` / `FileRow` props), Pattern 9 (single announcement owner). |
| AGENT-10 | The developer can see whether the agent is listening (when it last checked for comments) and which threads are waiting for an agent answer. | Pattern 10 (status-bar left group), Pattern 11 (derived waiting flag), Gap 2 (liveness field names not yet fixed). |
</phase_requirements>

## Summary

Phase 29 is almost entirely **in-repo integration work with zero new dependencies**. Every primitive the UI-SPEC names already exists and was verified by reading it this session: the hardened Markdown pipeline, the paired view-zone resize helper, the single `announce()` live-region owner, `ReviewStateBadge kind="information"`, the `.cbadge` file-tree badge, the `--selected-rail-width` / `--status-information-foreground` / `--font-size-metadata` tokens, the `addReply` mutation contract, and the visibility-gated `setInterval` idiom. Nothing needs installing, and nothing needs inventing.

The work is concentrated in four places and two of them are **data-plumbing gaps, not rendering problems**. First, replies and `resolvedAt` are silently dropped on the way from the server to the view: `reconcile()` (`src/web/model/draft-reconciliation.ts:41-52`) builds `WorkspaceComment` without them, `WorkspaceComment` has no `replies` field (`src/web/model/workspace-state.ts:17-28`), `projectCanonicalDraft()` keeps `replies` but drops `resolvedAt` (`src/web/model/review-draft-state.ts:38-53`), and `acceptedWorkspaceComments()` copies only `state` and `body` onto existing comments (`src/web/App.vue:648-660`). Until those four sites carry replies, no amount of component work can render a thread. Second — and this is the one blocking surprise — **the browser has no way to learn it is in a conversation session**. The session DTO is a strict Zod union with no `conversation` member, and neither Phase 27 nor the four Phase 28 plans add one; Phase 28 only adds a route that is *absent* for non-conversation sessions. The UI-SPEC's scope guard (`session.conversation === true`) therefore has nothing to read, and Phase 29 must add that field itself.

The third concentration is the merge path. `ReviewDraftState.accept()` unconditionally clears `pending` and `conflict`, so calling it from a poll tick would cancel an in-flight mutation's bookkeeping; the state machine needs a separate background-merge entry point that refuses to touch a draft with work in flight. The good news is that composer text is structurally safe: inline composer state lives in `WorkspaceState.files[fileId].composer`, which `replaceComments()` never touches, and `renderThreads()` re-renders threads with Vue's `render()` into a stable host node, which *patches* rather than remounts. The fourth is zone growth, where the existing `growThread` → `growThreadZone` path already resizes both paired zones and re-lays out the overlay widget; what it lacks is the "height actually changed" guard its sibling anchor-zone path has, which matters once a 2 s poll drives it.

**Primary recommendation:** Land the data plumbing first (session `conversation` flag + replies/`resolvedAt` through all four projection sites), then a `useConversationPolling` composable in `src/web/composables/` that owns the 2 s interval, the visibility listener and the revision short-circuit, and only then the five view surfaces. Do **not** decompose `App.vue` beyond extracting the polling composable and the unread set — a structural refactor of a 1931-line SFC inside a UI phase would put D-11's "existing Playwright suites pass unchanged" at risk for no behavioural gain.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Conversation-session discovery (`session.conversation`) | API / Backend (`src/server/capabilities.ts`, `src/contracts/api.ts`) | Browser (reads the flag) | Only the server knows the stdin opt-in; the browser must never infer it from a route 404. |
| Reply persistence (`addReply`) | API / Backend (landed Phase 26) | Browser (sends the mutation) | Server-authoritative CAS draft is the project's locked invariant; the browser never holds reply truth. |
| Reply author assignment | API / Backend | — | `replyAuthor = 'developer'` is fixed by the route (`src/server/routes.ts:468-473`); the browser cannot influence it (Phase 26 D-05). |
| Reply rendering / ordering | Browser | — | Pure presentation over the canonical draft's ordered `replies` array. |
| "New reply" and "Waiting for agent" derivations | Browser | — | Both are derived, never stored (Phase 26 D-07, Phase 28 D-10); deriving client-side costs no request. |
| Change detection (2 s poll) | Browser | API / Backend (`GET /api/draft`) | Polling is a browser scheduling concern; the server stays a plain read surface (no SSE/WebSocket — explicit non-goal). |
| Agent liveness truth | API / Backend (`GET /api/conversation/liveness`, Phase 28) | Browser (renders strings) | Phase 28 ships data only — "no rendering, no formatting decisions, no relative-time strings" (`28-04-PLAN.md:118`). |
| Unread state | Browser (session memory) | — | Locked session-scoped, never persisted, never part of the draft (D-08). |
| Announcements | Browser (`App.vue` single owner) | — | One live region exists; a second one would double-announce. |

## Standard Stack

### Core

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| vue | as locked in `package-lock.json` | SFC components, `render()` into Monaco zone hosts | Project stack constraint (`.claude/CLAUDE.md:38`) |
| monaco-editor | as locked | view zones + overlay widgets hosting thread cards | Project stack constraint (`.claude/CLAUDE.md:39`) |
| markdown-it | as locked | the one hardened renderer instance in `src/web/model/markdown-preview.ts` | Locked D-03 — reuse the module export, never a new instance |
| zod | as locked | `conversation` session field + liveness response parse | Project stack constraint (`.claude/CLAUDE.md:40`) |

### Supporting

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| vitest | as locked | pure-function unit tests over SFC `<script lang="ts">` exports | Formatter, derivations, merge decisions |
| @playwright/test | as locked | integration (stub Vite server) + e2e (packed CLI) behaviour | Every rendered-behaviour claim |

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| 2 s `setInterval` polling | SSE / WebSocket push | Explicit non-goal in the UI-SPEC § Non-Goals and D-07; would add a server transport Phase 28 does not define. |
| `session.conversation` flag | Probing `GET /api/conversation/liveness` and treating 404 as "not a conversation" | **Rejected** — fires a 404 on every non-conversation load, races first paint, and conflates "not a conversation session" with "Phase 28 not landed". See Gap 1. |
| New `ReplyComposer.vue` | Reusing `CommentComposer.vue` directly | UI-SPEC § Reply Composer already decided: a separate component, because the anchor header, "Fixed anchor" badge and move/discard semantics do not apply. Reuse the *classes*, not the component. |
| `IntersectionObserver` for "thread is on screen" | Manual `getBoundingClientRect()` on each tick | `IntersectionObserver` is the standard, cheaper primitive for D-08's "expanded **and** intersecting the viewport"; no polyfill needed in the Chromium-only Playwright target. |

**Installation:**

```bash
# none — this phase installs nothing
```

**Version verification:** not applicable; no package is added, removed or upgraded. All four core libraries are already in `package.json` and pinned through `package-lock.json`.

## Package Legitimacy Audit

| Package | Registry | Age | Downloads | Source Repo | Verdict | Disposition |
|---------|----------|-----|-----------|-------------|---------|-------------|
| — | — | — | — | — | — | No external package is installed by this phase |

**Packages removed due to [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** none

This phase adds no dependency, so the legitimacy gate has no input. `29-UI-SPEC.md` § Registry Safety independently records "no registry used", "no `components.json`", "do not initialise shadcn". The planner must not introduce a relative-time library (`dayjs`, `timeago.js`, …): the UI-SPEC § Relative Time Formatter specifies a five-branch formatter that is ~15 lines and must be a single shared implementation.

## Project Constraints (from `.claude/CLAUDE.md`)

| Directive | Source | Consequence for Phase 29 |
|---|---|---|
| Vue 3 + Vite + Monaco Diff Editor for the UI | `.claude/CLAUDE.md:17,38-39` | No alternative component framework, no second diff renderer. |
| Zod schemas shared by API, persistence and export | `.claude/CLAUDE.md:18,40` | The `conversation` session field and the liveness response must be Zod schemas in `src/contracts/`, not ad-hoc types. |
| Vitest for contracts, Playwright for the browser review flow | `.claude/CLAUDE.md:21,42` | Rendered behaviour is proven in Playwright; pure derivations in Vitest. Matches the existing split exactly. |
| Versioned JSON in `.loopnote/`; no browser-only source of truth | `.claude/CLAUDE.md:19` | Unread state is the one permitted exception — it is explicitly session-scoped, non-persisted UI state (D-08), not review data. |
| Derive TypeScript types from schemas, don't maintain parallel interfaces | `.claude/CLAUDE.md:40` | Bind the liveness consumer to `z.infer<typeof ConversationLivenessSchema>` from Phase 28, never to hand-written field names (Gap 2). |
| Project skills `spike-findings-loopnote`, `sketch-findings-loopnote` | `.claude/CLAUDE.md:109-110` | The UI-SPEC already cites `sketch-findings-loopnote` § Inline thread widget for the message meta line; the planner should not re-derive that layout. |

## Blocking Gaps Found (read these first)

### Gap 1 — the browser cannot learn it is in a conversation session [VERIFIED]

`29-UI-SPEC.md:38` states the scope guard reads "a single boolean read from the session capability (Phase 27 opt-in, surfaced to the browser by Phase 28): `session.conversation === true`". **That field does not exist and no planned phase creates it.**

Evidence, all read this session:

- `SessionResponseSchema` is a union of three `strictObject`s whose complete member lists are `base, head, mergeBaseOid, range, files, attached, support, repoName` / `patch, files, attached, support, repoName` / `uncommitted, files, attached, support, repoName` [VERIFIED: src/contracts/api.ts:398-463]. `strictObject` means an extra key is a parse failure, not an ignored extra.
- The conversation capability exists only **server-side**, as `readonly conversationCapable?: true` on both the options and the registry [VERIFIED: src/server/capabilities.ts:183, 229], forwarded at the four factory sites [VERIFIED: src/server/capabilities.ts:562, 860, 1218, 1587]. It is consumed by exactly one browser-facing branch today: the `addReply` gate that answers `403 conversationUnavailable` [VERIFIED: src/server/routes.ts:468-473].
- Phase 27 surfaced `conversation` on the **stdin request** schemas only [CITED: `.planning/phases/27-agent-capability-session-discovery/27-01-SUMMARY.md:59`], confirmed in code as `conversation: z.boolean().optional()` on all four request schemas [VERIFIED: src/contracts/request.ts:69, 84, 117, 137].
- Phase 28's browser-facing work is one route, `GET /api/conversation/liveness`, registered *inside* the conversation capability gate, with the explicit behaviour line "The route is absent for a session that is not conversation-capable." [CITED: `28-04-PLAN.md:110, 118`]. No Phase 28 plan touches `/api/session` or `SessionResponseSchema`.

**Recommendation (prescriptive).** Phase 29 adds the field, mirroring the shipped `support` capability idiom exactly:

```ts
// src/contracts/api.ts — beside SessionSupportCapabilitySchema (api.ts:393)
export const SessionConversationCapabilitySchema = z
  .strictObject({ enabled: z.literal(true) })
  .readonly();
```

Add `conversation: SessionConversationCapabilitySchema.optional()` to all three session arms, and forward it from `options.conversationCapable` at the four `SessionResponseSchema.parse({...})` sites [VERIFIED: src/server/capabilities.ts:417, 760, 1027, 1386]. Because the key is **omitted** (not `false`) in non-conversation sessions, the `/api/session` payload of a 2.2-style session stays byte-identical — which is what D-11's invariance test asserts. The browser then reads `session.value?.conversation?.enabled === true`, which is the same shape as the already-shipped `supportEnabled` computed.

Do **not** use the liveness route's presence as the guard (see Alternatives Considered).

### Gap 2 — the Phase 28 liveness field names are not fixed [ASSUMED]

`28-04-PLAN.md:118` describes the payload only in prose: "a liveness schema to `src/contracts/api.ts` carrying the optional last-checked time, the in-flight count, and a per-thread array of comment id, received flag and awaiting-answer flag", plus two negative constraints — "no cursor field and no token" [CITED: `28-04-PLAN.md:111, 127`] and "no rendering, no formatting decisions, no relative-time strings" [CITED: `28-04-PLAN.md:118`]. The actual identifiers are Phase 28's to choose; `28-04-PLAN.md:265` lists "the liveness response field names Phase 29 will bind to" as a hand-off item.

**Recommendation.** The planner must (a) make the liveness-consuming plan **depend on Phase 28 plan 04 having landed**, and (b) require the client to import and `safeParse` with Phase 28's exported schema (`ConversationLivenessSchema` or whatever name lands) rather than re-declaring the shape. One adapter function should map the parsed payload to the four UI-SPEC liveness strings, so a field rename is a one-line change. A `checkpoint:human-verify` before writing the liveness task is not needed — a typecheck against the landed schema is the real gate.

### Gap 3 — a `403 conversationUnavailable` reply failure is thrown, not returned [VERIFIED]

`sessionClient.mutate()` passes `allowedFailureStatuses = [404, 409, 500]` [VERIFIED: src/web/api/client.ts:229]. Any 403 therefore falls into the generic branch and throws `SessionClientError('security', SECURITY_FAILURE_MESSAGE)` [VERIFIED: src/web/api/client.ts:161-170], which renders the "This request is not available in the current session. Relaunch Loopnote from the terminal." message — not the UI-SPEC's `This review session has ended. Replies are no longer accepted.`

**Recommendation.** Add `403` to the allowed statuses for the mutation call so `DraftMutationFailureSchema`'s `conversationUnavailable` member [VERIFIED: src/contracts/api.ts:198] parses as a normal result. Verify the change does not alter behaviour for other mutation types: today no other mutation can answer 403 (the only 403 send site in `routes.ts` is the `addReply` gate at `:469`), so the widening is safe.

## Architecture Patterns

### System Architecture Diagram

```
 ┌──────────────── conversation session only ────────────────┐
 │                                                           │
 │  visibilitychange ──► useConversationPolling (2 s)         │
 │                            │                              │
 │            ┌───────────────┴───────────────┐              │
 │            ▼                               ▼              │
 │   GET /api/draft                 GET /api/conversation/   │
 │   (DraftView: comments,                   liveness        │
 │    replies, resolvedAt,                (Phase 28 data)    │
 │    verification, revision)                  │             │
 │            │                                │             │
 │     revision changed? ──no──► drop tick     │             │
 │            │ yes                            │             │
 │            ▼                                ▼             │
 │   reconcileDraftComments()        livenessLabel adapter   │
 │   (+ replies, + resolvedAt)       (4 strings, 5 s ticker) │
 │            │                                │             │
 │            ▼                                ▼             │
 │   reviewState.observe(draft)          StatusBar left      │
 │   workspace.replaceComments()           group item        │
 │            │                                              │
 │            ├──► unread set diff ──► announce() (1×/tick)  │
 │            │                   └──► FileRow .cbadge--unread
 │            │                   └──► CommentsTab • prefix   │
 │            ▼                                              │
 │   rebuild-annotations ──► DiffWorkspace.renderThreads()   │
 │            │                                              │
 │            ▼  Vue render() patches in place (no remount)  │
 │   CommentThread  ── messages list (max-h 320, scroll)     │
 │        │          ── waiting label (derived)              │
 │        │          ── ReplyComposer (text survives tick)   │
 │        ▼                                                  │
 │   resizeThreadZoneToContent → adapter.growThread          │
 │        → growThreadZone: both paired zones + overlay      │
 └───────────────────────────────────────────────────────────┘

 developer reply path (unchanged CAS discipline):
   ReplyComposer → sessionClient.mutate({type:'addReply', replyId:'reply_<uuid>',
                   commentId, body, expectedRevision})
                 → accepted ⇒ acceptReviewDraft(result.draft) ⇒ composer clears
                 → revisionConflict ⇒ existing conflict path, text preserved
```

### Recommended Project Structure

```
src/web/
├── composables/
│   └── useConversationPolling.ts   # NEW: interval + visibility + revision short-circuit
├── model/
│   ├── conversation-liveness.ts    # NEW: payload → one of 4 UI strings + transition detection
│   ├── relative-time.ts            # NEW: the single shared formatter (UI-SPEC § Relative Time)
│   ├── thread-messages.ts          # NEW: message list projection + isWaiting + hasNewReply
│   ├── unread-threads.ts           # NEW: pure set diff — which threads become unread this tick
│   ├── draft-reconciliation.ts     # EDIT: carry replies + resolvedAt
│   ├── review-draft-state.ts       # EDIT: observe() background merge + resolvedAt in projection
│   └── workspace-state.ts          # EDIT: WorkspaceComment gains replies (+ resolvedAt)
├── components/
│   ├── ReplyComposer.vue           # NEW
│   ├── ThreadMessages.vue          # NEW (used by CommentThread.vue)
│   ├── CommentThread.vue           # EDIT: message list, waiting label, hide Edit/Delete w/ replies
│   ├── FileRow.vue                 # EDIT: .cbadge--unread variant + accessible name
│   └── workbench/
│       ├── CommentsTab.vue         # EDIT: nested replies, unread •, waiting filter
│       └── StatusBar.vue           # EDIT: liveness item in the LEFT group
└── App.vue                         # EDIT: wire composable, unread set, announcements, props
```

Every `NEW` model file is a pure module with no Vue import — that is what makes it Vitest-testable in the repo's `environment: 'node'` config [VERIFIED: vitest.config.ts:8].

### Pattern 1: Read the conversation flag once, gate everything on one computed

**What:** A single `conversationEnabled` computed in `App.vue`, passed down as props; no component re-derives it.
**When to use:** Every new surface (D-11).

```ts
// src/web/App.vue — mirrors the shipped supportEnabled idiom
const conversationEnabled = computed(() => session.value?.conversation?.enabled === true);
```

`session.value` is assigned from `sessionClient.getSession()` at two sites [VERIFIED: src/web/App.vue:1479-1480, 1558-1559], so the flag is available as soon as the workbench renders and survives the Phase 25.1 refresh resync.

### Pattern 2: Carry replies and `resolvedAt` through all four projection sites

**What:** Four independent places strip reply data today. All four must change together or the thread renders empty.
**When to use:** Before any component work.

| Site | Current behaviour | Change |
|---|---|---|
| `reconcile()` [VERIFIED: src/web/model/draft-reconciliation.ts:41-52] | builds `WorkspaceComment` from `id, fileId, exactFile, side, line, body, state, createdAt, status, recordedAnchor` — `replies` and `resolvedAt` never copied | add `...(comment.replies === undefined ? {} : { replies: comment.replies })` and the same for `resolvedAt` (present only on the resolved arm) |
| `WorkspaceComment` [VERIFIED: src/web/model/workspace-state.ts:17-28] | no `replies`, no `resolvedAt` | add both as optional readonly fields |
| `acceptedWorkspaceComments()` [VERIFIED: src/web/App.vue:648-660] | for an existing comment returns `{ ...previous, state: comment.state, body: comment.body }` — a mutation response would keep **stale** replies | also copy `replies` (and `resolvedAt`) from the accepted draft |
| `projectCanonicalDraft()` [VERIFIED: src/web/model/review-draft-state.ts:38-53] | keeps `replies`, drops `resolvedAt` | add `resolvedAt` to `ReviewCommentProjection` (`src/web/model/comment-groups.ts`) and to the projection |

`resolvedAt` exists only on the resolved arm of both the on-disk and view schemas [VERIFIED: src/contracts/draft.ts:152-163; src/contracts/api.ts:100-108], so the type must be optional, not nullable.

**Verbatim reply shape** [VERIFIED: src/contracts/draft.ts:133-140]:

```ts
export const DraftReplySchema = z
  .strictObject({
    id: ReplyIdSchema,
    author: ReplyAuthorSchema,
    body: CommentBodySchema,
    createdAt: z.string().datetime(),
  })
  .readonly();
```

with `ReplyIdSchema = z.string().regex(/^reply_[0-9a-f-]{36}$/u)` and `ReplyAuthorSchema = z.enum(['developer', 'agent'])` [VERIFIED: src/contracts/draft.ts:16-17], and `replies: z.array(DraftReplySchema).max(500).readonly().optional()` on both comment arms [VERIFIED: src/contracts/draft.ts:152, 161].

### Pattern 3: One polling composable, modelled on the three shipped visibility-gated intervals

**What:** `useConversationPolling()` owns the interval, the `visibilitychange` listener and teardown.
**When to use:** The only timer this phase adds, besides the shared 5 s relative-time ticker.

The repo has three instances of the same shape — patch status, support status and the worktree indicator — each a `refreshXWhenVisible()` guarded by `document.visibilityState === 'visible'`, registered as both a `visibilitychange` listener and a `window.setInterval(…, 30_000)`, with a matching `stopX()` that removes both [VERIFIED: src/web/App.vue:1315-1317, 1352-1364, 1405-1420]. Copy that shape with `2_000` and a conversation guard:

```ts
function startConversationPolling(): void {
  if (!conversationEnabled.value) return;              // D-11
  document.addEventListener('visibilitychange', pollWhenVisible);
  conversationInterval = window.setInterval(pollWhenVisible, 2_000);
}
```

`pollWhenVisible()` must also fire **immediately** on the visible transition (D-07 "refresh immediately on visibility") — `refreshSupportWhenVisible` is the existing precedent for a listener that does exactly that.

### Pattern 4: Composer-safe merge — short-circuit on revision, then merge through the existing paths

**What:** A tick that changes nothing must do nothing; a tick that changes something must not clear pending work.
**When to use:** Every poll tick (THREAD-12, locked).

Three facts make this tractable, all verified:

1. **Inline composer text is structurally safe.** It lives in `WorkspaceState.files[fileId].composer` [VERIFIED: src/web/model/workspace-state.ts:42-47], and `replaceComments()` rebuilds only `comments`: `state = { ...state, comments: [...comments] }` [VERIFIED: src/web/model/workspace-state.ts:468-471]. `files` — and therefore composer text, status, scrollTop and focused line — is untouched.
2. **Thread components are patched, not remounted.** `renderThreads()` calls `render(h(CommentThread, {...}), node)` into the same `renderedThreadNodes` host for every `toKeep` id [VERIFIED: src/web/components/DiffWorkspace.vue:223-247]; Vue patches a same-type vnode in place, so a `ReplyComposer`'s textarea DOM node, its value, focus and selection all survive. The `toCreate`/`toRemove` sets come from `diffThreadIds`, keyed on comment id only [VERIFIED: src/web/model/thread-zone-diff.ts:9-21] — an id-stable thread is never torn down.
3. **`accept()` is the wrong entry point for a poll.** It sets `pending = null; latestConflict = null` unconditionally [VERIFIED: src/web/model/review-draft-state.ts, `accept()`], which would erase the bookkeeping of a mutation that is still in flight — and `start()` refuses any new mutation while `pending !== null`, so the lock is load-bearing.

**Prescription:** add a background-merge method to `ReviewDraftState`:

```ts
observe(draft: ReviewCanonicalDraft): boolean {
  if (pending !== null || latestConflict !== null) return false; // never clobber in-flight work
  if (draft.revision === canonical.revision) return false;       // nothing new
  canonical = freezeCanonical(draft);
  return true;                                                   // buffers untouched
}
```

`commentBuffers`, `summaryBuffer`, `retained*` are all left alone — that is the whole point. In `App.vue`, skip the entire merge (including `workspace.replaceComments()`) when `observe()` returns `false`. This also removes the dominant source of per-tick churn described in Pitfall 1.

A reply that lands while the developer is mid-edit of the same thread body is a pending-mutation case, not a merge case: the tick is simply dropped and the next one (≤2 s later) merges, which still satisfies the 5 s budget.

### Pattern 5: The reply mutation — client-generated id, server-returned truth

**What:** `addReply` through the existing mutation client; the composer clears only on the server's canonical draft (D-02).

The contract is already landed [VERIFIED: src/contracts/api.ts:79-85]:

```ts
z.strictObject({
  type: z.literal('addReply'),
  expectedRevision: RevisionSchema,
  commentId: CommentIdSchema,
  replyId: ReplyIdSchema,
  body: CommentBodySchema,
}),
```

- `replyId` is `reply_${crypto.randomUUID()}` generated in the browser, and **must be reused on retry** — Phase 26 D-01 makes re-sending the same id on the same thread idempotent.
- `body` is validated by `CommentBodySchema`: `.max(100_000)` and a non-blank refinement [VERIFIED: src/contracts/draft.ts:18-21]. The UI-SPEC's `Write a reply before sending it.` must therefore gate on `body.trim() !== ''` client-side, matching the server's `trim().length > 0` rule exactly.
- Outcomes to handle: `accepted` (clear the composer, re-render chips from `result.draft`), `revisionConflict` (existing path at `src/web/App.vue:826-853`, text preserved), `replyLimitExceeded` → the 500-cap notice, `conversationUnavailable` → the session-ended notice (needs Gap 3 fixed), `persistenceFailure` → the generic retry notice.
- Reuse `mutateReview(...)`'s `successfulBuffer` discipline so the reply draft is only dropped on acceptance.

### Pattern 6: Hardened Markdown in message bodies

**What:** Import the module function; never construct a renderer.

```ts
import { renderMarkdownPreview } from '../model/markdown-preview.js';
// …
<div class="thread-message__body" v-html="renderMarkdownPreview(message.body)" />
```

The module owns exactly one `MarkdownIt` instance configured `html: false, linkify: false, typographer: false`, with `validateLink` restricted to `https?:`/`mailto:`, a `link_open` rule forcing `target="_blank" rel="noopener noreferrer"`, an image rule that refuses non-`http(s)` schemes and renders remote images as inert text [VERIFIED: src/web/model/markdown-preview.ts]. `html: false` is what makes `v-html` safe here; the only other `v-html` in the app is the summary preview [VERIFIED: src/web/components/SummarySection.vue:235], which uses the same function — so this is a continuation of an existing, reviewed pattern, not a new trust boundary. No inline `<style>`/`<script>` is ever emitted, so the production CSP is unchanged (THREAD-13).

### Pattern 7: Comments tab — nested reply rows and the waiting filter

**What:** Extend the existing group/row structure; do not restructure it.

The tab renders `comments-tab__groups` → `comments-tab__group` → `comments-tab__rows` → `comments-tab__row`, with the row carrying `role="button" tabindex="0"` and click/Enter/Space all emitting the same `reveal` [VERIFIED: src/web/components/workbench/CommentsTab.vue]. Reply rows nest under their thread row with the same `padding-inline-start: var(--space-4)` step the tab already uses for `.comments-tab__rows`, and activate the identical `reveal` emit (UI-SPEC § Replies in the tab). Group disclosure state stays local to the component, per the comment at `CommentsTab.vue:26-30` citing `24-PATTERNS.md`'s disclosure-state rule — the new **filter** state is likewise session-scoped and local, but the **unread** set is not: it is owned by `App.vue` because the file tree needs it too.

### Pattern 8: Unread badge plumbing

**What:** One `Set<string>` in `App.vue`, two consumers.

The file-tree badge is computed per row from two props: `showCommentBadge = commentBadgesEnabled && openCommentCount > 0` and `commentBadgeLabel = \`${openCommentCount} open comment${openCommentCount === 1 ? '' : 's'}\`` [VERIFIED: src/web/components/FileRow.vue:81-86], rendered as `<span class="cbadge" :aria-label="commentBadgeLabel">` with a `UiIcon name="comment"` and an `aria-hidden` count [VERIFIED: src/web/components/FileRow.vue:111-114]. `openCommentCount` arrives from `App.vue`'s `openCommentCounts` map, built over `workspaceComments` filtered to `state === 'open'` with a non-null `fileId` [VERIFIED: src/web/App.vue:324-331].

**Prescription:** add a sibling `unreadCountsByFileId` computed in `App.vue` and thread one extra prop (`unreadCount`, default `0`) through `FileTree.vue` → `FileRow.vue` alongside the four existing `comment-badges-enabled` forwarding sites [VERIFIED: src/web/components/FileTree.vue:452, 509, 524, 552]. `FileRow` then switches the class to `.cbadge .cbadge--unread`, prepends the `•` glyph, and swaps the accessible name to `{n} unread repl{y|ies}` while unread — all per the UI-SPEC. Note the existing badge counts **open** comments; an unread reply in a *resolved* thread must still badge, so the unread count is its own map, not a filter of the open map.

### Pattern 9: Single announcement owner

**What:** Call the existing `announce()`; introduce no second region.

```ts
function announce(message: string): void {
  liveMessage.value = message;
  liveMessageVersion.value += 1;
}
```

[VERIFIED: src/web/App.vue:523-526]. The region is rendered once with `:key="liveMessageVersion" :data-announcement-version="liveMessageVersion"` [VERIFIED: src/web/App.vue:1926], which is what forces a re-announcement of an identical string. The `data-announcement-version` attribute is what the live-region Playwright suites assert on — `tests/e2e/live-region-announcements.spec.ts` and `tests/e2e/live-region-outcome-audit.spec.ts` exist and must keep passing.

Two existing strings are reused verbatim and must not be re-worded: `THREAD_HAS_REPLIES_NOTICE = 'Comment has a reply from the agent and cannot be deleted. Resolve the thread instead.'` [VERIFIED: src/web/App.vue:788] and the reopen counts string `Comment reopened. ${open} open, ${resolved} resolved.` [VERIFIED: src/web/App.vue:819]. The UI-SPEC requires the reply-sent announcement to be **suppressed** when a reply reopens a resolved thread, so one action yields one announcement.

### Pattern 10: Status-bar liveness item in the left group

**What:** A non-interactive `<span>` after the identifier.

The left group is `<div class="statusbar__left">` containing a `UiIcon name="lock"` and `<span>{{ identifier }}</span>`; the right group carries `role="toolbar"` [VERIFIED: src/web/components/workbench/StatusBar.vue template]. A non-focusable `<span>` inside a `role="toolbar"` container would break the toolbar's focusable-children contract — and `tests/e2e/toolbar-roles.spec.ts` exists to catch exactly that — so the UI-SPEC's "left group" placement is load-bearing, not cosmetic.

`StatusBar.vue` already exports pure label helpers from its `<script lang="ts">` block (`openCommentSegment`, `staleCommentSegment`, `emphasisLabel`) that are unit-tested directly [VERIFIED: src/web/components/workbench/StatusBar.vue:1-18; tests/unit/status-bar.test.ts]. Add `livenessLabel(payload, now)` as a fourth pure export and test it the same way — that is the cheapest possible coverage of the four AGENT-10 strings.

### Pattern 11: Derived thread states (no new server data)

```
hasNewReply(c)  = c.state === 'resolved'
                  && c.resolvedAt !== undefined
                  && (c.replies ?? []).some(r => r.createdAt > c.resolvedAt)   // Phase 26 D-07

isWaiting(c)    = c.state === 'open'
                  && ((c.replies ?? []).at(-1)?.author ?? 'developer') === 'developer'  // Phase 28 D-10
```

Both are pure functions over the canonical draft. `isWaiting` deliberately treats a thread with **no replies** as waiting, matching Phase 28's behaviour line "a thread with no replies at all is waiting" [CITED: `28-04-PLAN.md:107`]. Timestamps are RFC-3339 strings from `z.string().datetime()`, so lexicographic `>` is a correct ordering for UTC `Z` values — and the draft schema already enforces chronological reply order via its superRefine (`previousCreatedAt` check, `src/contracts/draft.ts`).

Deriving both client-side means the Comments-tab waiting filter and the inline waiting label stay correct even when the liveness route is unavailable — which is what the UI-SPEC's "partial — canonical draft merges but liveness payload is absent" row requires.

### Anti-Patterns to Avoid

- **Calling `reviewState.accept()` from a poll tick.** Clears `pending`/`conflict` and will cancel an in-flight mutation's bookkeeping. Use `observe()` (Pattern 4).
- **Re-keying `CommentThread` to force a reply re-render.** A changed `:key` remounts the component and destroys composer DOM, focus and selection — the exact THREAD-12 failure. Vue's patch already handles new replies.
- **A second live region, or `aria-live` on the liveness item.** D-09 forbids per-second announcements; the UI-SPEC pins liveness announcements to binary-state transitions only.
- **A `.comment-thread--conversation` modifier applied unconditionally.** D-11 forbids *any* new class/attribute on existing elements in non-conversation sessions.
- **Rendering `Waiting for agent` as `ReviewStateBadge kind="pending"`.** That kind renders `<span class="ui-spinner">` [VERIFIED: src/web/components/ui/ReviewStateBadge.vue:50]; D-10 says static.
- **A per-component relative-time interval.** One shared 5 s ticker drives every consumer (UI-SPEC § Relative Time Formatter); N timers would also produce N re-render storms.
- **Optimistic reply insertion.** The project's locked invariant is server-returned canonical draft state only.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Rendering reply Markdown | a second `MarkdownIt` / a sanitiser | `renderMarkdownPreview()` | Locked D-03; the shipped instance already pins `html:false`, link/image validators and `rel="noopener noreferrer"` |
| Growing the inline card | manual `changeViewZones` in the component | `adapter.growThread()` via `resizeThreadZoneToContent()` | Resizes **both** paired zones and re-lays out the overlay widget in one place [VERIFIED: src/web/monaco/diff-adapter.ts:847-857]; a one-sided resize desynchronises the side-by-side panes |
| Deciding which thread zones to create/remove | ad-hoc diffing in `renderThreads` | `diffThreadIds()` | Already unit-tested (`tests/unit/thread-zone-diff.test.ts`) and already drives the create/keep/remove split |
| Announcing to screen readers | a new `aria-live` container | `announce()` | One owner; the version-keyed region is what makes repeated identical strings re-announce |
| Re-reconciling draft comments to workspace comments | bespoke mapping in the poll handler | `reconcileDraftComments()` | Owns the base/head exact-path index, the `exactFile` availability collapse, and anchor verification status [VERIFIED: src/web/model/draft-reconciliation.ts:25-62] |
| Detecting a delete/reply race | new client-side race logic | `resolveDeleteConflict()` | Already distinguishes `threadHasReplies` / `retryDelete` / `alreadyDeleted` from the conflict's canonical draft [VERIFIED: src/web/model/review-draft-state.ts] |
| Relative time | `dayjs` / `timeago.js` | the 5-branch formatter in UI-SPEC § Relative Time | ~15 lines, no dependency, and the exact bucket boundaries are part of the approved contract |
| Knowing whether a thread is on screen | scroll maths on every tick | `IntersectionObserver` | D-08's clearing rule is literally "expanded **and** intersecting the viewport" |

**Key insight:** every "hard" part of this phase was solved once already for comments in Phases 23–26. The failure mode here is not writing bad new code — it is writing *parallel* code beside a working path (a second renderer, a second resize helper, a second live region, a second merge entry point) that then drifts.

## Common Pitfalls

### Pitfall 1: The 2 s tick re-renders every thread and relayouts every zone

**What goes wrong:** `renderThreads` is watched on `() => [props.comments, props.collapsedByCommentId, props.editingCommentId, props.commentBuffers]` — a **non-deep** watch on array/map identity [VERIFIED: src/web/components/DiffWorkspace.vue:412]. `workspace.replaceComments()` builds a fresh array every call [VERIFIED: src/web/model/workspace-state.ts:468-471], so every poll tick re-renders all threads and schedules `resizeThreadZoneToContent` for each, which calls `growThread` → two `changeViewZones` + `layoutZone` + `layoutOverlayWidget` [VERIFIED: src/web/monaco/diff-adapter.ts:847-857]. With N visible threads that is 2N zone layouts every 2 s, forever, even when nothing changed.
**Why it happens:** identity-based watching plus an unconditional merge.
**How to avoid:** the revision short-circuit in Pattern 4 (do not call `replaceComments()` when the revision is unchanged), **plus** a changed-height guard in `resizeThreadZoneToContent` mirroring the one the anchor-zone path already has — `if (Math.abs(zone.clientHeight - height) > 1)` [VERIFIED: src/web/components/DiffWorkspace.vue:479-483]. The thread path has no such guard today.
**Warning signs:** visible jitter in the diff gutter at a steady 2 s beat; Monaco scroll position nudging on idle.

### Pitfall 2: `GET /api/draft` re-verifies every anchor on every request

**What goes wrong:** the draft view maps each comment through `capabilities.verifyAnchor(comment.anchor)` [VERIFIED: src/server/routes.ts:94-104], and `verifyAnchor` scans the frozen changed-file map and then `readSide(...)` → `reader.read(blobOid, { maxBytes: MAX_INLINE_TEXT_BYTES })` [VERIFIED: src/server/capabilities.ts:462-485, 340-358]. There is no cache (`grep -c cache src/server/capabilities.ts` → `0`). At a 2 s cadence this is O(comments) blob reads per tick, forever, for a session the developer may leave open for hours.
**Why it happens:** the draft view was designed for occasional reads (load, refresh, conflict reload), not for a steady poll.
**How to avoid:** keep the visibility gate strict (D-07 already pauses on hidden), and treat the cost as bounded-but-real; it is the strongest argument for *not* raising the cadence below 2 s and for not adding a second concurrent draft consumer. The planner should record this as a known cost rather than invent a cache inside a UI phase — a read cache in `capabilities.ts` is a server concern with its own invalidation design.
**Warning signs:** CPU on the Loopnote process while the browser idles on a session with many comments.

### Pitfall 3: `accept()` from a poll cancels an in-flight mutation

**What goes wrong:** `accept()` sets `pending = null` and `latestConflict = null`; `start()` then lets a second mutation begin while the first is still in flight, and a late conflict from the first arrives against a draft the state machine thinks is clean.
**How to avoid:** Pattern 4's `observe()`, which refuses to merge while `pending !== null || latestConflict !== null`.
**Warning signs:** a reply appearing twice, or an export conflict banner that clears itself.

### Pitfall 4: A scrollable message list inside a Monaco **overlay widget**

**What goes wrong:** the thread card is not an ordinary DOM node in the page — it is an `IOverlayWidget` whose `domNode` (`.monaco-thread-widget`) is positioned by the paired spacer zones' `onDomNodeTop` callback [VERIFIED: src/web/monaco/diff-adapter.ts:808-833, and again for the single-pane adapter at :1316]. Wheel events inside that node propagate to the editor, which owns scrolling for its own surface; a wheel over the new `.thread-messages` scroller can therefore scroll the **diff** instead of the message list once the list hits its bounds (or, depending on handler order, in addition to it).
**Why it happens:** overlay widgets sit inside the editor's overflow guard and do not get Monaco's `suppressMouseDown`-style wheel isolation (`suppressMouseDown` is set on the *spacer zones*, not the widget).
**How to avoid:** verify the behaviour in an integration spec before styling anything else, and if it reproduces, stop wheel propagation on the scroller (`@wheel.stop` on `.thread-messages`) while keeping keyboard scrolling via the UI-SPEC's conditional `tabindex="0" role="group" aria-label="Messages"`.
**Warning signs:** scrolling a long conversation also moves the code behind it.
**Status:** [ASSUMED] — this follows from the overlay-widget construction read this session, but no probe was run in a browser; it is listed as A1 in the Assumptions Log and belongs in the first UI task's verification.

### Pitfall 5: Replies silently vanish after a mutation

**What goes wrong:** `acceptedWorkspaceComments()` rebuilds existing comments as `{ ...previous, state, body }` [VERIFIED: src/web/App.vue:648-660] — `previous` is the pre-mutation workspace comment. After Pattern 2 adds `replies` to `WorkspaceComment`, a `resolveComment` round-trip would preserve *stale* replies while the draft moved on.
**How to avoid:** copy `replies`/`resolvedAt` from the accepted draft comment, not from `previous`.
**Warning signs:** a reply posted in another tab disappears when you resolve the thread.

### Pitfall 6: Mutation responses carry no anchor verification

**What goes wrong:** `DraftMutationAcceptedSchema.draft` is `ReviewDraftV1Schema` [VERIFIED: src/contracts/api.ts:175-180] — the on-disk shape, with **no** `verification` field; only `DraftViewSchema`'s comments carry it [VERIFIED: src/contracts/api.ts:88-121]. That is exactly why two different merge paths exist (`acceptedWorkspaceComments` preserving `status`, versus `reconciledWorkspaceComments` rebuilding it).
**How to avoid:** the poll must go through `getDraft()` + `reconcileDraftComments()`, never through a mutation-shaped merge; and the accepted-mutation path must keep preserving `status` from `previous`.
**Warning signs:** `Anchor moved` chips flickering on every reply.

### Pitfall 7: 403 on reply is reported as a security failure

Covered as **Gap 3**. Symptom: replying in an ended session shows "Relaunch Loopnote from the terminal" instead of the UI-SPEC's session-ended copy.

### Pitfall 8: The unread badge collides with the open-comment badge

**What goes wrong:** `FileRow`'s badge is gated on `openCommentCount > 0` [VERIFIED: src/web/components/FileRow.vue:81-83]. An unread agent reply in a **resolved** thread has `openCommentCount === 0` for that file, so the badge would not render at all.
**How to avoid:** make the unread variant render on `unreadCount > 0` independently of the open count, and define the accessible name precedence (UI-SPEC: `{n} unread repl{y|ies}` replaces the open-comments name *only while unread*).
**Warning signs:** THREAD-14 passes for open threads and silently fails for resolved ones.

### Pitfall 9: `renderMarkdownPreview('')` returns `<p>No summary yet</p>`

**What goes wrong:** the function's empty-string branch is summary-specific [VERIFIED: src/web/model/markdown-preview.ts, final export]. A blank reply body would render "No summary yet" inside a thread.
**Why it happens:** the helper was written for one caller.
**How to avoid:** reply bodies cannot be blank (`CommentBodySchema` refuses blank [VERIFIED: src/contracts/draft.ts:18-21]), so this is unreachable through the server — but the composer preview path (if any) and any test fixture must not pass `''`. Do **not** "fix" the helper: the summary pane depends on that string.

### Pitfall 10: Liveness text re-announcing every tick

**What goes wrong:** binding the liveness string into a region that is or becomes `aria-live` produces an announcement every 5 s ("checked 15 s ago", "checked 20 s ago", …).
**How to avoid:** the item is a plain `<span>` with no `aria-live`; announcements fire only on the listening ↔ not-listening transition (UI-SPEC § Announcements). Keep the transition detection in the pure liveness model so it is unit-testable.

### Pitfall 11: Non-conversation invariance broken by a shared template

**What goes wrong:** adding an always-rendered wrapper (even an empty `<div class="thread-messages">`) changes the non-conversation thread card's height, which changes the zone height, which can shift Monaco layout assertions in the shipped suites.
**How to avoid:** D-11 + UI-SPEC § Scope Guard: `v-if`, never `v-show`; the message-list wrapper is not introduced when there are no replies and no composer. Prove it with a geometry assertion, not just a visibility one (see Validation Architecture).

### Pitfall 12: Polling started before the session flag is known

**What goes wrong:** `startConversationPolling()` called in `onMounted` reads `conversationEnabled` before `/api/session` resolves, so it no-ops and never starts.
**How to avoid:** start it from the same place the session lands (`session.value = …` at `src/web/App.vue:1479-1480`/`1558-1559`) or from a `watch(conversationEnabled, …, { immediate: true })` that also tears down on `false`. The shipped `startSupportStatus()` has the same precondition shape (`if (!supportEnabled.value) return` [VERIFIED: src/web/App.vue:1352-1356]) and is called after the session resolves.

### Pitfall 13: Deleting the delete affordance breaks existing suites

**What goes wrong:** D-06 removes `Delete thread` / `Edit comment` from the header when a thread has replies [VERIFIED as currently unconditional: src/web/components/CommentThread.vue template, the Edit button gated only on `comment.state === 'open'` and Delete gated on nothing]. Existing specs that click `Delete thread` on a reply-less thread must keep working — the gate must be `replies.length === 0`, which is vacuously true for every 2.2-era fixture.
**How to avoid:** gate on reply count, never on the conversation flag alone, and never disable-instead-of-hide (the UI-SPEC is explicit: prevented, not explained).

## Code Examples

### Reading the conversation flag (after Gap 1 is closed)

```ts
// src/web/App.vue
const conversationEnabled = computed(() => session.value?.conversation?.enabled === true);
```

### The visibility-gated interval (shape copied verbatim from the shipped pattern)

```ts
// Source: src/web/App.vue:1352-1364 (support status), adapted to 2 s
function startConversationPolling(): void {
  if (!conversationEnabled.value) return;
  document.addEventListener('visibilitychange', pollConversationWhenVisible);
  conversationInterval = window.setInterval(pollConversationWhenVisible, 2_000);
}

function stopConversationPolling(): void {
  document.removeEventListener('visibilitychange', pollConversationWhenVisible);
  if (conversationInterval !== undefined) window.clearInterval(conversationInterval);
  conversationInterval = undefined;
}
```

### The paired-zone resize, with the missing guard added

```ts
// Source: src/web/components/DiffWorkspace.vue:195-198 (current), plus the
// >1px guard that already exists for the anchor zone at :479-483
function resizeThreadZoneToContent(commentId: string, node: HTMLElement): void {
  const contentHeight = node.firstElementChild?.scrollHeight ?? node.scrollHeight;
  const height = Math.max(140, contentHeight + 16);
  if (Math.abs(node.clientHeight - height) <= 1) return;
  adapter?.growThread(commentId, height);
}
```

### Derived states

```ts
// src/web/model/thread-messages.ts
export function hasNewReply(c: ReviewCommentProjection): boolean {
  if (c.state !== 'resolved' || c.resolvedAt === undefined) return false;
  return (c.replies ?? []).some((reply) => reply.createdAt > c.resolvedAt!);
}

export function isWaitingForAgent(c: ReviewCommentProjection): boolean {
  if (c.state !== 'open') return false;
  return ((c.replies ?? []).at(-1)?.author ?? 'developer') === 'developer';
}
```

### Sending a reply

```ts
function sendReply(commentId: string, body: string): void {
  if (body.trim() === '') return;                       // mirrors CommentBodySchema's refinement
  mutateReview({
    type: 'addReply',
    expectedRevision: reviewDraft.value?.canonical.revision ?? 0,
    commentId,
    replyId: `reply_${crypto.randomUUID()}`,            // reuse this id on retry (Phase 26 D-01)
    body,
  }, commentId);
}
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| Comments are single-body records | Comments are threads with an ordered, immutable `replies` array | Phase 26 (landed) | The view model must carry `replies`; four projection sites still drop them |
| Delete always available | `deleteComment`/`editComment` refused when replies exist (`threadHasReplies`) | Phase 26 (landed) | Header actions become conditional (D-06) |
| Conversation capability is server-only | Still server-only — **no browser-visible flag yet** | Phase 27/28 as planned | Phase 29 must add it (Gap 1) |
| No browser-visible liveness | `GET /api/conversation/liveness` (data only) | Phase 28 (planned, not landed) | Phase 29 renders; field names TBD (Gap 2) |
| Browser refreshes on user action only | 2 s poll in conversation sessions | Phase 29 | First steady-state poll of the draft; see Pitfall 2 |

**Deprecated/outdated:** nothing in this area is deprecated. Note that `21/23/24-UI-SPEC`-era structures (thread frame, chips, Comments-tab rows) are current and are the extension points, not legacy.

## Runtime State Inventory

Not applicable — Phase 29 is additive UI work with no rename, refactor, migration, or string replacement. No stored data, service configuration, OS registration, secret name, or build artifact changes identity. The one piece of new runtime state (the unread `Set<string>`) is deliberately browser-memory-only and dies with the tab (D-08).

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | build + tests | ✓ | repo requires `>=24` (`.claude/CLAUDE.md:66`) | — |
| npm + `package-lock.json` | all deps already pinned | ✓ | — | — |
| Playwright (chromium) | integration + e2e specs | ✓ | configured `headless: true`, `workers: 1`, `retries: 0`, `timeout: 30_000` [VERIFIED: playwright.config.ts] | — |
| Vitest + `@vitejs/plugin-vue` | unit tests over SFC script exports | ✓ | `environment: 'node'` [VERIFIED: vitest.config.ts] | — |
| Vite dev server | the stub-API integration harness | ✓ | used by `tests/integration/anchored-workspace.spec.ts:184-308` | — |
| Packed runtime artifact (`scripts/pack-runtime.mjs`) | real-CLI e2e specs | ✓ | — | — |
| Phase 28 `GET /api/conversation/liveness` | AGENT-10 liveness item | ✗ (planned) | — | The draft-derived surfaces (replies, waiting label, unread, filter) all work without it; only the status-bar item degrades |

**Missing dependencies with no fallback:** none.
**Missing dependencies with fallback:** the Phase 28 liveness route — sequence the liveness task after Phase 28 plan 04 lands; everything else in Phase 29 is independent of it.

## Validation Architecture

> `.planning/config.json` sets `workflow.nyquist_validation: false`; this section is included because the phase assignment requested it. `workflow.tdd_mode` is `true`, so tasks are expected test-first.

### Test Framework

| Property | Value |
|----------|-------|
| Framework | Vitest (`environment: 'node'`, vue plugin) + Playwright (chromium, 1 worker, 0 retries) |
| Config file | `vitest.config.ts`, `playwright.config.ts` |
| Quick run command | `npx vitest run tests/unit/<file>.test.ts` |
| Full suite command | `npx vitest run --no-file-parallelism` then `npx playwright test` |

### Phase Requirements → Test Map

| Req ID | Behavior | Test Type | Automated Command | File Exists? |
|--------|----------|-----------|-------------------|-------------|
| THREAD-10 | replies project through reconcile + accept without loss | unit | `npx vitest run tests/unit/draft-reconciliation.test.ts` | ✅ (extend) |
| THREAD-10 | reply posts, composer clears only on canonical draft | integration | `npx playwright test tests/integration/anchored-workspace.spec.ts` | ✅ (extend) or new `conversation-threads.spec.ts` |
| THREAD-10 | replies listed in order in the Comments tab | unit + integration | `npx vitest run tests/unit/comments-tab-groups.test.ts` | ✅ (extend) |
| THREAD-11 | author label + relative time + absolute accessible name | unit | new `tests/unit/relative-time.test.ts`, `tests/unit/thread-messages.test.ts` | ❌ Wave 0 |
| THREAD-12 | agent reply visible ≤5 s, composer text/focus/selection intact | integration | new `tests/integration/conversation-polling.spec.ts` | ❌ Wave 0 |
| THREAD-12 | unchanged revision performs no merge and no zone relayout | unit | `observe()` returns `false` — `tests/unit/review-draft-state.test.ts` | ❌ Wave 0 (no such file today) |
| THREAD-13 | reply Markdown hardened; no script/inline style; links get `rel` | e2e | `npx playwright test tests/e2e/rendered-markdown-security.spec.ts` | ✅ (extend) |
| THREAD-14 | unread badge appears on file row + tab, clears on reveal | integration | new `tests/integration/conversation-polling.spec.ts` | ❌ Wave 0 |
| AGENT-10 | four liveness strings from a payload + clock | unit | new `tests/unit/conversation-liveness.test.ts` | ❌ Wave 0 |
| AGENT-10 | waiting filter count + empty state | unit + integration | `tests/unit/thread-messages.test.ts` + tab spec | ❌ Wave 0 |
| D-11 | non-conversation session is byte-identical | api + e2e | `npx vitest run tests/api/session.test.ts` (no `conversation` key present) + the full shipped Playwright suite unchanged | ✅ (extend) |

### Sampling Rate

- **Per task commit:** the single `npx vitest run tests/unit/<file>` for that task, plus `npm run typecheck:web` when a `.vue` or contract file changed.
- **Per wave merge:** `npx vitest run --no-file-parallelism` (the `--no-file-parallelism` flag is required — see the known timeout note in Known Flake Patterns).
- **Phase gate:** `npx playwright test` green with **no selector edits to pre-existing specs** (D-11 is verified by the absence of a diff in those files, not only by their passing).

### Wave 0 Gaps

- [ ] `tests/unit/relative-time.test.ts` — the five formatter buckets + the liveness `checked just now` composition
- [ ] `tests/unit/thread-messages.test.ts` — `hasNewReply`, `isWaitingForAgent`, message ordering, zero-replies cases
- [ ] `tests/unit/conversation-liveness.test.ts` — four states, the 2-minute boundary, 3-consecutive-failure degradation, transition detection
- [ ] `tests/unit/unread-threads.test.ts` — which ids become unread for a given (previous draft, next draft, currently-viewed id) triple
- [ ] `tests/unit/review-draft-state.test.ts` — **no such file exists today**; add at minimum `observe()` refuses while pending/conflict, and returns `false` on an unchanged revision
- [ ] `tests/integration/conversation-polling.spec.ts` — the stub-server harness for arrival/unread/composer-survival
- [ ] Session-flag coverage in `tests/api/session.test.ts` — present when conversation-capable, **key absent** otherwise

### Driving agent replies in tests (the assignment's open question — answered)

Two harnesses already exist and the right answer differs per layer. **No test-only injection route is needed, and none should be added.**

**Layer 1 — integration (stub Vite server): the primary harness for every UI behaviour.**
`tests/integration/anchored-workspace.spec.ts` starts a real Vite dev server with a plugin whose `configureServer` registers middleware for `/api/session`, `/api/draft`, `/api/draft/mutations` and `/api/files`, serving mutable module-scope fixtures [VERIFIED: tests/integration/anchored-workspace.spec.ts:184-308]. An "agent reply arrives" is simply: mutate the fixture array, bump `revision`, and let the next 2 s tick deliver it — fully deterministic, no child process, no timing race. Add `/api/conversation/liveness` to the same plugin for AGENT-10. The spec opens the app with `page.goto(`${origin}${resumeQuery}#token=${token}`)` and asserts zero console warnings/errors via `expect(entries).toEqual([])` [VERIFIED: :311-322] — keep that assertion, it will catch a Zod parse failure on the new session field immediately.

**Layer 2 — e2e (real packed CLI): one proof that the real agent route drives the real browser.**
`tests/e2e/pinned-session.spec.ts` already has every piece: `conversationRangeRequest()` adds `conversation: true` to the stdin request [VERIFIED: :100-107]; `startSessionCli()` spawns the packed binary with separate stdout/stderr descriptors and does **not** wait for exit [VERIFIED: :289-314]; `waitForSessionDescriptor()` polls `.loopnote/sessions/` for exactly one descriptor [VERIFIED: :333-348]; the descriptor yields `port` and `agentToken`; and the browser token is extracted from the loopback URL hash with `new URL(urlLine).hash.slice('#token='.length)` [VERIFIED: :1529]. The spec already proves Playwright's `request` fixture can call an agent route with that token and `host`/`origin` headers [VERIFIED: :1519-1527]. So the e2e shape is: spawn conversation CLI → `page.goto(urlLine)` → add a comment in the UI → `request.post('/api/agent/reply', { headers: { authorization: 'Bearer ' + descriptor.agentToken } })` → assert the reply appears in the DOM within 5 s. That last step depends on Phase 28 plan 01–03 having landed; sequence it accordingly, and keep it to **one** spec — the stub harness is where behaviour coverage belongs.

**Why not test-only injection:** a dev-only mutation endpoint would be new production surface guarded by a flag, would not exercise the Phase 28 author-assignment path (`replyAuthor` is fixed by the route, Phase 26 D-05), and would weaken the very security boundary Phase 27's e2e asserts.

### Known flake patterns (`.planning/STATE.md` Deferred Items)

| Pattern | Source | Mitigation for Phase 29 |
|---|---|---|
| `tests/e2e/responsive-session.spec.ts:773` and `tests/integration/anchored-workspace.spec.ts:1039` are nondeterministic and gate every push | STATE.md:311 | Do not add assertions to those two files; put new integration coverage in a new spec file. A failure there on a Phase 29 commit is more likely pre-existing than caused — rerun before investigating. |
| `tests/e2e/agent-ready-export.spec.ts:1157` fails only as the last test of the custody-gated file (stderr-read-vs-exit flush race) | STATE.md:312 | When adding a real-CLI e2e, **await the subprocess exit separately from reading its stdout** (this is also `28-CONTEXT.md` Pitfall 18). Never infer process state from log content alone. |
| `tests/unit/token-contract.test.ts` exceeds the 10 s `testTimeout` under default file parallelism | STATE.md:317 | Always run the suite gate as `npx vitest run --no-file-parallelism`. |
| `rendered-markdown-security.spec.ts` / `anchored-review.spec.ts` share a hypothesised `pack-runtime.mjs` lock-contention flake (never reproduced in 40 attempts) | STATE.md:318 | Extending `rendered-markdown-security.spec.ts` for THREAD-13 is fine; just don't run two packed-runtime specs concurrently (the config is already `workers: 1`). |

Two further sources of nondeterminism this phase introduces itself: **(a)** a 2 s interval plus a 5 s relative-time ticker — tests must drive time explicitly (fixture-controlled timestamps, `expect.poll`), never `waitForTimeout`; and **(b)** relative-time strings in assertions — assert on `<time datetime>` or the `title`, not on "4 min ago".

## Security Domain

`security_enforcement: true`, `security_asvs_level: 1` [VERIFIED: .planning/config.json].

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | no (unchanged) | Browser bearer token minted by the CLI; this phase adds no credential and must not surface one. |
| V3 Session Management | no (unchanged) | Token-in-fragment, stripped via `history.replaceState` [VERIFIED: src/web/api/client.ts:120-127]; untouched. |
| V4 Access Control | **yes** | The liveness route must be reachable with the **browser** token and rejected for the agent token (Phase 28 owns the server half); the browser must never read, log or render the agent token. The new `conversation` session field exposes a boolean only — never the session id, port, or agent token. |
| V5 Input Validation | **yes** | Every new response parses through a Zod schema before use (`SessionResponseSchema`, the Phase 28 liveness schema). `safeParse` + a silent tick drop on failure, never an unvalidated read. |
| V6 Cryptography | no | `crypto.randomUUID()` for `replyId` is an identifier, not a secret. |
| V7 Error Handling / Logging | **yes** | A failed poll is silent (D-07, UI-SPEC § Polling & Merge) — do not `console.error` a token-bearing URL; the integration harness asserts an empty console. |
| V14 Configuration | **yes** | Production CSP unchanged; no inline style/script may be emitted into message bodies (THREAD-13). |

### Known Threat Patterns for this stack

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Stored XSS through an agent-authored reply body | Tampering / Elevation | `renderMarkdownPreview()` only — `html: false`, scheme-restricted `validateLink`, image rule rejecting non-`http(s)` (Pattern 6). An **agent-authored** body is the highest-trust-risk string this app has ever rendered: it is written by a separate process, not by the person at the keyboard. |
| Link-based exfiltration / tabnabbing from a reply | Information disclosure | Already enforced: `target="_blank" rel="noopener noreferrer"` on every link [VERIFIED: src/web/model/markdown-preview.ts] |
| Remote-image beacon in a reply body | Information disclosure | Already enforced: remote images render as inert text, never an `<img>` request |
| Agent token leaking into the browser | Information disclosure | The browser never requests any `/api/agent/*` route; Phase 27's e2e already asserts the agent token is absent from browser-visible output |
| Reply flooding (500-cap) | Denial of service | Server-enforced cap (Phase 26 D-03, `replyLimitExceeded` [VERIFIED: src/contracts/api.ts:197]); the UI renders the cap notice instead of a composer |
| Poll amplification against the local server | Denial of service | Visibility gate + single interval + revision short-circuit (Pattern 4); no retry storm on failure (a failed tick is silent and waits for the next tick) |

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Wheel events over the new `.thread-messages` scroller will reach the Monaco editor and scroll the diff, because the thread card is an overlay widget inside the editor's overflow guard | Pitfall 4 | Low — if it does not reproduce, the mitigation is simply not applied; if it does and is not checked, D-04's contained-growth contract is broken in practice |
| A2 | Phase 28's liveness response field names are not yet fixed and Phase 29 must bind to its exported schema | Gap 2 | Medium — binding to guessed names fails at `safeParse`, silently degrading the liveness item to "unavailable" |
| A3 | Lexicographic string comparison of `createdAt` is a valid ordering for `hasNewReply` | Pattern 11 | Low — true for RFC-3339 UTC `Z` strings, which is what `z.string().datetime()` accepts by default; a non-`Z` offset would break it |
| A4 | Adding `403` to the mutation client's allowed statuses affects no other mutation type | Gap 3 | Low — the only 403 send site in `routes.ts` is the `addReply` gate at `:469`, but a future route could change that |
| A5 | `IntersectionObserver` is acceptable in the supported browser target | Don't Hand-Roll | Low — Playwright runs chromium only and the app is launched into the developer's default modern browser |
| A6 | The per-tick cost of `GET /api/draft` (O(comments) blob reads) is acceptable at 2 s for realistic session sizes | Pitfall 2 | Medium — unmeasured; if a large review proves it painful, the fix is a server-side read cache, which is out of this phase's boundary and would need its own decision |
| A7 | The `conversation` session field is Phase 29's to add (no other in-flight phase claims it) | Gap 1 | Low — verified against Phase 27 summaries and all four Phase 28 plans, but Phase 28 is still executing and could add it; the planner should re-check before writing the task |

## Open Questions (RESOLVED)

All four questions were settled during planning (2026-12-03); each resolution names the plan mechanism that carries it.

1. **Does Phase 28 intend to add the browser-visible conversation flag after all?**
   - What we know: none of `28-01..04-PLAN.md` touches `/api/session` or `SessionResponseSchema`; `28-04` adds only the liveness route, explicitly absent for non-conversation sessions.
   - What's unclear: whether the Phase 28 executor will add it opportunistically while threading the capability.
   - Recommendation: the planner should make the Phase 29 task *idempotent in intent* — "ensure `/api/session` exposes `conversation: { enabled: true }` for conversation-capable sessions, mirroring `support`" — and have the executor check before writing. If Main can confirm with the Phase 28 owner, better still.
   - **RESOLVED → 29-01 Task 1.** Phase 29 adds the capability itself: an optional `conversation` member mirroring the shipped support capability, omitted for non-conversation sessions so their payload stays byte-identical. The task carries a `<precondition>` that all four Phase 28 plans have landed, and its `read_first` instructs reading `api.ts` as it stands rather than against any quoted shape, so an opportunistic Phase 28 addition is detected rather than duplicated.

2. **Exact liveness field names and the in-flight-wait representation.**
   - What we know: optional last-checked time, in-flight count, per-thread `{commentId, received, awaitingAnswer}`-shaped array; no cursor, no token.
   - What's unclear: identifiers, and whether "a wait is in flight" is `inFlight > 0` or a separate boolean.
   - Recommendation: import Phase 28's schema and derive the UI state in one adapter function; sequence the liveness task after `28-04` lands.
   - **RESOLVED → 29-05 Task 1.** The liveness consumer carries a `<precondition>` that 28-04 has landed, binds its payload type to Phase 28's exported schema (never to retyped field names), and confines every field read to one adapter function, so a rename is a one-line change. An acceptance gate asserts the type comes from the shipped contract.

3. **Is the 2 s draft poll acceptable on a large review?**
   - What we know: each tick costs O(comments) anchor verifications with a blob read each, uncached.
   - What's unclear: the real cost at, say, 100 comments.
   - Recommendation: measure once during execution with the largest available fixture; if it is a problem, record it as a deferred server-side caching item rather than widening Phase 29's boundary or slowing the poll below the THREAD-12 budget.
   - **RESOLVED → 29-01 Task 1 (route) + 29-03 Task 2 (poll).** The cost is removed rather than measured and accepted: 29-01 adds a conversation-gated, browser-token revision probe that reads the stored draft and returns its revision without building a draft view, and 29-03's tick calls the probe first, reading the full draft only when the revision differs. Two gates can fail: an api test asserting the probe performs zero object reads while a draft read on the same fixture does not, and an integration case asserting zero draft requests across at least three unchanged-revision ticks. Assumption A6 is therefore no longer load-bearing — an idle session pays one cheap read per tick regardless of comment count.

4. **Does the inline card's 320px scroller behave inside an overlay widget?**
   - Recommendation: make this the first assertion in the first UI task (A1), before any styling work depends on it.
   - **RESOLVED → 29-02 Task 2.** The overlay-widget wheel behaviour (A1) is converted into an assertion: the task applies wheel isolation on the scroller and the integration spec asserts that scrolling the message list does not scroll the diff behind it, before any styling depends on the outcome.

## Sources

### Primary (HIGH confidence) — repository files read this session

- `src/contracts/api.ts` — session union (398-463), draft view (88-121), mutation request/result/failure (32-206), agent session (525-531)
- `src/contracts/draft.ts` — reply/comment schemas and id/body rules (10-200)
- `src/contracts/request.ts` — stdin `conversation` opt-in (69, 84, 117, 137)
- `src/server/routes.ts` — session routes (136-180), draft view (94-104), `/api/draft` (396-409), addReply gate (468-473)
- `src/server/capabilities.ts` — registry options/registry (175-231), four session parses (417, 760, 1027, 1386), `verifyAnchor` (462-485), `readSide` (340-358)
- `src/web/App.vue` — announce/live region (125-126, 523-526, 1926), counts (322-331), threads/delete/undo (340-471), accept/initialize (648-698), mutation outcomes (819-870), reload (947-984), visibility-gated intervals (1290-1440), session fetch (1479, 1558)
- `src/web/api/client.ts` — token handling (120-127), failure mapping (152-183), `mutate`/`getDraft` (222-275)
- `src/web/model/` — `review-draft-state.ts`, `comment-groups.ts`, `draft-reconciliation.ts`, `workspace-state.ts`, `thread-zone-diff.ts`, `markdown-preview.ts`
- `src/web/components/` — `CommentThread.vue`, `CommentComposer.vue`, `DiffWorkspace.vue` (168-300, 399-443, 479-483), `FileRow.vue` (59-123), `FileTree.vue` (badge forwarding), `ui/ReviewStateBadge.vue`, `ui/UiIcon.vue`, `workbench/CommentsTab.vue`, `workbench/StatusBar.vue`
- `src/web/monaco/diff-adapter.ts` — zone/widget API (45-75), paired composer zones (698-767), thread zones (769-874), single-pane twin (1296-1360)
- `src/web/styles.css` — `--border-gap:28`, `--interactive-accent:30`, `--status-information-foreground:58`, `--font-size-metadata:100`, `--line-height-metadata:101`, `--selected-rail-width:127`, `--font-size-chrome:147`, `.cbadge:1158`, `.conversation-card:1790-1800`, `.comment-thread:2004-2010`
- `tests/integration/anchored-workspace.spec.ts` (1-70, 170-333) — the stub-server harness
- `tests/e2e/pinned-session.spec.ts` (87-122, 285-355, 1493-1540) — the real-CLI conversation harness
- `tests/unit/comment-thread.test.ts`, `tests/unit/status-bar.test.ts` — the SFC-script-export unit idiom
- `playwright.config.ts`, `vitest.config.ts`, `package.json` scripts, `.planning/config.json`

### Secondary (MEDIUM confidence) — planning artifacts, contracts not yet code

- `.planning/phases/29-conversation-ui/29-UI-SPEC.md` (approved) — authoritative for copy/tokens/geometry/states
- `.planning/phases/28-wait-reply-protocol-delivery-queue/28-CONTEXT.md` D-09, D-10, D-16; `28-04-PLAN.md` Task 1 (85-132, 251-265); `28-PATTERNS.md` (160-180)
- `.planning/phases/26-reply-data-model-draft-mutation/26-CONTEXT.md` D-01..D-16; `26-01-SUMMARY.md`
- `.planning/phases/27-agent-capability-session-discovery/27-01..04-SUMMARY.md`
- `.planning/REQUIREMENTS.md` (13-23, 75-90); `.planning/STATE.md` Deferred Items (308-321); `.claude/CLAUDE.md`

### Tertiary (LOW confidence)

- None. No web search was performed: this phase adds no dependency and every question was answerable from the repository and the approved specs. Browser-API behaviour claims (overlay-widget wheel propagation, `IntersectionObserver` availability) are recorded as assumptions A1/A5 rather than presented as verified facts.

## Metadata

**Confidence breakdown:**
- Standard stack: **HIGH** — nothing is installed; every reused module was opened and quoted.
- Architecture / integration points: **HIGH** — every file, line range and quoted value was read this session.
- Phase 28 contract consumption: **MEDIUM** — a planned contract; field names explicitly unresolved (Gap 2 / A2).
- Pitfalls: **HIGH** for the nine derived from read code; **MEDIUM** for Pitfall 4 (overlay-widget wheel, A1) and Pitfall 2's cost magnitude (A6).

**Research date:** 2026-12-02
**Valid until:** 2026-12-16 — or immediately on Phase 28 plan 04 landing, whichever is first (the liveness schema becomes verifiable at that moment, and Gap 1 must be re-checked against the landed Phase 28 code).
