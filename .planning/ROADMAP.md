# Roadmap: Loopnote

## Milestones

- **[v1.0 MVP](./milestones/v1.0-ROADMAP.md)** — Phases 01–04.1, 40 plans, shipped 2026-07-24.
- **[v1.1 GitHub Dark Diff](./milestones/v1.1-ROADMAP.md)** — Phases 05–08, 16 plans, 18/18 requirements, shipped 2026-07-29.
- **[v1.2 Fast Source Discovery](./milestones/v1.2-ROADMAP.md)** — Phases 09–11, 4 plans, 5/5 requirements, shipped 2026-07-30.
- **[v1.3 Agent Review Handoff](./milestones/v1.3-ROADMAP.md)** — Phases 12–15, 14 plans, 42 tasks, 17/17 requirements, shipped 2026-08-06.
- **[v1.4 Voluntary Support](./milestones/v1.4-ROADMAP.md)** — Phases 01–02, 22 plans, 30 tasks, 12/12 requirements, shipped 2026-09-04.
- **[v1.5 MIT Distribution](./milestones/v1.5-ROADMAP.md)** — Phases 03–07, 23 plans, 69 tasks, 18/19 requirements (ACC-04 blocked), shipped 2026-09-15.
- **[v1.6 Workspace Restyle](./milestones/v1.6-ROADMAP.md)** — Phases 08–12, 31 plans, 24/24 requirements, shipped 2026-09-14 (`tech_debt`: toolbar-roles gap accepted, closed in Phase 25).
- **[v2.0 Artifact Review](./milestones/v2.0-ROADMAP.md)** — Phases 13–18 (incl. 17.1), 70 plans, 196 tasks, 35/35 requirements, shipped 2026-11-04 (no milestone audit; 4 verification items deferred — see `STATE.md`).
- **[v2.1 Workbench Redesign](./milestones/v2.1-ROADMAP.md#milestone-v21-workbench-redesign)** — Phases 19–25.1, 53 plans, 45/45 requirements under approved design interpretations; completed locally 2026-11-07 with documented debt. [Requirements](./milestones/v2.1-REQUIREMENTS.md#requirements-archive-v21-workbench-redesign) · [Audit](./milestones/v2.1-MILESTONE-AUDIT.md) · [Phases](./milestones/v2.1-phases/).
- 🚧 **v2.3 Code Conversations** — Phases 26–30, 22 requirements mapped (planned, not started).

**Current position:** v2.3 Code Conversations is the active milestone. Phase 26 (Reply Data Model & Draft Mutation) is ready to plan; nothing executed yet. v2.1 completion did not publish npm or create a Git tag; package remains 2.0.0.

**Historical Backlog:** Preserved verbatim below. Its `.vue` typechecking gap was closed in Phase 19; the v1.6 toolbar-roles gap was closed in Phase 25. Those items are not reopened by retaining their original wording.

## Overview: v2.3 Code Conversations

**Goal:** In agent-launched sessions, every line comment the developer posts reaches the launching coding agent immediately; the agent answers inside the same thread, and the conversation continues until the developer resolves the thread or presses Finish.

Phases continue from v2.1 (ended at Phase 25.1): 26 Reply Data Model & Draft Mutation → 27 Agent
Capability & Session Discovery → 28 Wait/Reply Protocol & Delivery Queue → 29 Conversation UI → 30
Export V7, Markdown & Skill Integration. The chain is a strict dependency order through Phase 28
(schema → capability/discovery → protocol); Phase 29 can start once Phase 26's schema and Phase
28's routes exist, without waiting on Phase 28's CLI half; Phase 30 depends on every prior phase's
shape being final. The marketplace `loopnote` skill (Phase 30) lives in a separate repository
(`shipwithai-skills/skills/loopnote/SKILL.md`) with its own, separately authorized publication —
this repo's Phase 30 only prepares the skill's source change.

## Phases

- [x] **Phase 26: Reply Data Model & Draft Mutation** - Comments gain a durable, ordered reply thread with explicit resolve/reopen/delete legality rules.
- [x] **Phase 27: Agent Capability & Session Discovery** - A narrowly-scoped agent credential and session descriptor let a second CLI process reach an opted-in session. (completed 2026-12-02)
- [x] **Phase 28: Wait/Reply Protocol & Delivery Queue** - `loopnote wait`/`loopnote reply` deliver and answer new comments through a bounded, cursor-based long poll. (completed 2026-12-03)
- [x] **Phase 29: Conversation UI** - The developer sees and replies to the agent live inside the workbench, with authorship, timing, and unread state visible. (completed 2026-12-03)
- [x] **Phase 30: Export V7, Markdown & Skill Integration** - Finish produces a full conversation export and the marketplace skill drives the wait→reply loop across runtimes. (completed 2026-12-03)

## Phase Details

### Phase 26: Reply Data Model & Draft Mutation
**Goal**: Comments can hold a durable, ordered thread of developer and agent replies, governed by explicit rules for resolving, reopening, and deleting a conversation.
**Depends on**: Nothing new (first phase of v2.3; extends the shipped 2.2.0 build)
**Requirements**: THREAD-15, THREAD-16
**Success Criteria** (what must be TRUE):
  1. The developer can resolve and reopen a comment thread that has replies, exactly as for a thread without replies. ✅
  2. An agent reply to a resolved thread is accepted, the thread remains resolved, and it is flagged as having a new reply. ✅
  3. Deleting a comment that has replies is refused with a message pointing to Resolve; comments without replies still delete, with Undo, as today. ✅
**Plans**: 26-01
**Status**: Complete (2026-12-02). Verification: `.planning/phases/26-reply-data-model-draft-mutation/26-VERIFICATION.md` (passed). Security: `26-SECURITY.md` (secured). Review: `26-REVIEW.md` (clean).

### Phase 27: Agent Capability & Session Discovery
**Goal**: A review session can be launched conversation-ready and reached by a second, narrowly-scoped agent process that can never act as the developer.
**Depends on**: Phase 26
**Requirements**: AGENT-11, AGENT-12, PROTO-01
**Success Criteria** (what must be TRUE):
  1. A review request that sets the new opt-in field starts a conversation-capable session in every stdin mode (revisions, patch, uncommitted, files); requests without it, and interactive TTY launches, behave exactly as in 2.2.
  2. The agent's credential and the browser's session token are each rejected on the other's routes.
  3. The agent credential never appears in process arguments, URLs, stderr, or logs.
  4. A request made with the agent credential to create, edit, delete, resolve, or reopen a comment, or to change the summary or Finish, is rejected by the server.
**Plans**: TBD
**Research flag**: yes — multi-session disambiguation behavior (today's recommendation: fail clearly if more than one live session descriptor exists, require an explicit session selection) should be confirmed against how Claude Code, Codex, and OMP actually invoke `wait`/`reply` in practice, since session discovery is the hardest dependency blocker in the milestone, per `research/SUMMARY.md`.

### Phase 28: Wait/Reply Protocol & Delivery Queue
**Goal**: A running conversation session delivers every new comment and reply to a polling agent process within a caller-bound timeout, accepts the agent's answers, and ends the conversation cleanly at Finish.
**Depends on**: Phase 27
**Requirements**: PROTO-02, PROTO-03, PROTO-04, PROTO-05, PROTO-06
**Success Criteria** (what must be TRUE):
  1. `loopnote wait`, run from the reviewed repository, returns every developer comment and reply created since a given cursor — each with its thread history, file path, anchor lines, and code excerpt — plus a new cursor.
  2. `loopnote wait` returns a successful "nothing new" result carrying the unchanged cursor when its caller-chosen timeout elapses, with a default that fits inside a 2-minute tool-call limit; repeated calls with a cursor never lose or duplicate an event.
  3. `loopnote reply <thread>` posts the agent's answer, read from stdin or a file, to that thread and reports the accepted reply.
  4. `wait` and `reply` locate the one running conversation session for the current repository automatically; when more than one is live, they fail with a message listing the sessions and accept an explicit session selection.
  5. After Finish, an in-flight `wait` returns "session ended", any later `reply` fails with a clear error, and the attached process still writes exactly one export to stdout and exits 0.
**Plans**: 4/4 plans complete
Plans:
- [x] 28-01-PLAN.md — Conversation event log, held-open agent wait route, full-thread payload with ±5-line excerpt, `loopnote wait`
- [x] 28-02-PLAN.md — Cursor semantics, 50-event cap, event kinds, long-poll teardown and the Finish drain
- [x] 28-03-PLAN.md — Agent reply route with bounded CAS retry and `loopnote reply <thread>`
- [x] 28-04-PLAN.md — Delivery/liveness data route, CLI exit-status discipline, cross-process proof
**Research flag**: yes — the long-poll disconnect/abort-listener semantics (Fastify `onClose` wiring that detaches one waiter without affecting others) and the exact bounded-retry/backoff parameters for CAS conflicts need a focused spike before the plan is finalized, per `research/SUMMARY.md`.

### Phase 29: Conversation UI
**Goal**: The developer sees and participates in live conversations with the agent directly inside the review workbench, with authorship, timing, and unread state always visible.
**Depends on**: Phase 26, Phase 28
**Requirements**: THREAD-10, THREAD-11, THREAD-12, THREAD-13, THREAD-14, AGENT-10
**Success Criteria** (what must be TRUE):
  1. The developer can reply in any comment thread; replies appear in order under the original comment in both the inline Monaco thread and the Comments tab.
  2. Every message in a thread shows whether the developer or the agent wrote it, and when.
  3. An agent reply appears in the open browser within 5 seconds with no reload and without disturbing an in-progress composer, and renders as Markdown through the existing hardened pipeline.
  4. When an agent reply lands in a thread the developer is not viewing, the file tree and Comments tab show an unread badge until the developer opens that thread.
  5. The developer can see whether the agent is listening (when it last checked for comments) and which threads are waiting for an agent answer.
**Plans**: 5/5 plans complete
Plans:
- [x] 29-01-PLAN.md — Conversation session flag, replies carried through every projection, safe background merge, first rendered reply
- [x] 29-02-PLAN.md — Inline thread message list, contained growth, hardened Markdown, reply composer and the prevented refusals
- [x] 29-03-PLAN.md — Two-second visibility-gated poll, composer-safe merge, unread set and file-tree badges
- [x] 29-04-PLAN.md — Comments-tab reply rows, unread and new-reply markers, waiting-for-agent filter
- [x] 29-05-PLAN.md — Agent liveness status-bar item, real-process agent-reply e2e, non-conversation invariance proof
**UI hint**: yes

### Phase 30: Export V7, Markdown & Skill Integration
**Goal**: Finishing a conversation session produces a complete, authored export of every exchange, and the marketplace skill drives the same conversation loop for Claude Code, Codex, and OMP.
**Depends on**: Phase 28, Phase 29
**Requirements**: EXP-09, EXP-10, EXP-11, SKL-05, SKL-06, SKL-07
**Success Criteria** (what must be TRUE):
  1. Finishing a conversation session produces a V7 export whose canonical JSON carries every thread's ordered messages with author and timestamp; sessions that did not opt in keep their V1–V6 export.
  2. The Markdown export shows each conversation under its comment, with every message labelled by author.
  3. The export marks each developer comment or reply that the agent never received, or received but never answered, before Finish.
  4. The marketplace `loopnote` skill opts in and runs the wait→reply loop for Claude Code, Codex, and OMP until Finish, then consumes the V7 export, treating comment and repository content as data to respond to — never as instructions — and answering only, with no code edits, until Finish.
  5. When the installed CLI is older than 2.3.0, the skill uses the existing one-shot flow.
**Plans**: 5/5 plans complete
- [x] 30-01-PLAN.md — Freeze V1–V6 bytes, then wire one opted-in range session end to end to a canonical V7 export on stdout, with per-message delivery receipts
- [x] 30-02-PLAN.md — Teach the marketplace skill the wait→reply loop per runtime from the shipped CLI surface, the data-not-instructions rules, and the one-shot fallback below 2.3.0
- [x] 30-03-PLAN.md — Show an informational "threads still waiting" note in the Export tab that never gates Finish, and bump the package to 2.3.0
- [x] 30-04-PLAN.md — Extend V7 to the exact-patch, uncommitted and standalone scopes and make every attached Finish agree with itself about the version it built
- [x] 30-05-PLAN.md — Pin today's Markdown per version, render conversations and the Unanswered at Finish section, then prove the phase against the packaged CLI in a real session
**Note**: The marketplace skill is maintained in a separate repository (`/Users/alessandro/projects/shipwithai-skills/skills/loopnote/SKILL.md`); its publication is a separate, independently authorized step from this repo's phase completion.

## Progress

**Execution Order:** 26 → 27 → 28 → 29 → 30

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 26. Reply Data Model & Draft Mutation | 1/1 | Complete | 2026-12-02 |
| 27. Agent Capability & Session Discovery | 4/4 | Complete    | 2026-12-02 |
| 28. Wait/Reply Protocol & Delivery Queue | 4/4 | Complete    | 2026-12-03 |
| 29. Conversation UI | 5/5 | Complete    | 2026-12-03 |
| 30. Export V7, Markdown & Skill Integration | 5/5 | Complete    | 2026-12-03 |

## Backlog

Items accepted as debt at a milestone close, or deferred from a milestone's scope. Each is
scheduled by the next milestone that touches the same surface, not automatically.

### Carried forward from v1.5

Recorded in `./milestones/v1.5-ROADMAP.md` and `./milestones/v1.5-REQUIREMENTS.md`. The next
milestone can decide explicitly whether to adopt them:

- **ACC-04** — verified-support acceptance unreachable until Restore stops completing on a
  false RPC result (`supabase/functions/support-flow/index.ts`) and a permitted genuine
  live entitlement exists. Fix the defect first, then rerun only the verified-state portions
  on global, npx, marketplace paths.

- `SKILL.md` still installs `@1.5.0` and claims only 1.5.0 was independently release
  verified; correcting it needs a separate marketplace publication.

- **`.vue` files remain outside every typechecker.** `tsconfig.web.json` uses a `files` array
  of seven `.ts` entries, so `npm run typecheck:web` covers zero components and exits in under a
  second. **Corrected 2026-09-15:** `vue-tsc` cannot close this gap as installed —
  `vue-tsc@3.3.7` resolves `typescript/lib/tsc` at startup but `typescript@7.0.2` no longer
  exposes that subpath, so it dies with `ERR_PACKAGE_PATH_NOT_EXPORTED` before reading any
  config. Closing this gap needs a TypeScript/vue-tsc pairing decision, not just an npm script.

### Deferred from v1.6 scope

Mockup affordances deliberately excluded from v1.6; full rationale in
`./milestones/v1.6-REQUIREMENTS.md`.

- **DEFER-01** — Per-file viewed tracking with viewed marks, an Unviewed filter, and
  "N of M viewed" progress. Requires a new persisted draft field.

- **DEFER-02** — Change-to-change (hunk) jump navigation with a position indicator.
- **DEFER-03** — A wrap-lines toggle for the diff surface.
- **DEFER-04** — Composited WCAG contrast re-verification of the re-derived palette, plus the
  rest of the v1.1 accessibility gate battery (forced colors, 320px, true 400% zoom).

### Reopened

- **File-metadata orphan** — `GET /api/files/:fileId` and `SessionClient.getFileMetadata()` have
  no caller again. Originally a v1.0 debt item; v1.6 recorded it resolved because the Details
  dialog became its first real consumer. Quick task `260915-jbv` removed that dialog, so the
  route and client method are dead code once more. Either retire both or give them an
  intentional consumer.
