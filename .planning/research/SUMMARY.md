# Project Research Summary

**Project:** Loopnote — v2.3 Code Conversations
**Domain:** Local-first code-review tool adding a live, two-actor (developer + launching coding agent) conversation protocol on top of an existing one-shot, loopback-only review session
**Researched:** 2026-12-02
**Confidence:** HIGH

## Executive Summary

v2.3 adds exactly one new capability — the developer and the coding agent that launched a review session can exchange messages inside a comment thread while the session stays open — on top of a stack and architecture that already contain almost every mechanism it needs. All four researchers agree on the headline finding: **zero new runtime dependencies.** The existing Fastify loopback server, its bearer-token/Host/Origin security hook, the draft store's CAS-revision model, and the `Promise.withResolvers()` long-poll pattern already used for Finish are each extended, not replaced. The milestone is schema/contract and routing work — a `replies[]` array on the existing comment record, two new HTTP routes, two new Commander subcommands, and a V7 export — not a stack change.

The recommended approach is: extend `DraftCommentSchema` additively (no draft-schema-version bump), derive the agent's delivery feed from the draft's own monotonic `revision` counter rather than a new event log, mint a **second, narrower-scoped capability** for the agent routes instead of reusing the browser's session token, and design `loopnote wait`/`loopnote reply` as plain, short-lived, stateless CLI calls with a bounded timeout and a caller-supplied cursor — never a long-lived stream or an unboundedly blocking call. That last point is load-bearing: Claude Code (120s/2min default, no limit only in an attended local terminal), Codex, and OMP all bound or poll tool-call duration differently, and a design that works only for whichever runtime the author tested against will need a breaking rewrite later.

The key risks cluster around three places this research flags as genuinely new (not latent bugs): (1) a second writer (the agent) racing the developer's edit/delete/resolve of the same comment for the first time in this codebase's history, which needs explicit state-machine rules, not an assumption; (2) a capability-secret handoff between two OS processes that has no precedent in a design built around one in-process browser token living only in a URL fragment; and (3) an interactive, mid-conversation prompt-injection surface that the one-shot "read the export once after Finish" model never had to consider. All three are addressed below with an explicit recommendation, and all three gate the earliest phases of the roadmap rather than being deferred to polish.

## Key Findings

### Recommended Stack

No new dependencies, runtime or otherwise, are needed. Every mechanism the milestone requires is already present in a different shape: `fetch()` + `Authorization: Bearer` (already used identically for the terminal's `r`-refresh), an atomic `0600`-mode JSON file under the existing `.loopnote/` session-scoped directory (already the draft store's own persistence pattern), `Promise.withResolvers()` + a held-open route (already the Finish mechanism), and Commander's existing `.command()` API for subcommands alongside the current root action. Rejected additions and why: `@fastify/websocket`/`ws` (solves a persistent-duplex problem `wait` — one request, one event, exit — doesn't have), browser-side SSE/`EventSource` (zero precedent in `src/web/`, every live-ish update there is already a poll), a Unix domain socket (Fastify is already the loopback-only authenticated channel), and SQLite/an embedded DB (replies are small, append-only, structured data the existing versioned-JSON-with-atomic-rename format already handles).

