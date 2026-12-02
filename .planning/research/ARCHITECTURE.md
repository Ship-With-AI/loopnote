# Architecture Research

**Domain:** Local-first code-review tool integrating a synchronous agent-reply loop
**Researched:** 2026-12-02
**Confidence:** HIGH (code-grounded; CLI subcommand plumbing and agent runtime background-process behavior are MEDIUM/LOW — marked inline)

## Summary

v2.3 adds exactly one new capability: in an **agent-launched** session, the developer and the
launching coding agent can exchange messages inside a comment thread while the review stays open.
Every other v2.x authority is reused unchanged: Fastify owns the draft, the draft store's
compare-and-swap (CAS) revision model is the only path to a persisted mutation, the attached
process still owns stdout for exactly one canonical export, and the browser still talks to the
session over one bearer-token-authenticated loopback origin. The only genuinely new architectural
element is **a second, narrower way to reach that same authority**: short-lived CLI subcommands
(`loopnote wait`, `loopnote reply <thread>`) that are separate OS processes from the long-running
attached session, calling two new HTTP routes on the same already-listening server.

## Standard Architecture

### System overview

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Coding agent process (Claude Code / Codex / OMP)                          │
│                                                                            │
│  spawn ──▶ `loopnote < request.json > result.json`  (long-running,        │
│            stdin opt-in `conversation:true`, owns stdout for the export)  │
│      │                                                                    │
│      │ stderr: loopback URL (unchanged)                                  │
│      ▼                                                                    │
│  short-lived subcommands, same cwd, same repo:                           │
│   `loopnote wait`        `loopnote reply <threadId> "<body>"`             │
└──────┬─────────────────────────────────┬──────────────────────────────────┘
       │ HTTP, loopback, bearer token      │ HTTP, loopback, bearer token
       ▼                                   ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ ONE Fastify process per attached session (src/server/app.ts)             │