**Core technologies (unchanged):**
- Fastify `5.10.0`, one instance per session, `127.0.0.1`-only — carries two new routes (`/api/agent/wait`, `/api/agent/reply`) through its existing `registerSessionSecurity` hook, not a second listener.
- Zod `4.4.3` in contracts (`draft.ts`, `api.ts`, `request.ts`) — additive schema members (`DraftReplySchema`, `addReply` mutation, `ReviewExportV7Schema`), no new validation library.
- Commander `15.0.0` — `.command('wait')` / `.command('reply <thread>')` alongside the existing root action; one narrow, accepted risk: a file literally named `wait` or `reply` passed as a positional argument would now route to the subcommand instead (tj/commander.js#469-style collision).
- Versioned JSON draft store, atomic temp-write + fsync + rename, mode `0600` — the model both the reply data and the new capability descriptor file reuse.

### Expected Features

Summarized from FEATURES.md's dependency graph: session discovery for a second CLI process (PROTO-04) blocks every agent-facing feature and should be proven first, even with a throwaway harness, before the rest is built on top of an untested assumption.

**Must have (table stakes, P1 — all required by the locked decisions, no discretionary scope):**
- Reply storage on an existing comment, ordered, tagged `author: 'developer' | 'agent'` (THREAD-01) + CAS-safe `addReply` mutation (PROTO-01).
- Session discovery so a second CLI process can find the running session's port + capability (PROTO-04).
- Stdin opt-in field, additive and backward-compatible (PROTO-03).
- `wait` (blocking-with-bound, full thread + anchor context payload) and `reply <thread>` (answer-only, server-enforced) (PROTO-02/01).
- Server-side enforcement that no mutating path beyond "post a reply" is reachable from the agent route (AGENT-02).
- Finish-while-waiting and reply-after-Finish terminal semantics (PROTO-05/AGENT-03).
- Authorship badge, developer vs. agent, in the UI (THREAD-02).
- V7 export carrying full conversations (EXPORT-01).
- Wait→reply loop wired into the marketplace skill for Claude Code, Codex, and OMP (SKILL-01, deliberately last — no independent value until the protocol exists).

**Should have (same milestone, lower urgency — ship together, don't split):** liveness-backed pending/offline state (AGENT-01 + THREAD-03 — a "pending" chip with no liveness signal behind it actively misleads); unread-reply badge (THREAD-05); Markdown rendering of reply bodies (THREAD-04 — plain-text is a legible fallback).

**Explicitly out of scope (anti-features):** agent-initiated threads (breaks "answer-only, developer-initiated" scope), agent edit/delete of its own replies (no precedent, multiplies the illegal-transition matrix for no stated need — "post a correction" is the chat-native alternative), token-streaming replies (wrong shape for a per-comment, not per-token, delivery model), and a second discovery protocol (SSE/WebSocket/polling `GET /threads`) alongside blocking `wait` (duplicates the one source of truth through two consistency models).

### Architecture Approach

One Fastify process per attached session stays the only authority; the only genuinely new architectural element is a second, narrower way to reach it — short-lived `loopnote wait`/`loopnote reply` CLI processes, separate from the long-running attached session, calling two new HTTP routes on the already-listening server. A reply extends the existing comment record (`replies: ReplyV1[]`) rather than introducing a parallel Thread/Message entity, because a comment already *is* the thread identity everywhere (anchor, export, uniqueness invariants) and a reply has no anchor, no independent state machine, and no export grouping of its own.

**Major components:**
1. `src/server/conversation.ts` — a new file this phase adds; does not yet exist — derives "what's new since revision N" from the draft's own CAS revision counter (no second event log), exposes `wait`/`reply` as capability methods, holds the one new concurrency primitive (`Promise.withResolvers()` resolved after every accepted draft mutation).
2. `src/server/capabilities.ts` + `src/server/routes.ts` (modified) — wire the new `conversation` capability only for attached, opted-in sessions; register the two new routes through the *same* `app` instance `registerSessionSecurity` already binds, never a second listener.
3. `src/cli/run.ts` (modified) — two new Commander subcommands as thin HTTP clients against the already-running server; never touch stdin/stdout of the attached session's own process.
4. `src/contracts/draft.ts` / `src/export/review-export.ts` (modified) — additive reply schema on the existing comment record; `ReviewExportV7Schema` parameterized by the same four scope shapes (range/patch/uncommitted/standalone) every prior export version already has, stripping `replies` before delegating to the matching prior-version check.

### Critical Pitfalls

1. **`loopnote wait` blocking with no caller-settable timeout or resumable cursor** — kills or orphans the call under Claude Code's/Codex's default tool-call timeouts; the only safe shape is a bounded poll that returns "no new event, here's your cursor" as a normal, successful result, never a hang or an error.
2. **Designing the wait→reply loop against one runtime's idioms** (retain-a-handle-and-block vs. poll vs. named-process-by-name) and discovering it doesn't transfer to the other three — draft all four `SKILL.md` lifecycle sections against the CLI contract *before* implementation, not after.
3. **Session capability secret exposed via `ps aux`/`/proc/*/cmdline`** if passed as a literal CLI argument (`--token <secret>`) — pass a file path or a scoped environment variable instead; the path is not sensitive, the bytes at it are.
4. **Reply racing a concurrent developer edit/delete/resolve of the same comment** — the first time two different authors can mutate the same record in this codebase; must be an explicit, tested state-machine rule (reject like `illegalTransition`/`invalidTarget` already do for other states), not an assumption.
5. **Reusing the browser's session bearer token as the agent capability** — a leaked CLI capability (more log/file-exposure-prone than a URL hash fragment) would then grant full browser-session mutation authority, not just reply-posting, directly undermining "only the developer resolves."

## Resolved Conflicts

### 1. Agent credential: separate agent-scoped capability (not the browser token)

**Conflict:** ARCHITECTURE's sketch authenticates the new agent routes with the same `expectedToken` the browser already carries, deriving authorship from which route accepted the request. PITFALLS (Pitfall 6) argues this must not happen.

**Recommendation: mint a second, narrower capability.** With a shared token, anything that can read or infer it (leaked CLI capability file more likely to end up in a log/crash report than a URL hash fragment ever would) can call `/api/draft/mutations` directly and post/resolve/delete as the developer — this breaks both "only the developer resolves" (locked decision) and "authorship is route-derived" (ARCHITECTURE's own integrity claim), because route-derivation only holds if the two routes are reachable by two different secrets in the first place. Concretely: extend `registerSessionSecurity`'s model from one `expectedToken` to two — `expectedToken` (browser, unchanged, accepted only on `/api/draft/*` and the existing routes) and a new `expectedAgentCapability` (accepted only on `/api/agent/wait` and `/api/agent/reply`). Each sibling check rejects the *other* token on its own routes: a browser token presented to `/api/agent/reply` fails exactly like a missing one; an agent capability presented to `/api/draft/mutations` fails the same way. Both checks register on the **same Fastify instance**, through the **same `registerSessionSecurity`/`onRequest` hook** — never a second listener (Pitfall 7's DNS-rebinding/CSRF class is closed only because Host/Origin pinning runs on every request regardless of which secret it carries). Scope the agent capability by construction to exactly "read new comments/replies, post a reply" — it has no code path to resolve, delete, edit, or export, so even a successfully-injected instruction (Pitfall 8) or a capability leak cannot reach those actions.

### 2. Discovery: 0600 descriptor file as the primary mechanism, URL-reuse as its content source

**Conflict:** STACK recommends a `0600` session descriptor file in `.loopnote/`; ARCHITECTURE recommends reusing the printed stderr URL directly, with a descriptor file only as a fallback.

**Recommendation: write the descriptor file always, at the same moment the URL is printed; treat the URL as a human-facing convenience, not the agent's discovery path.** Passing the capability as a literal `--token`/`--url` CLI argument on every `wait`/`reply` invocation is exactly Pitfall 4's `ps aux`/`/proc/*/cmdline` exposure — the file-path argument and the secret-bearing file are different sensitivity classes, and only the file survives that distinction. Write `.loopnote/<storageScope>/session.json` (`{ port, agentCapability, pid, startedAt }`, atomic write + `fsync` + rename, mode `0600`, same helpers `draft-store.ts` already exports) at the point the capability is minted. `wait`/`reply` locate it by: resolve the repository root the same way `run.ts` already does, look under `.loopnote/` for a `session.json` whose `pid` is still live (`kill(pid, 0)`); if exactly one live session exists for that repo, use it. **Multi-session disambiguation:** if more than one live descriptor exists, require an explicit `--session <scope>` argument and fail with a clear error rather than guessing — matches decision 5's narrow scope; do not build automatic disambiguation for v2.3. This also answers the skill-layer question of "how does `wait`/`reply` get invoked without ever putting the secret in argv": the CLI subcommand takes the descriptor's *path* (or infers it from cwd) as its argument, reads the capability from the file's contents itself, and the capability never appears on a command line or in shell history.

### 3. Draft schema version: do not bump `CURRENT_DRAFT_SCHEMA_VERSION`

**Conflict:** ARCHITECTURE recommends no version bump (optional `replies` defaulting to `[]`); STACK flagged a bump as likely needed.

**Recommendation: no bump.** `replies: z.array(DraftReplySchema).default([])` on both arms of `DraftCommentSchema` is additive-with-default: every existing on-disk draft, old or new, continues to parse under the current literal `1` with `replies` normalizing to `[]`. This matters concretely because `draft-loader.ts` has exactly two outcomes for a version mismatch — anything newer than `CURRENT_DRAFT_SCHEMA_VERSION` is flatly rejected `newerUnsupported`, with no migration path anywhere in the codebase. Attached (agent) sessions would survive a bump unaffected, since their `storageScope` is a fresh random directory every launch — but **interactive sessions persist drafts across relaunches keyed by `comparisonKey`**, sharing the same `ReviewDraftV1Schema`; a real bump with no migration code would turn every in-progress interactive draft `schemaInvalid` on the first relaunch after upgrading. Keeping the field optional-with-default sidesteps writing a migration at all. If a future phase needs a genuinely breaking draft change, follow the export-versioning precedent (a new top-level schema, not a silent literal bump), not this one.

### 4. `wait` contract: bounded timeout + resumable cursor, batched

**Recommendation: `GET /api/agent/wait?afterRevision=<n>&timeout=<seconds>`, returning either a batch of every new comment/reply since `afterRevision` plus the new `revision`, or (on timeout with nothing new) a successful "no new event" result carrying the caller's own `afterRevision` unchanged as the resume cursor.** Never a single long block with no caller-settable bound, and never "the next thing that happens" semantics — both are decisively wrong per PITFALLS: an unbounded block gets killed by Claude Code's 120s default foreground timeout (no limit only in an attended local terminal; 30min/2hr cap even when explicitly backgrounded in any unattended run) and by Codex's own `timeout_ms`; "next event only" silently drops any comment posted in the gap between one `wait` call returning and the next one starting, since the agent spends real time composing/posting a reply in between. The server derives this purely from the draft's own monotonic `revision` (no second event log), making the answer reproducible after a crash: a restarted `wait` with the same `afterRevision` gets the same answer, never a different "new since last call" delta dependent on server-side session state the restart lost. **Batch, not single-event-then-requeue**: if several comments landed while the agent was busy composing a reply, one round-trip returning all of them is cheaper and simpler for the skill loop than one `wait` call per pending item; document replies as idempotent on `commentId`+`reply.id` so a redelivered batch (e.g. after a crashed `wait` process) is a safe no-op for an agent that already answered part of it.

## Open Questions (decisions for discuss-phase, with proposed defaults)

1. **Does `addReply` succeed on a resolved thread?** No precedent cleanly forces either choice (GitHub/Gerrit both allow continued discussion on a resolved thread). **Default: allow it** — the agent has no authority to reopen a thread and shouldn't be structurally stuck just because the developer resolved it while a reply was in flight.
2. **Does `deleteComment` on a thread with existing replies delete the whole conversation, or is it blocked?** `mutate-draft.ts`'s existing `illegalTransition` pattern argues for consistency over precedent (GitHub/Gerrit both allow it, orphaning replies visually). **Default: block as `illegalTransition`** once a comment has replies — matches the codebase's own established "reject an invalid transition rather than silently cascade" discipline; the developer can still resolve instead of delete.
3. **Finish with unanswered or in-flight replies?** Locked: Finish still ends the session unconditionally. **Default:** any outstanding `wait` call resolves immediately with a terminal "session ended" result (mirroring `AttachedCompletionCoordinator.cancel()`'s existing `deliveryFailed` shape for other outstanding operations); any `reply` call arriving after Finish fails cleanly and immediately with the same terminal short-circuit `finish()` already uses for "already completed." The export itself should distinguish "comment never reached by `wait` before Finish" from "agent replied with nothing" rather than rendering both as an empty `replies` array — flagged by PITFALLS as a real UX gap, not yet a schema decision.

## Implications for Roadmap

Based on combined research, suggested phase structure (continuing numbering from Phase 26; v2.1 ended at Phase 25.1):

### Phase 26: Reply Data Model & Draft Mutation
**Rationale:** Everything else — routes, CLI, UI, export — reads or writes through this schema; ARCHITECTURE's own build order puts it first because it is provable in isolation against the existing draft-store test harness with zero server wiring.
**Delivers:** `DraftReplySchema`, `ReplyAuthorSchema`, `replies[]` on both arms of `DraftCommentSchema` (optional-with-default, no version bump — Resolved Conflict 3), `addReply` case in `DraftMutationSchema`/`applyDraftMutation`, explicit legality rules for replying to a resolved/deleted comment (Open Questions 1–2).
**Addresses:** THREAD-01, PROTO-01 (mutation half).
**Avoids:** Pitfall 10 (reply vs. concurrent edit/delete/resolve — must be a tested state-machine rule, not an assumption), Pitfall 15 (the two-tier `switch` in `mutate-draft.ts` has a `default: break` escape hatch that silently absorbs an unhandled case — audit every `DraftMutation`-discriminant switch explicitly).

### Phase 27: Agent Capability & Session Discovery
**Rationale:** FEATURES' dependency graph marks session discovery (PROTO-04) as blocking every other agent-facing feature; it should be proven, even with a throwaway harness, before building the protocol on top of an untested assumption.
**Delivers:** Request opt-in field (`conversation: z.boolean().optional().default(false)` on all four stdin request modes), the second, narrower-scoped agent capability (Resolved Conflict 1) wired through `registerSessionSecurity`'s sibling check, and the `.loopnote/<storageScope>/session.json` descriptor file (Resolved Conflict 2) written atomically at mint time.
**Uses:** existing `0600` atomic-write helpers from `draft-store.ts`; Commander's existing root-action model (subcommands land in Phase 29, capability plumbing here is server-side only).
**Implements:** `server/capabilities.ts`'s existing optional-field pattern (mirrors `attachedCompletion`'s threading).
**Avoids:** Pitfall 4/5 (secret in argv/logs — the descriptor is a file path, never the secret, on any command line), Pitfall 6 (shared-token authority), Pitfall 7 (a second listener bypassing Host/Origin checks).

### Phase 28: Wait/Reply Protocol & Delivery Queue
**Rationale:** ARCHITECTURE calls this "the architectural core of the milestone" — the one genuinely new concurrency primitive (a per-session notification promise resolved after every accepted draft mutation) and the bounded-timeout/cursor contract (Resolved Conflict 4) that every downstream runtime and skill section depends on.
**Delivers:** `server/conversation.ts` (`wait(afterRevision, timeout)`, agent-authored `reply` with bounded, backoff retry-on-conflict — never unbounded), `/api/agent/wait` and `/api/agent/reply` registered on the existing `app` instance, the two new Commander subcommands (`loopnote wait`, `loopnote reply <thread>`) as thin HTTP clients reading the capability from the Phase 27 descriptor.
**Implements:** the `Promise.withResolvers()` long-poll pattern already proven by `AttachedCompletionCoordinator`.
**Avoids:** Pitfalls 1–3 (unbounded block vs. runtime tool-timeouts), 11 (CAS-retry livelock), 12–13 (duplicate delivery / lost events between calls — closed by the cursor-based "everything since X" contract, not "next event only"), 14 (Finish racing an in-flight reply — route the reply mutation through the same serialized `runSerialized` queue every other mutation already uses).
**Research flag:** this phase needs deeper research/spike time on the exact long-poll disconnect/abort-listener semantics (Fastify `onClose` wiring for a wedge-free teardown) before implementation.

### Phase 29: Conversation UI
**Rationale:** Depends on Phase 26's schema and Phase 28's routes existing, but not on Phase 28's CLI — FEATURES/ARCHITECTURE both note this can be built and tested with a developer-only reply loop (browser replying to itself) in parallel with Phase 28's CLI work.
**Delivers:** reply list + composer inside the existing `CommentThread.vue` view-zone card (pure template addition, no new Monaco/zone plumbing — the existing `resizeThreadZoneToContent` already re-measures a growing reply list), authorship badge (THREAD-02), reply-count badge in `CommentsTab.vue`, a short-interval browser poll against `/api/draft` while any thread is open (to surface agent replies the browser's own mutation path didn't produce), and the liveness-backed pending/offline indicator (AGENT-01 + THREAD-03, shipped together per FEATURES' explicit dependency note).
**Addresses:** THREAD-02, THREAD-03, THREAD-05, AGENT-01, AGENT-02 (server-side enforcement that no mutating path is reachable from the agent capability — verify here against Phase 27's scoped capability).
**Avoids:** Pitfall 9 (reply Markdown, if shipped, must route through the existing hardened `renderMarkdownPreview()`, never a fresh `new MarkdownIt()`), Pitfall 17 (a stale "agent listening" badge — model it as "last checked Ns ago," not a binary connected/disconnected state).

### Phase 30: Export V7, Markdown & Skill Integration
**Rationale:** ARCHITECTURE places this last because it depends on every prior phase's shape being final, and the skill-side change ships independently of this repo's release; FEATURES marks SKILL-01 as deliberately last for the same reason — it has no independent value until the protocol and agent-answer constraints exist.
**Delivers:** `ReviewExportV7Schema` (parameterized by the same four scope shapes as V1–V6, stripping `replies` before delegating to the matching prior-version check), `render-review-markdown.ts`'s `appendComment` extended to render replies after the comment body, and the marketplace `SKILL.md` wait→reply loop drafted for Claude Code, Codex, OMP, **and Pi** (PITFALLS' checklist explicitly flags Pi as the one runtime easy to forget since it has no backgrounding time limit to design around).
**Addresses:** EXPORT-01, SKILL-01.
**Avoids:** Pitfall 16 (V7 emitted for a request that never opted in — gate strictly on the opt-in flag surviving from the stdin request through to export-version selection, with an explicit regression test for old-style requests after v2.3 ships), Pitfall 8 (document reply/comment bodies as data-to-respond-to, never instructions, in every runtime's skill section), Pitfall 18 (new Playwright coverage for the wait/reply loop must explicitly await each spawned subprocess's exit separately from reading its stdout, per `.planning/STATE.md`'s own documented flake post-mortems — do not rediscover the same race independently).

### Phase Ordering Rationale

- Phases 26–28 are a strict dependency chain (schema → capability/discovery → protocol); the data model and the discovery mechanism must both exist before the delivery queue can be built or tested end-to-end.
- Phase 29 can run in parallel with the CLI half of Phase 28 once the routes exist, since the browser-only reply loop needs no CLI.
- Phase 30 depends on all prior phases' shapes being final — exporting and documenting a protocol that might still change its cursor/capability contract would mean redoing both.
- This ordering directly avoids the two most structurally serious pitfalls: designing `wait` against one runtime before the other three are considered (closed by drafting all four `SKILL.md` sections' requirements as part of Phase 28's own acceptance criteria, even though the sections themselves are written in Phase 30), and building the skill loop before the protocol it wraps is stable.

### Research Flags

Phases likely needing deeper research during planning:
- **Phase 28:** the long-poll disconnect/abort-listener semantics and the exact bounded-retry/backoff parameters for CAS conflicts are not fully specified by any researcher — needs a focused spike before the plan is finalized.
- **Phase 27:** multi-session disambiguation behavior (today's recommendation is "fail clearly if more than one live descriptor exists, require `--session`") should be confirmed against how the three target skills actually invoke `wait`/`reply` in practice, since PROTO-04 is the hardest dependency blocker in the whole milestone.

Phases with standard patterns (skip research-phase):
- **Phase 26:** extends an already-exhaustively-documented discriminated-union/CAS pattern (`addComment`, `resolveComment`, etc.) with one more case; no new pattern to research.
- **Phase 29:** pure additive template work inside an existing, well-understood view-zone component; the resize/zone mechanism is already proven for the composer case this mirrors.
- **Phase 30:** the export-versioning pattern (V1→V6) is mechanical and already has five prior instances to copy.

## Confidence Assessment

| Area | Confidence | Notes |
|------|------------|-------|
| Stack | HIGH | Every claim grounded in direct file reads with `path:line` citations; the sole external claim (Commander subcommand/root-action interaction) is cited to a primary GitHub source. |
| Features | MEDIUM-HIGH | Loopnote's own data model/protocol/security code read directly (HIGH); external precedent (GitHub, Gerrit, Cursor, Claude Code Action) web-verified against primary docs (HIGH for GitHub/Gerrit threading/permission rules, MEDIUM for agent-daemon IPC conventions, which have no formal standard). |
| Architecture | HIGH | Code-grounded throughout; one claim about agent-runtime background-process support beyond what the existing `SKILL.md` already documents is explicitly flagged `[UNVERIFIED]` and not separately checked. |
| Pitfalls | HIGH for repo-internal findings (cited by file:line, including `.planning/STATE.md`'s own documented flake post-mortems); MEDIUM for Claude Code/Codex runtime-timeout behavior (sourced from current official docs, version-gated, subject to change between releases). |

**Overall confidence:** HIGH

### Gaps to Address

- **`wait`'s exact timeout default and the skill's retry cadence** across four runtimes is not pinned to a specific number by any researcher — needs a decision during Phase 28's planning, informed by Claude Code's 120s default foreground timeout as the binding constraint.
- **Multi-session disambiguation UX** (`--session <scope>` flag shape, error message wording) is sketched but not designed — resolve during Phase 27's planning.
- **The V7 export's "never reached by `wait`" vs. "agent replied with nothing" distinction** (surfaced in Open Question 3) is flagged by PITFALLS as a real UX/schema gap, not yet resolved to a concrete field — decide during Phase 30's planning, not discovered during UI review.
- **The exact long-poll abort/disconnect-listener implementation** (Fastify `onClose` wiring that detaches one waiter without affecting others) is described at the level of "do this" but not at the level of exact code — the natural target for Phase 28's research-phase flag above.

## Sources

### Primary (HIGH confidence)
- This repository, read directly at the researched commit (`/Users/alessandro/projects/diff-review`): `src/server/security.ts`, `src/server/attached-completion.ts`, `src/server/capabilities.ts`, `src/server/routes.ts`, `src/server/draft-store.ts`, `src/server/export-store.ts`, `src/draft/mutate-draft.ts`, `src/contracts/draft.ts`, `src/contracts/api.ts`, `src/contracts/request.ts`, `src/cli/run.ts`, `src/cli/request.ts`, `src/domain/product-identity.ts`, `src/web/App.vue`, `src/web/components/CommentThread.vue`, `src/web/components/CommentComposer.vue`, `src/web/components/workbench/CommentsTab.vue`, `src/web/model/review-draft-state.ts`, `src/web/model/markdown-preview.ts`, `src/web/components/RenderedMarkdownView.vue`, `src/web/components/SummarySection.vue`, `package.json`.
- `.planning/PROJECT.md` — locked v2.3 decisions (Current Milestone section), prior-milestone state, Key Decisions (anchor immutability, live-region-owner pattern, CAS/revision discipline).
- `.planning/STATE.md` — Deferred Items, cited directly for existing flaky-subprocess post-mortems (Pitfall 18).
- `/Users/alessandro/projects/shipwithai-skills/skills/loopnote/SKILL.md` — current per-runtime agent-lifecycle sections and the existing 0700/0600 temp-file precedent; primary source for Pitfalls 1–3 and the Integration Gotchas table.
- [commander.js Readme, v15.0.0](https://github.com/tj/commander.js/blob/v15.0.0/Readme.md) — `.command()`/`.addCommand()` usage.

### Secondary (MEDIUM confidence)
- [tj/commander.js#469](https://github.com/tj/commander.js/issues/469) — root-action/subcommand positional-argument collision risk.
- [Claude Code — Tools reference](https://code.claude.com/docs/en/tools-reference.md) and [Environment variables](https://code.claude.com/docs/en/env-vars.md), fetched 2026-12-02 — Bash tool default/max/background timeout semantics (Pitfalls 1, 3).
- [OpenAI Developers — Codex Sandbox](https://developers.openai.com/codex/concepts/sandboxing) / [`codex-rs/core/src/exec.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/exec.rs) — Codex shell-tool `timeout_ms` existence, corroborating `SKILL.md`'s documented polling pattern.
- GitHub Docs — [Resolving conversations](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/commenting-on-a-pull-request); [Continuing work on a pull request](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github).
- Gerrit Code Review — [REST API § comment-input/`in_reply_to`](https://gerrit-review.googlesource.com/Documentation/rest-api-changes.html); [Review UI Overview](https://gerrit-review.googlesource.com/Documentation/user-review-ui.html); [Attention Set](https://gerrit-review.googlesource.com/Documentation/user-attention-set.html); [Issue 575560144](https://issues.gerritcodereview.com/issues/575560144) — concrete evidence of a server/UI resolution-state race in a mature product.
- Cursor — [Autofix PR review comments](https://cursor.com/workflows/autonomous-agents/autofix-pr-review-comments); [Bugbot docs](https://cursor.com/docs/bugbot).
- `github/squad` — [`pr-review-response` SKILL.md](https://github.com/github/squad/blob/dev/plugins/squad/skills/pr-review-response/SKILL.md) — direct structural analogue for SKILL-01.
- [GitHub Security Lab — "Localhost dangers: CORS and DNS rebinding"](https://github.blog/security/application-security/localhost-dangers-cors-and-dns-rebinding); [GHSA-89vp-x53w-74fx / CVE-2026-42559](https://github.com/modelcontextprotocol/rust-sdk/security/advisories/GHSA-89vp-x53w-74fx) — Host-header pinning as the load-bearing fix for Pitfall 7.

### Tertiary (LOW confidence)
- Agent-daemon IPC precedent (no formal standard exists) — [Building an Agent Daemon (OpenViking)](https://blog.openviking.ai/post/agent-runtime/); [harness-engineering background-process/async-notification pattern](https://github.com/AjitKP91/harness-engineering/blob/main/harness-engineering-study-guide/03-tools-and-workspace-interaction/18-background-processes-and-async-notifications.md) — used only to corroborate the batched-wait-response shape, needs validation against the actual three target runtimes during Phase 28.

---
*Research completed: 2026-12-02*
*Ready for roadmap: yes*