│  security.ts: onRequest token/host/origin gate (unchanged)               │
│  routes.ts: existing /api/draft, /api/export, /api/review-completion/*   │
│             + NEW /api/agent/wait, /api/agent/reply                      │
│  capabilities.ts: CapabilityRegistry (+ new `conversation` capability)   │
│  draft-store.ts: createDraftStore().mutate() — single CAS authority,     │
│             serialized per storageScope queue key (unchanged)            │
│  attached-completion.ts: AttachedCompletionCoordinator (unchanged;       │
│             still the only path to exactly-once stdout delivery)         │
└──────┬─────────────────────────────────┬──────────────────────────────────┘
       │ same bearer token, browser fetch │
       ▼                                   
┌──────────────────────────────────────────────────────────────────────────┐
│ Browser (Vue 3 SPA, src/web/)                                            │
│  App.vue / DiffWorkspace.vue: Monaco inline threads (CommentThread.vue)  │
│  workbench/CommentsTab.vue: flat thread list in bottom panel             │
│  developer reply posts through existing /api/draft/mutations            │
└────────────────────────────────────────────────────────────────────────┘
```

### Component responsibilities

| Component | Responsibility | Communicates with |
|---|---|---|
| `src/contracts/request.ts` (new `conversation` field) | Opt-in flag on the stdin request | `cli/request.ts` parser, `cli/run.ts` launch wiring |
| `src/contracts/draft.ts` (`replies[]` on `DraftCommentSchema`, `DraftMutationSchema` `addReply`) | Canonical shape of a reply; validation | `draft/mutate-draft.ts`, `server/draft-store.ts`, UI model |
| `src/draft/mutate-draft.ts` (`addReply` case) | Pure reducer: apply one reply to one comment | `draft-store.ts` only |
| `server/draft-store.ts` (unchanged CAS) | Serialized, revision-gated persistence; single source of truth | `routes.ts`, new agent routes, `capabilities.ts` |
| **NEW** `server/conversation.ts` (or similar) | Derives the "next developer event after revision N" feed from the draft; exposes `wait`/`reply` as capability methods | `draft-store.ts` (reads/writes), `routes.ts` |
| `server/attached-completion.ts` (unchanged) | One-shot Finish → stdout delivery; still ends the session | `cli/run.ts`, `routes.ts` |
| `server/capabilities.ts` (+ `conversation?` field on `CapabilityRegistry`) | Wires the new capability only for attached + opted-in sessions | `app.ts`, `routes.ts` |
| `server/routes.ts` (+ `/api/agent/wait`, `/api/agent/reply`) | HTTP surface for the two new subcommands | `conversation` capability |
| `cli/run.ts` (`launchAttachedSession`, new `wait`/`reply` Commander subcommands) | Keeps the one long-running process; adds two new short-lived entry points | `server/app.ts` (HTTP client), stdout/stderr |
| `export/review-export.ts` (new `ReviewExportV7Schema`) | Canonical conversation-carrying export shape | `export-store.ts`, `render-review-markdown.ts` |
| `web/components/CommentThread.vue` (+ reply list, reply composer) | Renders developer+agent messages inside the existing Monaco view-zone card | `DiffWorkspace.vue`'s `adapter.growThread` |
| `web/components/workbench/CommentsTab.vue` | Reply count / latest-reply affordance in the flat list | same draft model |

## Data model: where replies live

**Decision: extend the existing comment record with `replies: ReplyV1[]`, not a separate
thread/message entity.**

Today a comment *is* the thread (`src/contracts/draft.ts:132-155`, `DraftCommentSchema`
discriminated on `state: 'open' | 'resolved'`). There is no separate `Thread` wrapper — the UI
(`CommentThread.vue`) already treats one `comment` object as the unit of a thread, and every
export, anchor, and mutation keys off `comment.id` (`CommentIdSchema`,
`src/contracts/draft.ts:14`). Introducing a parallel `Thread`/`Message` entity would require a
second identity space, a second anchor-to-entity join, and a second place for the uniqueness
invariants `ReviewDraftV1Schema` already enforces per comment
(`src/contracts/draft.ts:166-184`, unique `id` and unique `anchor.uniqueKey`). None of that is
needed: a reply has no anchor of its own (decision: agents answer only, no new anchors), no
separate state machine (only the developer resolves — decision 6), and no export grouping of its
own (it lives inside its parent comment's file group). Extending the record is strictly additive.

Recommended schema addition (`src/contracts/draft.ts`, next to `DraftCommentSchema` at line 132):

```ts
export const ReplyAuthorSchema = z.enum(['developer', 'agent']);
export const ReplyIdSchema = z.string().regex(/^reply_[0-9a-f-]{36}$/u);
const DraftReplySchema = z.strictObject({
  id: ReplyIdSchema,
  author: ReplyAuthorSchema,
  body: CommentBodySchema,
  createdAt: z.string().datetime(),
}).readonly();
```

Add `replies: z.array(DraftReplySchema).max(1_000).default([]).readonly()` to **both** arms of
`DraftCommentSchema`'s discriminated union (open and resolved). Using `.default([])` rather than
`.optional()` means every comment, old or new, normalizes to an explicit `replies: []` the moment
it round-trips through the schema — simpler downstream code, no `undefined` branches in the UI or
export builder.

**Author field:** a `author: 'developer' | 'agent'` enum on the reply, not a richer identity
(no agent name/model, no developer user id) — Loopnote has no concept of multiple users or
multiple agents in one session (constraint: single-developer local tool), and decision 1 fixes
"the agent" to exactly the one process that launched the session. Authorship is set **by the
route that accepted the mutation**, never trusted from the request body (see "Request protocol"
and the two-route design below) — this is the actual integrity boundary, not the schema.

**Draft schema version: do NOT bump `CURRENT_DRAFT_SCHEMA_VERSION` (currently `1`,
`src/contracts/draft.ts:159`).** The addition is optional-with-default at the comment level, so
`ReviewDraftV1Schema.safeParse` continues to accept every existing on-disk draft unchanged — a v1
draft missing `replies` parses to `replies: []`. This matters because `draft-loader.ts:147-154`
only has two outcomes for a version mismatch: equal-or-older than `CURRENT_DRAFT_SCHEMA_VERSION`
goes through the strict `ReviewDraftV1Schema` parse, and anything *newer* is flatly rejected as
`newerUnsupported` (read-only, no migration path exists or is attempted anywhere in this
codebase). Bumping the literal would not, by itself, break anything **for attached sessions**
specifically, because every attached draft lives under a fresh `storageScope =
agent-${randomBytes(16)}` (`cli/run.ts:1014`) — a brand-new file every launch, never an
upgrade-in-place of an old draft. But interactive (non-agent) sessions *do* persist drafts across
relaunches keyed by `comparisonKey` (`draft-loader.ts:115-119`), and those drafts share the exact
same `ReviewDraftV1Schema`. A real version bump with no migration code would turn every
in-progress interactive draft "schemaInvalid" on first relaunch after upgrading. Keeping the
addition optional-with-default sidesteps writing a migration at all. If a future phase needs a
genuinely breaking draft change, the precedent to follow is the export versioning scheme below,
not a silent literal bump.

**CAS revision model and agent writes sharing authority with browser mutations
(`server/draft-store.ts:95-280`):** `DraftStore.mutate({ expectedRevision, mutation })` is the
only persistence path today, and it is already safe for two independent writers (browser and
agent) because it is revision-gated and serialized per `queueKey` (`draft-store.ts:155`,
`runSerialized`): a second concurrent writer with a stale `expectedRevision` gets
`revisionConflict` with the `latest` draft attached (`draft-store.ts:243-246` /
`DraftMutationResult.revisionConflict`), never a silent overwrite. The new `addReply` mutation
needs **no new concurrency primitive** — it is just one more case in
`DraftMutationSchema`/`applyDraftMutation` (`src/draft/mutate-draft.ts:14-110`), going through
the exact same `mutate()` call. The only new behavior needed is that the **agent's** reply route
must retry-on-conflict itself (read current `revision`, submit, on `revisionConflict` re-read and
retry with the new `expectedRevision`) since the agent process is not a human watching a UI that
can show "someone else changed this" — unlike the browser, which already surfaces
`revisionConflict` to the user via existing UI states. A bounded retry (e.g. 3 attempts) inside
the new `server/conversation.ts` capability, not in the CLI subcommand, keeps this logic
server-side and Fastify-transaction-scoped like everything else.

## Delivery queue: how the agent learns about new developer activity

**Decision: no separate event log — derive the feed from the draft's own CAS `revision` number.**

Every accepted mutation already increments `revision` by exactly one, atomically, as part of the
same commit that persists the mutation (`draft-store.ts:267-277`: `next = { ...applied.draft,
revision: current.revision + 1 }` then `commit(next)`). That revision number is already the
durable, monotonic, gap-free sequence the delivery queue needs — introducing a second counter or
an append-only event file would duplicate information that is already crash-safe (atomic
temp-file-then-rename, `draft-store.ts:160-183`) and already serialized per session
(`runSerialized`, one queue per `queueKey`).

**Protocol:** `loopnote wait` calls (new) `GET /api/agent/wait?afterRevision=N` (or POST with a
body — GET with a numeric querystring param is consistent with existing read routes like
`/api/patch-status`). The handler:

1. Loads the current draft. If `draft.revision > afterRevision`, diff the comments between the
   two known states to find comments/replies whose `author` (top-level comment has no author
   field today — treat every pre-v2.3 comment as developer-authored, since only the developer's
   browser writes `addComment`) is `developer` and whose containing mutation happened in
   `(afterRevision, draft.revision]`. Return the new comment(s)/reply(ies) plus the new
   `revision` immediately.
2. If `draft.revision === afterRevision` (nothing new yet), **hold the HTTP response open** (a
   long-poll, not a second WebSocket/SSE channel — Fastify can hold a reply indefinitely) and
   resolve it from the *same* in-memory notification point the browser's mutation route already
   reaches after every successful `draftStore.mutate()` call. This needs one new piece of
   runtime state per attached session: a `Promise.withResolvers<void>()` that `routes.ts`'s
   `/api/draft/mutations` handler resolves (and immediately replaces with a fresh one) every time
   `mutate()` returns `{ kind: 'accepted' }` — the same pattern `attached-completion.ts` already
   uses for its `delivery`/`responseSettled` promises (`attached-completion.ts:17-26`). This is
   the only new concurrency primitive this milestone needs; everything else reuses
   `draft-store.ts`.
3. A client disconnect (agent process killed, `loopnote wait` timed out) must not wedge the
   server: register an `onClose`/abort listener on the Fastify request to detach from the
   notification promise without rejecting it for other waiters (in practice there is only ever
   one agent waiter per session, but future-proof the same way as `AttachedCompletionCoordinator`
   does — never resolve/reject a shared promise with a per-request error).

**Why diff "after revision N" instead of a fixed-size ring buffer of recent events:** the draft
already holds the full history of every comment and reply (nothing is ever pruned from
`comments[]`/`replies[]` until Finish), so recomputing "what's new since N" from current state is
always possible and never loses an event to a buffer overrun — this is effectively an
**at-least-once** delivery model: if `loopnote wait` dies after receiving revision 5 but before
the agent records that it processed it, the next `loopnote wait --after-revision 4` (the agent's
own last-confirmed cursor, which it should persist *itself* — e.g. the skill tracks "last replied
revision" the same way it already tracks the request/result file paths) will return the same
event again. The handler and the eventual CLI/skill contract should document replies as
idempotent on `commentId`+`reply.id` so a redelivered event is a safe no-op for an agent that
already answered it. **Exactly-once is explicitly not attempted** — it would require the server to
track per-agent-consumer acknowledgement state, which only matters if more than one consumer ever
calls `wait` concurrently, which the single-agent-per-session design rules out.

**Persistence across `wait` restarts:** since the cursor is just "the last revision number the
agent's own skill/runtime remembers," and the draft itself is the durable store, `wait` is
stateless on the server beyond the one pending-notification promise described above — restarting
the `loopnote wait` CLI process (new OS process each call, by design — see Session lifecycle) is
always safe: it supplies its own `afterRevision` and gets a correct answer whether that number is
"caught up," "behind," or (if somehow ahead, which should not happen since revisions only come
from this one draft) rejected as invalid.

**On Finish or cancel:** no explicit queue teardown is needed. `attachedCompletion.finish()`
already transitions the coordinator to `completed` and the process calls `shutdown.shutdown()`
once `coordinator.responseSettled` resolves (`cli/run.ts:1044-1051`), which closes the Fastify
`app` (`cli/run.ts:276-279`, `closeListener`). Once the process exits, any outstanding or future
`loopnote wait`/`loopnote reply` call simply gets connection-refused — that *is* the "no more
conversation" signal, and the skill's wait-loop must treat a connection failure as "session ended,
stop," not as an error to retry. The same is true on cancel (SIGINT/SIGTERM →
`coordinator.cancel()` → `deliveryFailed` → `shutdown.shutdown(1)`, `cli/run.ts:999-1002`). No new
explicit-cancel endpoint is needed for the conversation feature.

## Session lifecycle: one long-running process, two kinds of short-lived callers

`launchAttachedSession` (`cli/run.ts:977-1056`) already does exactly what decision 3 needs
architecturally: it is the one process that (a) owns stdout for the final export, (b) blocks on
`waitForAttachedOutcome` until Finish or a signal, and (c) keeps a single Fastify instance alive
with its own isolated `storageScope` for the whole session's lifetime. **Nothing about that
process's shape needs to change.** What changes is that, while it blocks, *other, short-lived*
`loopnote wait` / `loopnote reply <thread>` invocations — separate OS processes, each parsing CLI
args, making one HTTP call, and exiting — talk to the same already-bound `127.0.0.1:<port>`
address over the same bearer-token model `security.ts` already enforces
(`security.ts:104-150`, one `timingSafeEqual` bearer check, loopback-only origin/host binding).

**Session isolation** is already correct for this: each attached launch gets its own random
`storageScope` (`cli/run.ts:1014`) and its own random `token` (`cli/run.ts:1013`), so two
concurrent attached sessions (two different repos, or two reviews in sequence) never share a
draft file or a bearer token — `assertAttachedStorageScope` even regex-validates the scope shape
(`draft-loader.ts:19`) before it is ever used as a path segment, closing off path-injection.

**How do `wait`/`reply` find the running session?** The attached process already prints
`http://127.0.0.1:<port>/#token=<token>` to its output stream (`cli/run.ts:1039-1040`) — on
`stderr` by default for attached sessions (`output = dependencies.output ?? console.error`,
`cli/run.ts:987`) — and the existing marketplace skill already greps stderr for exactly this URL
pattern to show the human the review link (`SKILL.md` step 5: "observe stderr for
`http://127\.0\.0\.1:[0-9]+`" — this is the skill-layer precedent, not Loopnote source). The
fragment already contains the full capability (host, port, token) the browser uses. Two
options, in order of recommendation:

1. **Reuse the URL directly** as the subcommands' capability argument (e.g. `loopnote wait --url
   "http://127.0.0.1:PORT/#token=TOKEN"`). Zero new persistence, zero new attack surface — the
   skill already has this string in hand from parsing stderr, and the CLI only ever uses the
   fragment client-side (fragments are never sent over the wire, so parsing it locally and
   composing the existing `Authorization: Bearer <token>` header is exactly what the browser's own
   SPA already does on load).
2. **Also persist a capability descriptor** at `.loopnote/sessions/<storageScope>.json`
   (repository-local, gitignored like drafts already are — `RENAME_MAP.repoStateDir`,
   `src/domain/product-identity.ts:86`; mode `0600` like `draft-store.ts`'s own files) containing
   `{ host, port, token }`, written at the same moment the URL is printed. This is **not required**
   for the URL-reuse path to work, but is worth adding as a resilience fallback: a coding agent's
   own process can restart mid-review (context compaction, crash recovery) and lose the stderr
   line it never persisted itself. A file under `.loopnote/` the agent can re-read by `cwd` alone
   (no need to recall the URL) is cheap and matches the existing repo-local persistence
   convention. If more than one attached session can be active in the same repo at once (not
   currently prevented), `wait`/`reply` need either an explicit `--session <scope>` argument or a
   documented "exactly one active session" assumption with a clear error when more than one
   descriptor file exists — recommend the latter for v2.3 (matches decision 5's narrow scope) and
   defer multi-session disambiguation.

Either way, **the stdin-owning process itself never needs to accept input again** — `wait`/`reply`
never touch its stdin/stdout; they are plain HTTP clients hitting the server it already started.
This is the key reason no process-supervision change is needed in any agent runtime: Claude Code's
background Bash task, Codex's PTY session, and OMP's `hub`-managed named process
(`SKILL.md` "Agent-specific lifecycle") all already keep the *launch* process alive and
separately issue *new, ordinary foreground* tool calls for `wait`/`reply` — no runtime needs to
learn a new "attach to a backgrounded process's stdin" primitive, which several agent sandboxes
either don't support or make expensive **[UNVERIFIED — general claim about agent runtimes'
background-process models; not confirmed against Claude Code/Codex/OMP internals beyond what
`SKILL.md` already documents as today's supervision pattern]**. Treating `wait`/`reply` as
ordinary short commands sidesteps that entirely.

## Request protocol: opt-in, backward compatible

Add one optional field to the stdin request, not a new `schemaVersion`:

```ts
// src/contracts/request.ts — add to RevisionRequestSchema, ExactPatchRequestSchema,
// UncommittedRequestSchema, FilesRequestSchema (all four `mode` variants, all still
// schemaVersion literal 1):
conversation: z.boolean().optional().default(false),
```

This is simpler than forking a `schemaVersion: 2` variant of all four request shapes
(`src/contracts/request.ts:60-147`) because the field is orthogonal to `mode` — every mode can opt
in identically — and because `cli/request.ts`'s existing version-mismatch diagnostics
(`isUnsupportedVersion`, `cli/request.ts:58-67`) stay correct unchanged: a request that omits
`conversation` is byte-for-byte what today's schemaVersion-1 consumers already send, so **every
existing agent integration keeps the one-shot Finish flow with zero code changes** (decision 5).
Only `launchAttachedSession`'s call site needs to branch: when `request.conversation === true`,
wire the new `conversation` capability into `createCapabilityRegistry`/the four
`create*CapabilityRegistry` functions (`capabilities.ts:378,745,995,1353`) alongside the existing
`attachedCompletion` option; when `false` (or on any request that predates this field), wire
nothing new and the session behaves exactly as v2.2 does today. The marketplace skill
(`SKILL.md`) sets `conversation: true` only when it has also committed to running the wait → reply
loop; interactive TTY launches never go through `readAgentReviewRequest` at all
(`cli/run.ts`'s TTY branch skips `cli/request.ts` entirely) so they are structurally unaffected.

## Browser: live reply delivery and thread rendering

**Agent replies reaching the open UI live:** the browser does not currently poll or subscribe to
anything — it mutates optimistically against the CAS endpoint and reconciles. For v2.3 the
simplest change that fits this model: have the browser's existing draft-refresh path (wherever it
already re-fetches `/api/draft` after an `accepted` mutation — the composer/thread components emit
`resolveComment`/`addComment`/etc. and the parent already re-renders from the new draft, per
`DiffWorkspace.vue:235-246`'s `emit(...)` calls) **also short-poll `/api/draft` on an interval
while any thread is open**, purely to notice agent-authored replies that didn't originate from
this browser tab's own mutation. A short interval (e.g. 2–4s) is simplest and consistent with
Loopnote's "no database, no push infra" posture; a dedicated SSE/WebSocket channel is unjustified
complexity for a single local developer waiting on a single local agent process — if the founder
wants true push latency later, the same long-poll primitive built for `/api/agent/wait` could be
reused by the browser too, but that is not required to satisfy decision 2 ("immediate... no send
step" refers to the *agent* side having no explicit send step beyond `loopnote reply`, not to
sub-second browser push).

**Thread rendering of multi-message conversations (`CommentThread.vue`):** the component already
separates its header (chip/snippet/actions, lines 61-105) from its body (lines 107-153) and is
rendered through `render(h(CommentThread, {...}), node)` into a Monaco view-zone DOM node
(`DiffWorkspace.vue:227-247`), with height recomputed from `node.firstElementChild.scrollHeight`
right after render (`resizeThreadZoneToContent`, `DiffWorkspace.vue:195-198`, called via
`nextTick` at line 244-246). Adding a reply list is therefore a **pure template addition inside
the existing `<template v-if="!collapsed">` block** (`CommentThread.vue:107`): render
`comment.replies` as a list of `{author, body, createdAt}` rows below the original comment body,
with an always-present reply composer (textarea + send) at the bottom when the thread is `open`
(mirroring the existing inline-edit composer pattern at lines 117-135). No new Monaco or
view-zone plumbing is needed — the existing `resizeThreadZoneToContent` call already re-measures
whatever the component renders, so a growing reply list grows the zone automatically. The
**paired-zone resizing** referred to in the assignment is `adapter.growThread(commentId, height)`
(`DiffWorkspace.vue:197`, defined in `src/web/monaco/diff-adapter.ts` — not read in full for this
pass, but its contract is exactly "grow both Base and Head Monaco view zones for this thread id to
this height," which is comparison-side-agnostic and needs no change for replies).

**Comments tab (`workbench/CommentsTab.vue`):** currently renders one row per comment with a
side/line label (line 56-58) and no body preview beyond what `projectCommentsTabFileGroups`
already computes. Add a reply-count badge (e.g. "3 replies") or last-reply-author indicator to
each row's existing `CommentsTabRow` projection (`src/web/model/comments-tab-groups.ts`, not
modified in this research pass) — this is additive to that projection function's output shape,
not a new component.

**Author distinction in the UI:** render agent replies with a distinct label/style from developer
replies (plain `author === 'agent' ? 'Agent' : 'You'` text badge is sufficient — no avatars/names,
consistent with Loopnote's single-developer, single-agent model).

## Export V7 and anchor/drift semantics

**Shape:** V7 cannot reuse the existing "superset must satisfy `ReviewExportV1Schema`" validation
pattern every prior version uses (`contracts/draft.ts`'s `ReviewExportV2Schema` through
`ReviewExportV6Schema`, each calling `ReviewExportV1Schema.safeParse({...rest, schemaVersion: 1})`
to prove backward structural compatibility) **because that pattern re-validates the exact same
`files[].comments[]` shape**, and V7's comments carry a new `replies` array that `ExportCommentSchema`
(`contracts/draft.ts:231-249`, `strictObject`) would reject as an unrecognized key. The correct
fix is to define `ExportCommentWithRepliesSchema` (comment schema + `replies:
readonly ExportReplySchema[]`, `ExportReplySchema` mirroring the draft's `DraftReplySchema` plus
nothing export-specific — replies have no anchor/verification state of their own) and have V7's
internal compatibility check strip `replies` from each comment before delegating to whichever of
V1/V2/V3/V4/V5/V6 actually matches the session's underlying comparison kind (range vs patch vs
uncommitted vs standalone) — i.e. V7 is **parameterized by the same four scope shapes the other
versions already have** (`comparison`+`range`, `patch`, `uncommitted`, `standalone`+drift-flag),
not a fifth independent shape. Concretely: `ReviewExportV7Schema` should be a discriminated union
(or four sibling schemas named by scope) each adding `replies` to comments and nothing else,
exactly mirroring how `ReviewExportV2Schema` added `range` on top of V1's shape
(`contracts/draft.ts:325-355`). This keeps the "V7 strictly contains a valid prior-version export"
invariant provable the same way, just with one extra stripping step.

**Anchor/drift semantics for replies: unchanged, because replies have no anchor.** Every drift and
staleness rule in the codebase (`AnchorVerificationSchema`, `verified`/`stale`/`orphaned`,
`contracts/draft.ts:60-67`) is keyed off `comment.anchor`, which a reply does not have — a reply is
pinned to its parent `comment.id`, and the parent's own anchor verification is entirely
unaffected by how many replies exist underneath it. This is a deliberate simplicity win: v2.3
needs zero new drift logic. The one edge case to decide explicitly (and should be called out to
the founder, not silently assumed): **what happens to a thread's replies if the comment itself
transitions to `orphaned`-equivalent... but comments never literally hold an `orphaned` *state* —
only `open`/`resolved`** (`DraftCommentSchema`, line 132-155); "orphaned" is a **derived
verification outcome**, not a draft state (`AnchorVerificationSchema.reason: 'anchor-unavailable'`
combined with export-time `openNeedsAttention` counting, `contracts/draft.ts:280-284`). So a
comment whose anchor later becomes unverifiable keeps its replies intact and exported exactly as
recorded — there is no "thread disappears" failure mode to design around.

**Markdown renderer (`export/render-review-markdown.ts`):** `appendComment`
(`render-review-markdown.ts:33-39`) currently emits one `### <commentId>` heading, the anchor
block, and one fenced "Review feedback" body. Extend it to append, after the existing body, one
`**Agent:**`/`**Developer:**`-prefixed paragraph (or nested fenced block, consistent with
`appendFencedData`'s existing fencing-collision-safe helper, line 11-14) per reply in chronological
order. No change needed to `appendAnchor` (line 17-31) — replies don't touch anchor rendering at
all, confirming the "anchor semantics unchanged" conclusion above.

## New vs. modified components

| File | Change | Why |
|---|---|---|
| `src/contracts/draft.ts` | **Modify**: add `DraftReplySchema`, `ReplyAuthorSchema`, `ReplyIdSchema`; add `replies` to `DraftCommentSchema`'s two arms; add `addReply` case to `DraftMutationSchema`; add `ExportReplySchema`/`ExportCommentWithRepliesSchema`; add `ReviewExportV7Schema` (parameterized by scope) | Canonical shapes |
| `src/draft/mutate-draft.ts` | **Modify**: add `addReply` case to `applyDraftMutation`'s switch | Pure reducer parity |
| `src/contracts/api.ts` | **Modify**: add `addReply` to the mutation-request discriminated union (browser path, author implied `'developer'`); add request/result schemas for the two new agent routes (`AgentWaitRequestSchema`/`Result`, `AgentReplyRequestSchema`/`Result`) | HTTP contract |
| `src/contracts/request.ts` | **Modify**: add optional `conversation` field to all four request-mode schemas | Opt-in protocol |
| **NEW** `src/server/conversation.ts` | New capability: `wait(afterRevision)` (long-poll), `reply(expectedRevision, commentId, body)` (author hardcoded `'agent'`, bounded internal retry-on-conflict), and the per-session "new accepted mutation" notification primitive `routes.ts` resolves into | Delivery queue + agent-authored writes, isolated from draft-store internals |
| `src/server/capabilities.ts` | **Modify**: add optional `conversation` field to `CapabilityRegistry`/`CapabilityRegistryOptions`; wire it in the four `create*CapabilityRegistry` functions only when the launch opted in | Capability wiring, mirrors `attachedCompletion`'s existing optionality |
| `src/server/routes.ts` | **Modify**: register `/api/agent/wait` and `/api/agent/reply` when `capabilities.conversation !== undefined`; extend `/api/draft/mutations`' `addComment`-only special-casing to also accept `addReply` (author `'developer'`, no new special-casing needed — it already falls through to `capabilities.draftStore.mutate()` for every non-`addComment` type); resolve the new notification promise after every `accepted` mutation | HTTP surface |
| `src/server/app.ts` | **Modify**: thread the new `conversation` option through `createSessionApp`'s four sibling constructors (mirrors how `attachedCompletion`/`support` are already threaded) | Wiring only, no new concepts |
| `src/cli/run.ts` | **Modify**: parse `conversation` from the stdin request and pass it into `launchAttachedSession`'s `createApp` callers; add two new Commander subcommands (`wait`, `reply <threadId> <body>`) that are plain HTTP clients against the printed/persisted capability, entirely separate from the existing default action | CLI surface |
| **NEW** (optional, recommended) `src/server/session-capability.ts` | Writes/reads the `.loopnote/sessions/<storageScope>.json` descriptor (host, port, token) for `wait`/`reply` discovery, mirroring `draft-store.ts`'s atomic-write-then-rename and `0600` conventions | Resilience fallback to URL-reuse |
| `src/export/review-export.ts` | **Modify**: add `buildReviewExportV7` (parameterized by scope, mirrors existing `buildReviewExportV1..V6`) | Export construction |
| `src/export/render-review-markdown.ts` | **Modify**: `appendComment` renders replies after the comment body | Human-readable export |
| `src/web/components/CommentThread.vue` | **Modify**: render `comment.replies`; add reply composer (textarea + send) inside the existing open-thread body | Inline conversation UI |
| `src/web/components/workbench/CommentsTab.vue` + `src/web/model/comments-tab-groups.ts` | **Modify**: surface reply count/latest-author in the flat list projection | Bottom-panel parity |
| `src/web/App.vue` (or wherever `/api/draft` is polled/re-fetched today) | **Modify**: add a short interval re-fetch while any thread is open, to surface agent replies the browser didn't itself just write | Live delivery to the open tab |
| `skills/loopnote/SKILL.md` (external repo, out of scope for this repo's code change but part of the milestone) | **Modify**: add the wait→reply loop per agent runtime, set `conversation: true` on opt-in requests | Decision 7 |

## Build order (phase-granularity recommendation)

1. **Draft + mutation model.** `contracts/draft.ts` (`DraftReplySchema`, `addReply` mutation),
   `draft/mutate-draft.ts` (`addReply` reducer case), `contracts/api.ts` (`addReply` on the
   browser mutation union). No server wiring yet — provable in isolation with the existing
   draft-store test harness, since `mutate()` itself needs zero changes.
2. **Request opt-in + session capability plumbing.** `contracts/request.ts` (`conversation`
   field), `cli/request.ts` parsing (already generic — likely no change needed beyond the schema),
   `server/capabilities.ts`/`server/app.ts` threading an (initially empty/no-op) `conversation`
   capability through all four session-app constructors, gated on the new flag. This phase proves
   the opt-in is fully backward compatible before any new behavior exists.
3. **Delivery queue + two new HTTP routes.** New `server/conversation.ts` (notification promise,
   `wait`, agent-authored `reply` with retry-on-conflict), `server/routes.ts` registration, the
   `/api/draft/mutations` notification hook. This is the architectural core of the milestone and
   should be its own phase with the heaviest concurrency-focused test coverage (long-poll
   resolve/timeout/disconnect, at-least-once redelivery after a simulated crash).
4. **CLI subcommands.** `cli/run.ts` Commander `wait`/`reply` subcommands as thin HTTP clients
   against the capability from phase 3, plus (recommended) the `.loopnote/sessions/` descriptor
   writer/reader for discovery resilience. Can be built and tested against phase 3's server in
   isolation, without touching the browser.
5. **Browser UI.** `CommentThread.vue` reply list + composer, `CommentsTab.vue` badge, the
   short-poll live-refresh. Depends on phase 1's schema and phase 3's routes existing, but not on
   phase 4 — can be built/tested with a developer-only reply loop (browser replying to itself)
   before the CLI exists.
6. **Export V7 + Markdown + skill integration.** `export/review-export.ts`
   (`buildReviewExportV7`), `render-review-markdown.ts`, and the external `SKILL.md` wait→reply
   loop per agent runtime (decision 7). Last because it depends on every prior phase's shape being
   final, and because the skill-side change ships independently of this repo's release.

Phases 1–3 are a strict dependency chain; phases 4 and 5 can run in parallel once phase 3 lands;
phase 6 depends on all of them.

## Sources

- Code citations throughout are to this repository at the researched commit
  (`/Users/alessandro/projects/diff-review`), file:line as noted inline. HIGH confidence — read
  directly, not inferred.
- `skills/loopnote/SKILL.md` (`/Users/alessandro/projects/shipwithai-skills/skills/loopnote/`) —
  HIGH confidence for today's stderr-URL and per-runtime process-supervision conventions (it is
  the authoritative description of the current protocol from the agent side); used here only as
  precedent, not modified.
- Claim marked **[UNVERIFIED]** above (agent-runtime background-process support beyond what the
  skill already documents) was not separately checked against external docs for Claude Code,
  Codex, or OMP internals; flag for phase 4/7 research if the "thin short-lived subcommand" design
  turns out to need revisiting.

---
*Architecture research for: Loopnote v2.3 Code Conversations*
*Researched: 2026-12-02*
