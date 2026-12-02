# Phase 27: Agent Capability & Session Discovery - Research

**Researched:** 2026-12-02
**Domain:** Local-first Node 24/Fastify 5 CLI — second-token capability boundary on an existing loopback session, 0600 on-disk session descriptor, cross-process session discovery
**Confidence:** HIGH

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Request opt-in**
- **D-01:** Top-level `"conversation": true` is accepted on every stdin mode (revisions, patch, uncommitted, files); `schemaVersion` stays `1`. Absent or `false` → behaviour byte-identical to 2.2 (one-shot Finish, same export version, same stderr). Interactive TTY launches unchanged. (2.2 CLIs reject the field via `strictObject` — the skill handles that in Phase 30, SKL-07.)
- **D-02:** The opt-in flag travels from the parsed request through the attached session's capability wiring so later phases (developer `addReply` route from Phase 26, wait/reply in 28, V7 selection in 30) can gate on it. Phase 26's developer `addReply` gate is lifted here for conversation sessions only.

**Agent credential**
- **D-03:** Each conversation session mints a second, independent 32-byte random agent token (never derived from the browser token). The agent token is accepted ONLY on `/api/agent/*`; the browser token is rejected there; the agent token is rejected on every non-agent route (incl. `/api/draft/*`, summary, Finish, image routes). Both share the same Fastify instance and the existing Host/Origin pinning — no second listener.
- **D-04:** Rejections reuse the existing generic `REQUEST_UNAVAILABLE_ERROR` body and status codes (no oracle distinguishing "wrong token type").
- **D-05:** The agent token never appears in process arguments, URLs, stderr, diagnostics, or logs (AGENT-12). Tests assert it is absent from captured stderr and from the descriptor's directory listing names.

**Session descriptor**
- **D-06:** On bind, write `.loopnote/sessions/<sessionId>.json` in the reviewed repository's managed `.loopnote/` root: `{ schemaVersion, sessionId, port, agentToken, pid, startedAt, mode }`. Directory mode 0700, file mode 0600, atomic temp-write + fsync + rename using the draft-store helpers.
- **D-07:** Readers refuse a descriptor whose file/dir permissions are wider than 0600/0700 or whose owner differs from the current user.
- **D-08:** The descriptor is removed on Finish, cancel, signal shutdown, and fatal error. Descriptors whose pid is not alive are ignored and removed on discovery.
- **D-09:** `sessionId` is a non-secret random identifier, distinct from the storage scope and from both tokens.

**stderr**
- **D-10:** In conversation sessions, after the existing URL line, print one additional line containing the session ID and the hint `loopnote wait --session <id>`. Non-conversation sessions print exactly what 2.2 prints.

**Discovery (research flag: multi-session)**
- **D-11:** Resolution order: `--session <id>` flag → `LOOPNOTE_SESSION` env var → the single live descriptor for the current repository. Zero live sessions → "no conversation session" error; more than one without selection → error listing each session's id, mode, start time and pid. Implemented as a library module with tests here; the CLI subcommands that call it ship in Phase 28.
- **D-12:** Repository resolution for discovery uses the same Git root logic `run.ts` already uses, so running from a subdirectory finds the session.

**Proof route**
- **D-13:** `GET /api/agent/session` (agent token only) returns `{ sessionId, mode, status: 'active'|'finishing'|'ended' }`, tested end to end (spawned attached process → descriptor → HTTP call). No `loopnote sessions` command in v2.3.

### Claude's Discretion

- Exact descriptor field names beyond those listed; where the agent-route auth check lives (sibling check inside `registerSessionSecurity` vs route-scoped hook), as long as D-03/D-04 hold and every `/api/*` request is checked by exactly one token class.

### Deferred Ideas (OUT OF SCOPE)

- `loopnote sessions` listing command.
- Descriptor in the skill's private temp dir.
- AGENT-14 attach to interactive sessions.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| AGENT-11 | The agent can only post replies: requests made with the agent credential to create, edit, delete, resolve, or reopen comments, or to change the summary or Finish, are rejected by the server. | §Architecture Pattern 2 (single-hook two-token classifier) + §Route/Token Matrix enumerates all 21 registered routes; only `/api/agent/*` accepts the agent token, and this phase registers exactly one such route (D-13). Every other route is structurally unreachable with the agent token. |
| AGENT-12 | The agent credential is distinct from the browser session token — each is rejected on the other's routes — and it never appears in process arguments, URLs, stderr, or logs. | §Architecture Pattern 2 (independent `randomBytes(32)`, no derivation); §Pitfall 3 (the descriptor file is the only carrier; the path is the only thing on a command line); §Pitfall 4 (the existing `diagnostics` callback must never receive the token). |
| PROTO-01 | An agent opts into a conversation through a field on the stdin review request in any mode; requests without it behave exactly as in 2.2 (one-shot, same export versions), and interactive TTY launches are unchanged. | §Architecture Pattern 1 (exact four schema sites + the four `launchAttachedSession` call sites); §Pitfall 1 (`.default(false)` breaks existing `toEqual` assertions — use bare `.optional()`); §Pitfall 2 (three interactive launch paths must not be touched). |
</phase_requirements>

## Summary

This phase adds no new runtime dependency and no new transport. Every mechanism it needs already exists in a slightly different shape: `registerSessionSecurity` already owns one bearer token plus one narrowly-scoped query-token exception for the image route, so widening it to a *two-token classifier* is a change of shape, not of kind. `draft-store.ts` already performs the exact atomic `open(…,'wx',0o600)` → `writeFile` → `fsync` → `rename` → directory-`fsync` sequence the descriptor needs. `createShutdownController` already funnels Finish, cancel, SIGINT/SIGTERM and the fatal-error path through one `closeListener`, which is the single correct removal hook for D-08. `git rev-parse --path-format=absolute --show-toplevel` is already the repository-root authority in `run.ts`, and was verified this session to return the enclosing root from a subdirectory and the *worktree's own* root inside a linked worktree.

Three findings materially shape the plan. **First**, Fastify route-level `onRequest` hooks "are always executed as the **last** hook in their category" `[CITED: node_modules/fastify/docs/Reference/Hooks.md:721-723]` — so a route-scoped auth hook on `/api/agent/*` can never rescue a request the *global* `onRequest` hook already denied at `security.ts:134-136`. The discretion in CONTEXT.md resolves in exactly one direction: the agent-route check must live **inside** `registerSessionSecurity`'s single global hook. **Second**, `launchAttachedSession` (`run.ts:977-1056`) does not currently know the reviewed repository's root — it is held only by each caller (`grounded.repositoryRoot`, `scope.repositoryRoot`, `comparison.repositoryRoot`). The descriptor cannot be written without threading it in, and because `tests/cli/request.test.ts` drives `runOrdinaryAction` with a **fake** `repositoryRoot: '/repo'` and a stubbed app, the descriptor writer must be an *injectable dependency port* on `OrdinaryActionDependencies`, exactly like the existing `revealDraftFile` port. **Third**, the existing `.loopnote/` directory is created by two different subsystems with two different modes — `fs.mkdir(path, { recursive: true })` with **no mode** in `draft-store.ts:42-44` (observed `0755` under this machine's `umask 022`) and `mkdir(component, { mode: 0o700 })` in `export-store.ts:191`. A D-07 permission check that walks up to `.loopnote/` itself would therefore reject on most real repositories; the check must be scoped to `.loopnote/sessions/` and the descriptor file.

Risk is concentrated in regression surface rather than in novel design. Phase 26's `conversationCapable` gate already exists and is already tested (`tests/api/draft.test.ts:347,373`), so "lifting the gate" is purely a wiring task. The real hazards are (a) silently changing the parsed request shape with a Zod `.default()`, which breaks existing structural-equality assertions; (b) appending a stderr line that breaks `tests/cli/request.test.ts:369-376`'s exact `events.slice(1)` sequence assertion; and (c) writing real files under a fake `/repo` root in unit tests.

**Primary recommendation:** Add `conversation: z.boolean().optional()` (no `.default()`) to all four request schemas; thread it as a fourth argument through `launchAttachedSession`'s `createApp` callback alongside a new `repositoryRoot`/`mode` session record; extend `SessionSecurityOptions` with an optional `agentToken` and classify inside the one existing global `onRequest` hook; and implement the descriptor as a new `src/server/session-descriptor.ts` reusing the draft-store write sequence, with removal wired into `createShutdownController`'s `closeListener`.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Parse + validate the `conversation` opt-in | Contracts (`src/contracts/request.ts`) | CLI (`src/cli/request.ts`) | The stdin request is already a Zod-validated contract; `request.ts` only reads/freezes what the schema produced (`request.ts:101-116,145-161`). Validation must not move into `run.ts`. |
| Mint both session secrets | CLI process (`src/cli/run.ts`) | — | The browser token is already minted at `run.ts:1013`, immediately before `createApp`. The agent token is its sibling and must be minted in the same place so neither is derivable from the other and neither crosses a process boundary as an argument. |
| Authenticate every `/api/*` request | API / Backend (`src/server/security.ts`) | — | One global `onRequest` hook is already the sole authenticator (`security.ts:113-139`). Fastify's route-level hooks run *last* in their category, so this tier cannot delegate the decision downward. |
| Decide *which* routes exist for this session | API / Backend (`src/server/routes.ts`) | Capability registry (`src/server/capabilities.ts`) | Routes already register conditionally on capability presence (`routes.ts:142,160,210,229,248`). `/api/agent/session` follows that exact pattern. |
| Persist the session descriptor | Database / Storage (repo-local `.loopnote/`) | CLI process (owns its lifetime) | `.loopnote/` is already the repository-local state root for drafts and exports; the descriptor is one more versioned JSON file under it, with the same atomic-write discipline. |
| Remove the descriptor on every exit path | CLI process (`createShutdownController`) | Discovery module (stale-pid backstop) | `createShutdownController` already funnels Finish, cancel, SIGINT/SIGTERM, and the fatal-error catch through one `closeListener` (`lifecycle.ts:58-95`, `run.ts:997-1007,1047,1051,1054`). SIGKILL/crash cannot be covered there, hence D-08's pid-liveness backstop. |
| Resolve "which session" for a second process | CLI library module (new) | Git (`discoverGitRepository`) | A second, short-lived process has no shared memory with the session; the repository root plus the descriptor directory is the only rendezvous. Git owns the root, per D-12. |

## Standard Stack

### Core

**Zero new dependencies.** Everything below is already installed and pinned exactly.

| Library | Version | Purpose | Why Standard |
|---------|---------|---------|--------------|
| `fastify` | `5.10.0` | Carries `/api/agent/session` on the **same** instance and the **same** `onRequest` hook | `[VERIFIED: package.json dependencies]` — already the only HTTP server; a second listener would bypass the Host/Origin pinning at `security.ts:121-130`. |
| `zod` | `4.4.3` | `conversation` field on four request schemas; descriptor envelope schema | `[VERIFIED: package.json dependencies]` — `strictObject` + `.readonly()` is the established request contract style (`request.ts:64-145`). |
| `node:crypto` `randomBytes` | Node 24 | Second 32-byte agent token, non-secret `sessionId` | `[VERIFIED: src/cli/run.ts:1013-1014]` — `randomBytes(32).toString('base64url')` (browser token) and `randomBytes(16).toString('hex')` (storage scope) are both already in use at the mint site. |
| `node:crypto` `timingSafeEqual` | Node 24 | Constant-time comparison for the agent token | `[VERIFIED: src/server/security.ts:68-74]` — `tokenMatches` already guards length before `timingSafeEqual`; reuse it unchanged for the second token. |
| `node:fs/promises` | Node 24 | Atomic 0600 descriptor write, `lstat` permission/owner check | `[VERIFIED: src/server/draft-store.ts:39-62,164-186]` — the exact `open('wx',0o600)` → `writeFile` → `sync` → `rename` → `syncDirectory` sequence. |
| `process.kill(pid, 0)` | Node 24 | Descriptor liveness probe (D-08) | `[CITED: nodejs.org/docs/latest-v24.x/api/process.html#processkillpid-signal]` — "As a special case, a signal of `0` can be used to test for the existence of a process." Also "Sending signal `0` can be used as a platform independent way to test for the existence of a process." |

### Supporting

| Module | Purpose | When to Use |
|--------|---------|-------------|
| `discoverGitRepository` (`src/git/repository.ts:134-138`) | Resolves the reviewed repository root for discovery (D-12) | In the new discovery module. Already used at `run.ts:675,841,1193,1227`. |
| `createGitRunner` (`src/git/runner.ts`) | The `GitRunner` `discoverGitRepository` requires | Paired with the above; `run.ts:1192` shows the two-line idiom. |
| `RENAME_MAP` (`src/domain/product-identity.ts:100`) | `repoStateDir` = `.loopnote/`, `envPrefix` = `LOOPNOTE_`, `kindPrefix` = `loopnote` | Every literal path/env segment. **Never hardcode `.loopnote` or `LOOPNOTE_`** — see §Project Constraints. |
| `AttachedCompletionCoordinator.status()` (`src/server/attached-completion.ts`) | Source for D-13's `status` field | Returns `{ kind: 'waiting' }` / `{ kind: 'finishing', expectedRevision }` / `{ kind: 'completed', revision }` — see §Pitfall 8 for the required mapping. |

### Alternatives Considered

| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| Two-token check inside the one global `onRequest` hook | Route-scoped `onRequest` on `/api/agent/*` | **Structurally impossible.** Route-level hooks run last in their category `[CITED: node_modules/fastify/docs/Reference/Hooks.md:721-723]`; the global hook at `security.ts:113` would already have called `deny(reply, 401, …)` and sent a response. |
| Descriptor file as the capability carrier | `--token <secret>` CLI argument on `wait`/`reply` | Rejected by Pitfall 4/5 of the milestone research: argv is world-readable via `ps`/`/proc/*/cmdline`. The file *path* is not sensitive; the bytes at it are. |
| `.loopnote/sessions/<sessionId>.json` | `.loopnote/<storageScope>/session.json` (milestone research's original sketch) | CONTEXT.md D-06/D-09 locks the former, and it is strictly better: one flat directory makes "list every live session" (D-11's multi-session error) a single `readdir`, and D-09's requirement that `sessionId` be distinct from `storageScope` is then structural rather than conventional. |
| New top-level `src/session/` module directory | `src/server/` + `src/cli/` | **Must not.** `tsconfig.json` `include` is exactly `src/cli/**/*.ts`, `src/contracts/**/*.ts`, `src/git/**/*.ts`, `src/server/**/*.ts` `[VERIFIED: tsconfig.json:15-20]`. A file outside those four roots is silently not compiled by `npm run build:node`. |

**Installation:** none — no package is added, removed, or upgraded in this phase.

## Package Legitimacy Audit

**Not applicable — this phase installs no external packages.** Every module used is either already in `package.json` `dependencies` (`fastify@5.10.0`, `zod@4.4.3`) `[VERIFIED: package.json]` or a Node 24 built-in (`node:crypto`, `node:fs/promises`, `node:path`, `node:process`).

**Packages removed due to [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** none

## Architecture Patterns

### System Architecture Diagram

```
                       ┌─────────────────────────────────────────────┐
  agent's stdin ──────▶│ readAgentReviewRequest  (src/cli/request.ts)│
  {"conversation":true}│   AgentReviewRequestSchema.safeParse         │
                       │   → freezeRequest                            │
                       └──────────────────┬──────────────────────────┘
                                          │ AgentReviewRequest (+ conversation?)
                                          ▼
                       ┌─────────────────────────────────────────────┐
                       │ runOrdinaryAction  (run.ts:1158)            │
                       │  mode switch → resolves repositoryRoot:      │
                       │   patch       → grounded.repositoryRoot      │
                       │   uncommitted → scope.repositoryRoot         │
                       │   files       → scope.repositoryRoot         │
                       │   revisions   → comparison.repositoryRoot    │
                       └──────────────────┬──────────────────────────┘
                                          │ (deps, session{root,mode,conversation})
                                          ▼
   ┌──────────────────────────────────────────────────────────────────────────┐
   │ launchAttachedSession  (run.ts:977-1056)                                  │
   │                                                                           │
   │  1013 browserToken = randomBytes(32)   ◀── NEW SIBLING: agentToken,       │
   │  1014 storageScope = agent-<hex16>          sessionId (both independent)  │
   │  1015 createApp(browserToken, attachedCompletion, reveal, ▲capabilities)  │
   │  1022 app.listen(127.0.0.1:0)                                             │
   │  1035 bindSessionSecurity({host, origin})                                 │
   │  1039 url = http://…/#token=<browserToken>                                │
   │  1040 output(url)                                                         │
   │  1041 output(browserFallback)        ◀── NEW (conversation only): D-10    │
   │       ▼ NEW: writeSessionDescriptor(...)      session-id line             │
   │  1044 waitForAttachedOutcome(...)                                         │
   │  1047/1051/1054  shutdown.shutdown(...)                                   │
   └───────────────┬───────────────────────────────────┬──────────────────────┘
                   │ closeListener (lifecycle.ts:74)   │ createApp closure
                   ▼                                   ▼
   ┌───────────────────────────────┐   ┌──────────────────────────────────────┐
   │ REMOVE descriptor (D-08)      │   │ createSessionApp / …ExactPatch…      │
   │  Finish │ cancel │ SIGINT     │   │  /…Uncommitted… /…Standalone…        │
   │  SIGTERM │ fatal-error catch  │   │   (app.ts:147,172,200,226)           │
   └───────────────────────────────┘   │   registerSessionSecurity(app, {     │
                   ▲                   │     sessionToken, agentToken? })     │
                   │                   │   createCapabilityRegistry({         │
   ┌───────────────┴───────────────┐   │     conversationCapable? })          │
   │ .loopnote/sessions/<id>.json  │   │   registerSessionRoutes(app, caps)   │
   │   dir 0700 · file 0600        │◀──┤                                      │
   │   {schemaVersion,sessionId,   │ W │   ┌──── ONE global onRequest hook ──┐│
   │    port,agentToken,pid,       │ R │   │ security.ts:113-139             ││
   │    startedAt,mode}            │ I │   │  headers → host/origin pin      ││
   └───────────────┬───────────────┘ T │   │  classify token:                ││
                   │                 E │   │   /api/agent/* → agentToken ONLY││
                   │ read            └───│   else          → browserToken   ││
                   ▼                     │                   (+image query) ││
   ┌─────────────────────────────────┐   │  mismatch → deny(401, generic)   ││
   │ SECOND, SHORT-LIVED PROCESS     │   └──────────────┬──────────────────┘│
   │ (Phase 28 `wait`/`reply` CLI;   │                  ▼                    │
   │  this phase ships the library)  │   ┌───────────────────────────────┐   │
   │                                 │   │ /api/agent/session   (D-13)   │   │
   │ discoverGitRepository(cwd) ─────┼──▶│  {sessionId, mode, status}    │   │
   │ resolve: --session → LOOPNOTE_  │   ├───────────────────────────────┤   │
   │   SESSION → single live one     │   │ /api/session, /api/draft/*,   │   │
   │ reject: perms wider than        │   │ /api/export*, /api/files/*,   │   │
   │   0600/0700 │ foreign owner     │   │ /api/review-completion*, …    │   │
   │ prune:  pid not alive (ESRCH)   │   │  (browser token only)         │   │
   │ GET /api/agent/session  ────────┼──▶└───────────────────────────────┘   │
   │   Authorization: Bearer <agent> │                                        │
   └─────────────────────────────────┘────────────────────────────────────────┘
```

### Recommended Project Structure

```
src/
├── contracts/
│   └── request.ts            # + conversation on 4 strictObjects (MODIFIED)
├── cli/
│   ├── run.ts                # mint agentToken/sessionId, thread root+mode,
│   │                         #   descriptor write/remove hooks (MODIFIED)
│   └── session-discovery.ts  # NEW — D-11 resolution order + D-12 git root
├── server/
│   ├── session-descriptor.ts # NEW — schema, atomic write, perm/owner-checked
│   │                         #   read, remove, liveness probe
│   ├── security.ts           # + optional agentToken, /api/agent/* classifier
│   ├── routes.ts             # + GET /api/agent/session (MODIFIED)
│   ├── capabilities.ts       # + agentSession capability field (MODIFIED)
│   └── app.ts                # pass agentToken through 4 factories (MODIFIED)
tests/
├── api/agent-auth.test.ts         # NEW — token matrix over every route
├── api/session-descriptor.test.ts # NEW — perms, owner, atomicity, staleness
├── cli/session-discovery.test.ts  # NEW — D-11 resolution + D-12 subdirectory
└── cli/request.test.ts            # MODIFIED — stderr sequence, opt-in wiring
```

### Pattern 1: Additive opt-in through four strict schemas, no default

**What:** Add one optional boolean to each of the four `strictObject` request schemas, then thread the parsed value through `runOrdinaryAction`'s four launch paths into the existing `conversationCapable` capability field Phase 26 already created.

**When to use:** Any new top-level stdin request field in this codebase.

**The four schema sites** `[VERIFIED: src/contracts/request.ts:64-76,78-85,110-117,129-136]` — each is a `strictObject` whose current members are quoted verbatim:

```ts
// src/contracts/request.ts:64-76  (ExactPatchRequestSchema)
export const ExactPatchRequestSchema = z
  .strictObject({
    kind: z.literal(`${RENAME_MAP.kindPrefix}.review-request`),
    schemaVersion: z.literal(1),
    mode: z.literal('patch'),
    patch: z
      .strictObject({
        content: ExactPatchContentSchema,
        target: ExactPatchTargetSchema,
      })
      .readonly(),
  })
  .readonly();

// src/contracts/request.ts:78-85  (RevisionRequestSchema)
//   kind, schemaVersion, mode: z.literal('revisions'), revisions: RevisionRangeSchema
// src/contracts/request.ts:110-117 (UncommittedRequestSchema)
//   kind, schemaVersion, mode: z.literal('uncommitted'), uncommitted: UncommittedRequestScopeSchema
// src/contracts/request.ts:129-136 (FilesRequestSchema)
//   kind, schemaVersion, mode: z.literal('files'), files: FilesRequestScopeSchema
```

**The four launch sites** `[VERIFIED: src/cli/run.ts:1187,1221,1250,1260]`, verbatim:

```
1187:      await launchExactPatchSession(grounded, dependencies, support, activeGit);
1221:      await launchUncommittedAgentSession(scope, request.uncommitted.pathspecs, dependencies, support, activeGit);
1250:      await launchStandaloneAgentSession(scope, dependencies, support, activeGit);
1260:    await launchAttachedSession(
```

Each of the first three delegates to `launchAttachedSession` at `run.ts:1064`, `1107`, `1136` respectively `[VERIFIED: src/cli/run.ts:1064,1107,1136]`.

**Recommended threading:** extend the `createApp` callback's signature (`run.ts:981-985`) with a fourth argument rather than adding a parameter to each of the four wrapper functions. The callback already carries exactly the per-session values the four factories need:

```ts
// src/cli/run.ts:977-985 — current signature, verbatim
async function launchAttachedSession(
  dependencies: OrdinaryActionDependencies,
  support: SupportCapability | undefined,
  activeGit: AbortController,
  createApp: (
    sessionToken: string,
    attachedCompletion: AttachedCompletionOptions,
    revealDraftFile: DraftRevealPort,
  ) => Promise<SessionApp>,
): Promise<void>
```

Add a `session: Readonly<{ repositoryRoot: string; mode: AgentReviewRequest['mode']; conversation: boolean }>` parameter and a fourth `conversation: ConversationCapability | undefined` argument to `createApp`, where `ConversationCapability` carries `{ agentToken, sessionId, conversationCapable: true }`. Each of the four wrappers forwards it into the app options object it already builds.

**Why this shape:** `conversationCapable` is already an *optional* capability-registry field that all four registries already forward `[VERIFIED: src/server/capabilities.ts:182,227,559,856,1213,1581]` — verbatim at each of the four registries: `conversationCapable: options.conversationCapable,`. Phase 26 built the plumbing; Phase 27 only has to supply a value.

### Pattern 2: One global hook, two token classes

**What:** `registerSessionSecurity` gains an optional second expected token and a path-based classifier. Exactly one token class is checked per `/api/*` request — the classifier is a total function over the URL, so no request can be checked by both or by neither.

**When to use:** This is the only authentication seam in the codebase; there is no alternative location.

**Current state** `[VERIFIED: src/server/security.ts:44-48,59-66,94-98,132-137]`, verbatim:

```ts
export type SessionSecurityOptions = Readonly<{
  sessionToken: string;
  diagnostics?: (diagnostic: SecurityDiagnostic) => void;
}>;

function isApiRequest(request: FastifyRequest): boolean {
  return request.url === '/api' || request.url.startsWith('/api/') || request.url.startsWith('/api?');
}

// The rendered Markdown preview's relative images (GAP-01, 16-UI-REVIEW) are loaded via a
// literal <img src> tag, which structurally cannot attach an Authorization header. This
// matches only the image content route so no other /api/* path accepts a query-string token.
const IMAGE_ROUTE_PATTERN = /^\/api\/files\/[^/?]+\/image(?:\?.*)?$/u;
```

```ts
    const authorized = hasBearerToken(request, expectedToken)
      || (IMAGE_ROUTE_PATTERN.test(request.url) && hasImageRouteQueryToken(request, expectedToken));
    if (isApiRequest(request) && !authorized) {
      deny(reply, 401, 'token-mismatch');
      return;
    }
```

**Target shape** — mirror `IMAGE_ROUTE_PATTERN`'s comment-and-regex discipline:

```ts
// Agent routes are reachable only with the session's second, narrower capability
// (AGENT-11/AGENT-12). The classifier is total over /api/*: an agent path is checked
// against the agent token and nothing else; every other path is checked against the
// browser token and nothing else. No request is checked twice, and none is skipped.
const AGENT_ROUTE_PATTERN = /^\/api\/agent(?:\/[^?]*)?(?:\?.*)?$/u;
```

```ts
    if (isApiRequest(request)) {
      const agentRoute = AGENT_ROUTE_PATTERN.test(request.url);
      const authorized = agentRoute
        ? expectedAgentToken !== undefined && hasBearerToken(request, expectedAgentToken)
        : hasBearerToken(request, expectedToken)
          || (IMAGE_ROUTE_PATTERN.test(request.url) && hasImageRouteQueryToken(request, expectedToken));
      if (!authorized) {
        deny(reply, 401, 'token-mismatch');
        return;
      }
    }
```

Three properties this shape guarantees, each directly satisfying a locked decision:
- A non-conversation session leaves `expectedAgentToken` `undefined`, so every `/api/agent/*` request is denied **before** route lookup — no 404-vs-401 oracle, and `/api/agent/session` need not even be registered (D-03, D-04).
- The browser token is never compared on an agent path and the agent token is never compared elsewhere, so each is rejected on the other's routes by construction (D-03, AGENT-12).
- `deny()` already emits the single generic `REQUEST_UNAVAILABLE_ERROR` body with a random `correlationId` `[VERIFIED: src/server/security.ts:101-111]` (D-04).

**Why not a route-scoped hook:** `[CITED: node_modules/fastify/docs/Reference/Hooks.md:719-723]` — "You can declare one or more custom lifecycle hooks (onRequest, …) hook(s) that will be **unique** for the route. If you do so, those hooks are always executed as the **last** hook in their category." The global hook at `security.ts:113` therefore runs first and would already have sent a 401.

### Pattern 3: Atomic 0600 descriptor write (reuse, do not reimplement)

**What:** The descriptor write is byte-for-byte the same sequence as `draft-store.ts`'s `commit`.

**Source of truth** `[VERIFIED: src/server/draft-store.ts:166-185]` (inside `commit`, declared at `:165`), verbatim:

```ts
    const bytes = Buffer.from(`${JSON.stringify(ReviewDraftV1Schema.parse(draft))}\n`, 'utf8');
    const temporaryPath = join(directory, `.${key}.${randomUUID()}.tmp`);
    let handle: DraftFileHandle | undefined;
    let renamed = false;
    try {
      await fileSystem.mkdir(directory);
      handle = await fileSystem.open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await fileSystem.rename(temporaryPath, canonicalPath);
      renamed = true;
      try {
        await fileSystem.syncDirectory(dirname(canonicalPath));
      } catch (error) {
        if (!isUnsupportedDirectorySync(error)) {
          throw error;
        }
      }
```

Two deltas the descriptor needs, both verified empirically this session on `darwin 27.2.0` / Node `v24.22.1`:

1. **The directory mode must be explicit.** `draft-store.ts`'s `mkdir` passes no mode `[VERIFIED: src/server/draft-store.ts:42-44]`, verbatim:
   ```ts
     mkdir: async (path) => {
       await fs.mkdir(path, { recursive: true });
     },
   ```
   Measured result of `fs.mkdirSync(p, { recursive: true })` with `umask 022`: `0755`. With `{ recursive: true, mode: 0o700 }`: `0700`. With `{ mode: 0o700 }` (non-recursive, as `export-store.ts:191` uses): `0700`. `[VERIFIED: in-session probe, Node v24.22.1, darwin 27.2.0 — printed `a 755`, `b 700`, `c 700`]`. Use `{ recursive: true, mode: 0o700 }` for `.loopnote/sessions/`.
2. **`open(…, 'wx', 0o600)` already yields `0600`** under the same umask `[VERIFIED: in-session probe — printed `file 600 uid 501 me 501`]`, so the file-mode half needs no change. (`umask 022` masks group/other *write*, not read; `0600` has neither set, so the umask cannot widen or narrow it.)

### Pattern 4: Removal through the one shutdown funnel

**What:** Register descriptor removal inside the `closeListener` that `launchAttachedSession` already passes to `createShutdownController`.

**Current state** `[VERIFIED: src/cli/run.ts:995-1008]`, verbatim:

```ts
  const coordinator = createAttachedCompletionCoordinator();
  let app: SessionApp | undefined;
  const shutdown = createShutdownController({
    signalSource: dependencies.signalSource,
    abortActiveWork: () => {
      coordinator.cancel();
      activeGit.abort();
    },
    closeListener: async () => {
      await app?.close();
    },
    setExitStatus: dependencies.setExitStatus,
```

The `let app: SessionApp | undefined` captured-mutable pattern at line 996 is precisely the pattern the descriptor path should copy: declare `let descriptor: SessionDescriptorHandle | undefined;` beside it, assign after the successful write, and have `closeListener` do `await descriptor?.remove();` alongside `await app?.close();`.

**Why this one hook covers all four of D-08's paths** `[VERIFIED: src/server/lifecycle.ts:44-51,58-95 and src/cli/run.ts:1047,1051,1054]`:

| D-08 path | Reaches `closeListener` via |
|-----------|-----------------------------|
| Finish | `run.ts:1051` `await shutdown.shutdown();` after `coordinator.responseSettled` |
| cancel / delivery failure | `run.ts:1047` `await shutdown.shutdown(1);` |
| SIGINT / SIGTERM | `lifecycle.ts:45-52` signal handlers → `shutdown(130)` / `shutdown(143)` |
| fatal error | `run.ts:1052-1055` `catch { … await shutdown.shutdown(1); }` |

`shutdown()` is idempotent — it memoizes `shutdownPromise` `[VERIFIED: src/server/lifecycle.ts:58-61]` — so removal runs at most once; the remover must still tolerate `ENOENT` for the stale-prune race (see §Pitfall 7).

### Pattern 5: Permission + owner verification on read (D-07)

Use `lstat` (never `stat`) so a symlink substituted for the descriptor is seen as a symlink rather than followed — this is the discipline already applied to the managed export pair `[VERIFIED: src/server/export-store.ts:103-111]`, which checks `!jsonInfo.isFile() || jsonInfo.isSymbolicLink()`. The checks, in order:

| Check | Expression | Rejects |
|-------|-----------|---------|
| Real file | `info.isFile() && !info.isSymbolicLink()` | symlink/FIFO substitution |
| Mode | `(info.mode & 0o777) === 0o600` *(file)*, `=== 0o700` *(dir)* | any group/other bit — D-07's "wider than" |
| Owner | `info.uid === process.getuid?.()` | another user's descriptor |

`process.getuid` is `undefined` on Windows; guard with optional call and treat "no uid concept" as a platform where the mode/owner gate does not apply (CONTEXT.md scopes D-07 to macOS + Linux). The repository already branches on `process.platform` for platform-specific paths `[VERIFIED: src/server/support-store.ts:60-65]`.

### Pattern 6: Liveness probe semantics (D-08)

`[VERIFIED: in-session probe, Node v24.22.1, darwin 27.2.0]` — three cases, with the exact observed output:

| `pid` | Result | Meaning |
|-------|--------|---------|
| `1` (launchd, root-owned) | `THREW EPERM | kill EPERM` | **Alive**, owned by another user |
| own pid | `OK (alive)` | Alive |
| `999999` | `THREW ESRCH | kill ESRCH` | Not alive |

Therefore the probe must be: *not alive* ⟺ the thrown error's `code === 'ESRCH'`. Treating "threw" as "dead" would prune a live session owned by another user (which D-07's owner check already refuses to read anyway, but must not *delete*). Treating EPERM as alive is also the conservative choice — a descriptor you may not probe is not yours to remove.

```ts
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH: no such process → prune. EPERM: it exists but belongs to another
    // user → alive, and not ours to remove (the owner check already refuses it).
    return !hasCode(error, 'ESRCH');
  }
}
```

`[CITED: nodejs.org/docs/latest-v24.x/api/process.html#processkillpid-signal]` — "This method will throw an error if the target `pid` does not exist. As a special case, a signal of `0` can be used to test for the existence of a process."

### Pattern 7: Repository resolution reuse (D-12)

`[VERIFIED: src/git/repository.ts:134-146]`, verbatim:

```ts
export async function discoverGitRepository(
  cwd: string,
  runner: GitRunner,
  signal?: AbortSignal,
): Promise<GitRepository> {
  await requireSupportedGit(cwd, runner, signal);

  let topLevelResult;
  try {
    topLevelResult = await runner.run(
      ['rev-parse', '--path-format=absolute', '--show-toplevel'],
      { cwd, signal },
    );
```

The call idiom in `run.ts` is two lines `[VERIFIED: src/cli/run.ts:1192-1193]`:

```ts
      const runner = createGitRunner();
      const repository = await discoverGitRepository(options.cwd, runner, activeGit.signal);
```

Two behaviours verified this session against a throwaway real Git repository:
- From a nested subdirectory `sub/dir`, `git rev-parse --path-format=absolute --show-toplevel` returned the repository root `…/main-repo` `[VERIFIED: in-session probe — "toplevel from subdir: /private/var/.../main-repo"]`. D-12 holds.
- Inside a **linked worktree**, the same command returned the worktree's own path `…/wt`, not the main repository `[VERIFIED: in-session probe — "toplevel in linked worktree: /private/var/.../wt"; `--git-common-dir` returned `…/main-repo/.git`]`. Consequence for D-11: two sessions in two linked worktrees of the same repository resolve to **different** `.loopnote/` roots and therefore never collide. Genuine multi-session only arises when two concurrent conversation sessions are launched from the *same* worktree.

### Anti-Patterns to Avoid

- **A second Fastify listener for agent routes.** It would not inherit the Host/Origin pinning at `security.ts:121-130` and would open a second loopback port. Register on the same `app`; `registerSessionRoutes` already takes the single instance.
- **Deriving the agent token from the browser token** (hash, HMAC, prefix, truncation). D-03 requires independence; `randomBytes(32)` twice is the whole implementation.
- **Logging the descriptor contents on failure.** The existing `diagnostics` callback is wired straight to stderr in three of the four modes (`run.ts:1077-1079`, `1120-1122`, `1149-1151`) and to a formatted stderr line in the fourth (`run.ts:1271-1273`). Never pass descriptor bytes or the agent token into it (D-05).
- **A `default: break` or non-exhaustive branch in the new status mapping.** Phase 26's D-16 established exhaustive `switch` with a `never` check as the house rule; D-13's three-state `status` mapping must follow it.
- **Walking parent directories to validate permissions.** `.loopnote/` itself is `0755` in any repository where the draft store created it first (§Pitfall 6). Validate `.loopnote/sessions/` and the file only.

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Atomic crash-safe JSON write | `writeFile` + manual rename | `draft-store.ts`'s `commit` sequence (`:164-186`) | It already handles handle-leak on throw, temp cleanup when `renamed === false`, and `EINVAL`/`ENOTSUP`/`EISDIR` from directory `fsync` on filesystems that do not support it (`:68-70`). |
| Constant-time token compare | `===` or `crypto.timingSafeEqual` directly | `tokenMatches` (`security.ts:68-74`) | `timingSafeEqual` **throws** on length mismatch; `tokenMatches` already guards `candidateBuffer.length === expectedToken.length` first. |
| Repository root discovery | `git rev-parse` spawn, or walking up for `.git` | `discoverGitRepository` (`repository.ts:134`) | Already handles bare repositories, unsupported Git versions, abort signals, and the `--path-format=absolute` flag that makes the result usable as a join base. Walking for `.git` breaks on linked worktrees, where `.git` is a *file*. |
| Process liveness | parsing `ps`, reading `/proc` | `process.kill(pid, 0)` | Platform-independent per Node docs; `/proc` does not exist on macOS. |
| Generic denial body | A new error shape for "wrong token class" | `REQUEST_UNAVAILABLE_ERROR` (`security.ts:11-14`) | D-04. A distinct body or status is an oracle telling an attacker which token class a path expects. |
| `.loopnote/` path literal | `join(root, '.loopnote', 'sessions')` | `RENAME_MAP.repoStateDir` | §Project Constraints — the rename audit (Phase 17.1) made every literal a grep-gated violation. The existing idiom is `` const draftsDirectory = `${RENAME_MAP.repoStateDir}drafts` `` (`draft-loader.ts:15`); note `repoStateDir` **already ends in `/`**. |
| Env var name literal | `process.env.LOOPNOTE_SESSION` | `` process.env[`${RENAME_MAP.envPrefix}SESSION`] `` | Same rule; `envPrefix` is `LOOPNOTE_` (trailing underscore included) `[VERIFIED: src/domain/product-identity.ts:71,90]`. |

**Key insight:** every "new" mechanism in this phase has a sibling in the repository that has already survived a security review and a rename audit. The failure mode here is not a missing library — it is writing a second, slightly-different copy of a mechanism that already exists, which then drifts (the `.loopnote/` directory-mode split between `draft-store.ts` and `export-store.ts` is exactly that failure, already in the tree).

## Runtime State Inventory

> Included because this phase **creates** new runtime state outside the repository's tracked tree whose cleanup is a locked requirement (D-08). Not a rename/refactor inventory.

| Category | Items Found | Action Required |
|----------|-------------|------------------|
| Stored data | **New:** `.loopnote/sessions/<sessionId>.json`, one per live conversation session, containing a live capability secret. Gitignored — `.gitignore:1` is `.loopnote/` `[VERIFIED: .gitignore:1]`, so it never reaches source control. | Write on bind (D-06); remove on every shutdown path (D-08); prune stale on discovery. |
| Live service config | None — the Fastify instance is per-process and in-memory; no external service holds session state. Verified: `createSessionApp` and its three siblings construct a fresh `Fastify(...)` per call `[VERIFIED: src/server/app.ts:151-154,177-180,205-208,231-234]`. | None. |
| OS-registered state | **New:** the recorded `pid` is a reference to an OS process, consumed only by the liveness probe. Pid reuse after a SIGKILL could make a stale descriptor look live. | Mitigated by `startedAt` — a reader may additionally refuse a descriptor whose recorded `startedAt` is implausible, but the authoritative test is that `GET /api/agent/session` on the recorded port returns a matching `sessionId` (see §Pitfall 9). No OS registration is created or removed. |
| Secrets/env vars | **New read:** `LOOPNOTE_SESSION` (D-11) is *read* by the discovery module; nothing writes it. **New secret at rest:** the agent token inside the 0600 descriptor. No change to any existing secret. `support-store.ts` state is untouched. | Discovery reads `` process.env[`${RENAME_MAP.envPrefix}SESSION`] ``; no new env var is set by Loopnote. |
| Build artifacts | None — no new build step, no new entry point, no `package.json` change. New files land under `src/cli/` and `src/server/`, both already inside `tsconfig.json` `include` `[VERIFIED: tsconfig.json:15-20]` and therefore already compiled by `npm run build:node`. | None. |

## Common Pitfalls

### Pitfall 1: `z.boolean().default(false)` silently changes the parsed request shape

**What goes wrong:** `expect(parsed).toEqual(patchRequest())` at `tests/cli/request.test.ts:230` compares the parsed request against a literal fixture. With `.default(false)`, every parsed request gains a `conversation: false` key that the fixture lacks. Vitest's `toEqual` ignores `undefined`-valued keys but **not** `false`-valued ones, so this and the sibling assertions fail across the whole `patch`/`revisions` parse-fidelity block.

**Why it happens:** Zod `.default()` materializes the value into the output object; the four request schemas are `strictObject(...).readonly()` whose parsed output is compared structurally in several places.

**How to avoid:** `conversation: z.boolean().optional()` with **no** `.default()`. Read it as `request.conversation === true` at the single consumption point in `runOrdinaryAction`. This also keeps D-01's "absent or `false` → behaviour byte-identical" literally true at the contract level, not just behaviourally.

**Warning signs:** any diff where `tests/cli/request.test.ts`'s parse-fidelity assertions need "updating".

### Pitfall 2: D-10's stderr line breaks an exact-sequence assertion

**What goes wrong:** `tests/cli/request.test.ts:369-376` asserts the complete stderr/event sequence, verbatim:

```ts
    expect(events[0]).toMatch(/^stderr:http:\/\/127\.0\.0\.1:43123\/#token=[A-Za-z0-9_-]{43}$/u);
    expect(events.slice(1)).toEqual([
      'stderr:Open the URL above if the browser did not open. Press Ctrl+C to stop.',
      'open',
      'stdout',
      'shutdown',
      'exit:0',
    ]);
```

Any unconditional extra `output(...)` call in `launchAttachedSession` fails this.

**Why it happens:** `browserFallback` is a module constant (`run.ts:110-111`) and the two `output` calls at `run.ts:1040-1041` are unconditional.

**How to avoid:** gate the new line strictly on `conversation === true`, and add a *separate* test asserting the conversation sequence rather than relaxing the existing one. The existing test's request is a plain `revisions` request with no `conversation` field, so it must keep passing **unchanged** — that is the clean regression proof for D-01.

**Warning signs:** a plan task that edits `events.slice(1)`'s expected array.

### Pitfall 3: Writing the descriptor into a fake repository root during unit tests

**What goes wrong:** `tests/cli/request.test.ts:303` drives the real `runOrdinaryAction` with `comparison.repositoryRoot = '/repo'` `[VERIFIED: tests/cli/request.test.ts:256-257]`, verbatim:

```ts
  const comparison = {
    repositoryRoot: '/repo',
```

and a stubbed app whose `listen` is `vi.fn(async () => {})` and whose `server.address()` returns a literal `{ address: '127.0.0.1', port: 43123 }`. A descriptor writer that touches the real filesystem would attempt `/repo/.loopnote/sessions/…` and fail with `EACCES`/`ENOENT` — and `launchAttachedSession`'s `catch` at `run.ts:1052` swallows *every* throw into `output('Attached review could not be completed.')` plus `shutdown(1)`, so the failure surfaces as an unrelated assertion failure, not as a clear error.

**How to avoid:** make the descriptor writer an injectable port on `OrdinaryActionDependencies` (`run.ts:212-235`), exactly like the existing `revealDraftFile` port at `run.ts:228` and its default-at-use-site idiom at `run.ts:990-994`. Tests then inject a recording fake; production gets the real writer by default.

**Warning signs:** any plan that calls `writeSessionDescriptor` directly inside `launchAttachedSession` without a `dependencies.writeSessionDescriptor ?? …` default.

### Pitfall 4: The agent token leaking through the diagnostics callback or the URL

**What goes wrong:** AGENT-12/D-05 is violated the moment the token reaches stderr. Three live leak routes exist today: the `diagnostics` callback, which three of the four modes wire directly to `output(...)` `[VERIFIED: src/cli/run.ts:1077-1079,1120-1122,1149-1151]`; the URL line at `run.ts:1039`, which already embeds the *browser* token in a fragment; and any `JSON.stringify` of the descriptor in an error path.

**How to avoid:** the agent token exists in exactly two places — the `expectedAgentToken` Buffer inside the security closure, and the bytes inside the 0600 file. D-10's new stderr line carries the **session ID only**. Add an explicit negative test: capture the attached process's full stderr and assert the token string does not occur in it (CONTEXT.md §Specific Ideas already requires this).

**Warning signs:** a descriptor type whose `toString`/`JSON.stringify` is used in any error message.

### Pitfall 5: A route-scoped auth hook that can never fire

**What goes wrong:** Registering `onRequest` in the `/api/agent/session` route options looks like clean separation but is dead code: the global hook denies the request first. The symptom is an agent-token request returning 401 with the generic body, which looks exactly like a correct rejection — the bug is invisible until someone notices the route handler is never reached with a *valid* token either.

**How to avoid:** put the classifier in `registerSessionSecurity` (Pattern 2) and assert in a test that a **valid** agent token reaches the handler and returns 200 with the D-13 body. A test suite that only asserts 401s cannot distinguish a working classifier from a hook that denies everything.

### Pitfall 6: Validating `.loopnote/`'s own permissions

**What goes wrong:** D-07's "wider than 0700" check, if applied to the `.loopnote/` root, rejects nearly every real repository. The root is created by whichever subsystem runs first, with two different modes already in the tree:

```ts
// src/server/draft-store.ts:42-44 — no mode → 0755 under umask 022
  mkdir: async (path) => {
    await fs.mkdir(path, { recursive: true });
  },
```
```ts
// src/server/export-store.ts:191 — explicit 0700
    await mkdir(component, { mode: 0o700 });
```

**How to avoid:** scope D-07 to `.loopnote/sessions/` (created by this phase with `{ recursive: true, mode: 0o700 }`) and the descriptor file. Document that the parent's mode is out of scope and why.

**Warning signs:** a test fixture that pre-creates `.loopnote/` with `0700` — it would pass while production fails.

### Pitfall 7: Removal racing a concurrent stale-prune, and the shutdown-before-write window

**What goes wrong:** two failure shapes.
1. Discovery prunes a descriptor it judged stale at the same moment the owning process shuts down and removes it → `unlink` throws `ENOENT` in one of them.
2. A signal arriving between `app.listen` and the descriptor write. `launchAttachedSession` already guards one such window at `run.ts:1023` (`if (shutdown.isShuttingDown) return;`) but there is no second guard after the write point. If `closeListener` ran before `descriptor` was assigned, the file is orphaned until the next discovery prune.

**How to avoid:** (1) treat `ENOENT` as success in the remover — the postcondition "no descriptor at this path" is satisfied either way. (2) After a successful write, re-check `shutdown.isShuttingDown` and remove immediately if it is already true, mirroring the existing guard's shape.

### Pitfall 8: Mapping `AttachedCompletionStatus` to D-13's three states

**What goes wrong:** D-13 specifies `status: 'active' | 'finishing' | 'ended'`, but the coordinator's own states are `waiting` / `finishing` / `completed` `[VERIFIED: src/server/attached-completion.ts:48-50 and :52-56]` — plus a fourth, *unrepresented* condition: `#terminal` is set (a `deliveryFailed` result from `cancel()`) while `#status` can still read `waiting` `[VERIFIED: src/server/attached-completion.ts:33-38]`, verbatim:

```ts
  cancel(): void {
    if (this.#status.kind === 'completed' || this.#terminal !== undefined) return;
    const result = FinishReviewResultSchema.parse({ kind: 'deliveryFailed' });
    this.#terminal = result;
    this.#resolveDelivery(result);
  }
```

A naive `status().kind === 'completed' ? 'ended' : …` therefore reports `active` for a cancelled session.

**How to avoid:** either expose a terminal flag on the coordinator, or accept that a cancelled session is being torn down and its descriptor removed within the same tick — in which case the agent's next call fails at the transport, not with a misleading `active`. Make the choice explicit in the plan; do not leave the fourth state unconsidered.

### Pitfall 9: Pid reuse making a stale descriptor look live

**What goes wrong:** after `SIGKILL` the descriptor survives; if the OS later reuses that pid, `process.kill(pid, 0)` succeeds and discovery reports a session that is not listening — or worse, points at a port now owned by something else.

**How to avoid:** the pid probe is a cheap **pre**-filter, not the authority. The authority is `GET /api/agent/session` on the recorded port with the recorded agent token returning a matching `sessionId`. A mismatched or unreachable port means "not this session" → prune. This also makes the D-13 route load-bearing rather than a bare proof-of-life, which is worth stating in the plan since Phase 28's `wait`/`reply` will depend on it.

### Pitfall 10: Playwright subprocess flakes already documented in this repository

**What goes wrong:** rediscovering a known race. `.planning/STATE.md` Deferred Items records `tests/e2e/agent-ready-export.spec.ts:1157` failing "only when run as the last test in the full 16-test custody-gated file (likely a stderr-read-vs-exit-flush race in `waitForAttachedRejectionWithoutLoopbackUrl` under cumulative system load)" `[VERIFIED: .planning/STATE.md Deferred Items, row "Stabilise tests/e2e/agent-ready-export.spec.ts:1157"]`.

**How to avoid:** the existing harness already encodes the fix pattern — after observing exit, **re-read** stderr before asserting, because the earlier read may predate the child's final write `[VERIFIED: tests/e2e/agent-ready-export.spec.ts:233-235]`, verbatim:

```ts
    if (running.child.exitCode !== null || running.child.signalCode !== null) {
      // Re-read after observing exit: the read above may predate the child's final stderr write.
      const finalStderr = readFileSync(running.stderrPath, 'utf8');
```

Any new stderr assertion (D-10's session-ID line, D-05's token-absence check) must await exit **separately** from reading stdout/stderr, and re-read after exit. Prefer the non-custody-gated harness (§Validation Architecture) to avoid the packed-artifact lock contention also recorded in STATE.md.

## Code Examples

### Writing the descriptor (adapted from `draft-store.ts:166-185`)

```ts
// src/server/session-descriptor.ts — reuses the draft-store write sequence verbatim
// in shape; only the directory mode and the payload differ.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { RENAME_MAP } from '../domain/product-identity.js';

const sessionsDirectory = `${RENAME_MAP.repoStateDir}sessions`; // ".loopnote/sessions"

export async function writeSessionDescriptor(
  repositoryRoot: string,
  descriptor: SessionDescriptor,
): Promise<string> {
  const directory = join(repositoryRoot, sessionsDirectory);
  const canonicalPath = join(directory, `${descriptor.sessionId}.json`);
  const temporaryPath = join(directory, `.${descriptor.sessionId}.${randomUUID()}.tmp`);
  const bytes = Buffer.from(`${JSON.stringify(SessionDescriptorSchema.parse(descriptor))}\n`, 'utf8');

  // 0700 must be explicit: draft-store.ts:42-44 creates .loopnote/ with no mode
  // (0755 under umask 022), so the parent may already be wider than this child.
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  let handle = await fs.open(temporaryPath, 'wx', 0o600);
  let renamed = false;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined as never;
    await fs.rename(temporaryPath, canonicalPath);
    renamed = true;
    const directoryHandle = await fs.open(dirname(canonicalPath), 'r');
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } finally {
    if (!renamed) await fs.unlink(temporaryPath).catch(() => undefined);
  }
  return canonicalPath;
}
```

> Note: `draft-store.ts:179-185` tolerates `EINVAL`/`ENOTSUP`/`EISDIR` from the directory `fsync` via `isUnsupportedDirectorySync` (`:69-71`). Copy that tolerance; some filesystems reject directory `fsync`.

### Permission- and owner-checked read (D-07)

```ts
export async function readSessionDescriptor(path: string): Promise<SessionDescriptor | undefined> {
  const info = await fs.lstat(path).catch(() => undefined);
  if (info === undefined || !info.isFile() || info.isSymbolicLink()) return undefined;
  if ((info.mode & 0o777) !== 0o600) return undefined;             // D-07: wider than 0600
  const uid = process.getuid?.();
  if (uid !== undefined && info.uid !== uid) return undefined;     // D-07: foreign owner
  const parsed = SessionDescriptorSchema.safeParse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(path))),
  );
  return parsed.success ? parsed.data : undefined;
}
```

> The `new TextDecoder('utf-8', { fatal: true })` idiom is the repository's established strict-UTF-8 decode (`draft-loader.ts:16`, `cli/request.ts:10`).

### Discovery resolution order (D-11 / D-12)

```ts
// src/cli/session-discovery.ts
export type SessionResolution =
  | Readonly<{ kind: 'resolved'; descriptor: SessionDescriptor; path: string }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'ambiguous'; sessions: readonly SessionSummary[] }>;

export async function resolveConversationSession(input: Readonly<{
  cwd: string;
  sessionId?: string;                 // --session <id>  (Phase 28 supplies this)
  env?: NodeJS.ProcessEnv;
}>): Promise<SessionResolution> {
  const runner = createGitRunner();
  const repository = await discoverGitRepository(input.cwd, runner);   // D-12
  const selected =
    input.sessionId
    ?? (input.env ?? process.env)[`${RENAME_MAP.envPrefix}SESSION`];   // LOOPNOTE_SESSION

  const live = await listLiveDescriptors(repository.root);  // reads + prunes stale pids
  if (selected !== undefined) {
    const match = live.find((entry) => entry.descriptor.sessionId === selected);
    return match === undefined ? { kind: 'none' } : { kind: 'resolved', ...match };
  }
  if (live.length === 0) return { kind: 'none' };
  if (live.length > 1) {
    return { kind: 'ambiguous', sessions: live.map(summarize) };       // id, mode, startedAt, pid
  }
  return { kind: 'resolved', ...live[0]! };
}
```

> `SessionResolution` is a discriminated union, not a thrown error, matching the repository's `DraftMutationResult` / `AppendLoopnoteIgnoreResult` style. Phase 28's CLI turns `none`/`ambiguous` into user-facing messages; the message wording is Phase 28's, the resolution is this phase's.

### Route registration (D-13), following `routes.ts`'s conditional-capability idiom

```ts
// src/server/routes.ts — mirrors the shape at routes.ts:160-180 (attachedCompletion)
  if (capabilities.agentSession !== undefined) {
    app.get<{ Querystring: Record<string, never> }>(
      '/api/agent/session',
      { schema: { querystring: EMPTY_QUERY_SCHEMA } },
      async (request, reply) => {
        if (
          Object.keys(request.query).length !== 0
          || request.body !== undefined
          || request.headers['content-length'] !== undefined
          || request.headers['content-type'] !== undefined
        ) {
          return unavailable(reply, 400);
        }
        return AgentSessionResponseSchema.parse(capabilities.agentSession!());
      },
    );
  }
```

> The `Object.keys(request.query).length !== 0 || request.body !== undefined || …` preamble is the verbatim guard already used at `routes.ts:164-171` and `routes.ts:214-220`; copying it keeps the new route's strictness identical to its siblings.

## Route / Token Matrix (AGENT-11 evidence)

Every route registered by `registerSessionRoutes` `[VERIFIED: src/server/routes.ts:137,143,147,153,161,177,211,230,249,266,284,300,326,354,377,393,471,507,525,545,566,585]`. The agent token must be rejected on every row marked *browser*.

| Route | Method | Token class after this phase | AGENT-11 relevance |
|-------|--------|------------------------------|--------------------|
| `/api/session` | GET | browser | — |
| `/api/support/status` · `/start` · `/refresh` | GET/POST | browser | — |
| `/api/review-completion` | GET | browser | Finish status |
| `/api/review-completion/finish` | POST | browser | **Finish — must reject agent** |
| `/api/patch-status` | GET | browser | — |
| `/api/selector-drift` | GET | browser | — |
| `/api/refresh` | POST | browser | — |
| `/api/worktree-status` | GET | browser | — |
| `/api/uncommitted/recover-draft` | POST | browser | — |
| `/api/files/:fileId` · `/content` | GET | browser | — |
| `/api/files/:fileId/image` | GET | browser (+ query-token exception) | **Must reject agent, incl. `?token=`** |
| `/api/draft` | GET | browser | — |
| `/api/draft/mutations` | POST | browser | **create/edit/delete/resolve/reopen/summary — must reject agent** |
| `/api/export` | POST | browser | — |
| `/api/export/gitignore` | GET/POST | browser | — |
| `/api/export/reveal` | POST | browser | — |
| `/api/draft/recovery` | POST | browser | — |
| `/api/draft/reveal` | POST | browser | — |
| **`/api/agent/session`** | **GET** | **agent** | **D-13 proof route — must reject browser** |

Note the image-route exception is a *browser*-token query-string path `[VERIFIED: src/server/security.ts:63-66,85-92]`; the classifier in Pattern 2 keeps it on the browser branch, so `GET /api/files/<id>/image?token=<agentToken>` is denied.

## State of the Art

| Old Approach (pre-27) | Current Approach | When Changed | Impact |
|-----------------------|------------------|--------------|--------|
| One bearer token authorizes every `/api/*` route | Two token classes, partitioned by URL prefix, one global hook | This phase | `SessionSecurityOptions` gains an optional member; non-conversation sessions are byte-identical because `agentToken` is `undefined`. |
| `conversationCapable` always absent → `addReply` always 403 | Set for conversation sessions only | This phase (gate built in Phase 26) | `routes.ts:450-452`'s guard stops firing for opted-in sessions; `tests/api/draft.test.ts:347`'s negative test still passes because it builds an app without the capability. |
| Session reachable only by the stderr URL a human reads | Also reachable by a 0600 descriptor a sibling process reads | This phase | First cross-process capability handoff in the codebase; the URL stays the human path. |

**Deprecated/outdated:** nothing is removed or deprecated by this phase. `.loopnote/<storageScope>/session.json` (the milestone research's original descriptor sketch, `research/SUMMARY.md:77`) is superseded by CONTEXT.md D-06's `.loopnote/sessions/<sessionId>.json`.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | `process.kill(pid, 0)` throwing `EPERM` means "alive, other user" — Node's docs state only that it throws when the pid does not exist, and do not enumerate `EPERM`. The EPERM/ESRCH distinction was observed on darwin 27.2.0 and follows POSIX `kill(2)`, but was not verified on Linux in this session. | §Pattern 6 | A Linux-specific divergence would make the liveness probe prune a live foreign session. Mitigated by the D-07 owner check (a foreign descriptor is unreadable anyway) and by §Pitfall 9's port+sessionId authority. Low. |
| A2 | `umask` on contributors' and CI machines does not set bits that would make `mkdir(…, { mode: 0o700 })` narrower than 0700 (e.g. `umask 077` is fine; `umask 0700` would not be). Measured only this machine's `umask 022`. | §Pattern 3 | A pathological umask would create a directory narrower than 0700 and D-07's exact-equality check would reject the session's own descriptor. Consider `(mode & 0o077) === 0` ("no group/other bits") rather than exact equality — strictly safer and still satisfies D-07's "wider than" wording. |
| A3 | Vitest `toEqual` treats a received `conversation: false` against an expected object lacking the key as unequal (it ignores only `undefined`-valued keys). Not executed this session. | §Pitfall 1 | If `toEqual` were lenient here, `.default(false)` would be harmless — but the recommended `.optional()` is correct either way, so the recommendation does not depend on A3. |
| A4 | D-13's `status: 'ended'` should map from the coordinator's `completed` state, and a `cancel()`-terminal session is acceptable to report as `active` for the sub-tick before its descriptor is removed. CONTEXT.md does not specify the fourth state. | §Pitfall 8 | An agent could observe `active` for an already-cancelled session. Needs a decision in the plan (see Open Question 2). |
| A5 | No existing test asserts the exact *set* of files under `.loopnote/` such that adding `sessions/` would break it. Searched `assertSourceControlUnchanged` / `completePair` usage; `completePair` (`export-store.ts:100-102`) asserts an exact pair only within an *export* directory, not under `.loopnote/` as a whole. | §Validation Architecture | A hidden exact-listing assertion would fail on an unrelated spec. Cheap to confirm by running `tests/package/agent-ready-export-safety.test.ts` during execution. |

## Open Questions

1. **Multi-session disambiguation — the roadmap's research flag, now answerable.**
   - *What we know:* the marketplace skill instructs every runtime to "Start Loopnote from the reviewed repository" and to keep exactly one supervised process alive through the review `[CITED: /Users/alessandro/projects/shipwithai-skills/skills/loopnote/SKILL.md, §5 and §Agent-specific lifecycle]`: Claude Code uses "supported background Bash execution and retain the returned task handle"; Codex uses "the supported PTY-backed execution session… Retain its returned session handle"; OMP uses "`hub` to start a stable named supervised process… Retain that process name"; Pi uses "foreground Bash with no explicit timeout". All four hold a handle to **one** process, and all four later run commands from the same project cwd. Additionally, linked worktrees resolve to distinct roots (§Pattern 7, verified), so parallel-worktree reviews never collide.
   - *What's unclear:* nothing blocking. The one-live-descriptor path is the normal case for all four runtimes; ambiguity arises only when a human launches a second conversation session in the same worktree.
   - *Recommendation:* ship D-11 exactly as locked. The `--session`-flag branch is cheap and is the escape hatch; `LOOPNOTE_SESSION` covers the "agent exports it once at launch" idiom that all four runtimes support. No further external confirmation is needed before planning — **this closes the roadmap's Phase 27 research flag.**

2. **Which `status` does a cancelled-but-not-yet-torn-down session report?** (A4)
   - *What we know:* `AttachedCompletionCoordinator` has a `#terminal` field set by `cancel()` that is not reflected in `status()` (`attached-completion.ts:33-38`).
   - *What's unclear:* whether D-13's `'ended'` is meant to cover it.
   - *Recommendation:* map `completed` → `'ended'`, `finishing` → `'finishing'`, `waiting` → `'active'`, and additionally report `'ended'` when the coordinator is terminal. Expose a `isTerminal()` or widen `status()` — a two-line change in `attached-completion.ts`, and the honest answer.

3. **Exact-equality vs. no-wider-bits for the mode check.** (A2)
   - *Recommendation:* `(info.mode & 0o077) === 0` for both file and directory. It satisfies D-07's literal wording ("wider than 0600/0700") without failing on a stricter-than-expected umask.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| Node.js | Everything; `engines.node` is `>=24` `[VERIFIED: package.json]` | ✓ | v24.22.1 | — |
| `git` CLI | `discoverGitRepository` for D-12 | ✓ | verified by live `git init`/`worktree add`/`rev-parse` probe this session | — |
| `process.getuid` | D-07 owner check | ✓ (POSIX) | returned `501` this session | Windows has no uid; guard with `?.()` and skip the owner gate (D-07 is scoped to macOS + Linux) |
| POSIX file modes | D-06/D-07 | ✓ | `mkdir mode 0700` → `0700`, `open 'wx' 0o600` → `0600` under `umask 022` | Windows ignores modes; the descriptor is still written, the mode gate is skipped |
| `fastify` 5.10.0 | agent route + hook | ✓ | installed | — |
| `zod` 4.4.3 | schemas | ✓ | installed | — |
| Playwright + Chromium | cross-process e2e proof (D-13) | ✓ | configured (`playwright.config.ts`) | the in-process Vitest layer below covers everything except true cross-process discovery |

**Missing dependencies with no fallback:** none.
**Missing dependencies with fallback:** `process.getuid` on Windows only — D-07 is explicitly scoped to macOS + Linux by CONTEXT.md.

## Validation Architecture

> `.planning/config.json` sets `workflow.nyquist_validation: false`. This section is included because the phase assignment explicitly requires a test map per requirement/decision. Treat it as the planner's test contract, not as a Nyquist sampling mandate.

### Test Framework

| Property | Value |
|----------|-------|
| Framework | Vitest (node environment) + Playwright/Chromium `[VERIFIED: vitest.config.ts, playwright.config.ts]` |
| Config files | `vitest.config.ts` (include: `tests/unit`, `tests/git`, `tests/api`, `tests/cli`, `tests/package`), `playwright.config.ts` (`testIgnore: custodyGatedSpecs`), `playwright.runtime-artifact.config.ts` (the four custody-gated specs) |
| Quick run command | `npx vitest run tests/api/agent-auth.test.ts tests/cli/session-discovery.test.ts` |
| API-layer command | `npm run test:api` (= `vitest run tests/api`) |
| Cross-process command | `npm run build:web && npx playwright test tests/e2e/pinned-session.spec.ts` |
| Typecheck gate | `npm run typecheck:tests:node` — new test files under `tests/api`/`tests/cli` are already in `tsconfig.test.json` `include` `[VERIFIED: tsconfig.test.json:11-21]` |

### Requirements & Decisions → Test Map

| ID | Behaviour | Test Type | Automated Command | File |
|----|-----------|-----------|-------------------|------|
| PROTO-01 / D-01 | `conversation: true` accepted on all four modes; absent/`false` parses identically to 2.2 | unit | `npx vitest run tests/cli/request.test.ts` | `tests/cli/request.test.ts` (extend) |
| PROTO-01 / D-01 | Interactive TTY launch unchanged | unit | same | existing `'keeps TTY launch with the injected interactive owner'` (`request.test.ts:275`) must pass **unchanged** |
| PROTO-01 / D-01 | Non-conversation stderr byte-identical | unit | same | existing exact-sequence assertion (`request.test.ts:369-376`) must pass **unchanged** |
| D-02 | Conversation session lifts Phase 26's `addReply` gate; non-conversation still 403 `conversationUnavailable` | api | `npm run test:api` | `tests/api/draft.test.ts` (both existing tests at `:347` and `:373` already pin both sides) |
| D-03 / AGENT-12 | Browser token on `/api/agent/session` → 401 generic body | api | `npx vitest run tests/api/agent-auth.test.ts` | new |
| D-03 / AGENT-11 | Agent token on each browser route → 401 (table-driven over the §Route/Token Matrix, incl. `/api/draft/mutations`, `/api/review-completion/finish`, `/api/files/:id/image?token=`) | api | same | new |
| D-03 | Valid agent token on `/api/agent/session` → **200** with D-13 body (the positive case Pitfall 5 warns about) | api | same | new |
| D-03 | Agent and browser tokens are independent (neither is a prefix/transform of the other) and both are 32 bytes | unit | `npx vitest run tests/cli/request.test.ts` | new assertion at the mint site, mirroring `expect(attached.storageScope).toMatch(/^agent-[0-9a-f]{32}$/u)` (`request.test.ts:348`) |
| D-04 | Every rejection carries `REQUEST_UNAVAILABLE_ERROR` and no token-class hint | api | `npx vitest run tests/api/agent-auth.test.ts` | new (`tests/api/security.test.ts` holds the existing body assertions to copy) |
| D-05 / AGENT-12 | Agent token absent from captured stderr and from the descriptor directory's **file names** | e2e | `npx playwright test tests/e2e/pinned-session.spec.ts` | new |
| D-06 | Descriptor exists at `.loopnote/sessions/<id>.json`; dir mode `0700`, file mode `0600`; parses against the schema; contains every required field | api/unit | `npx vitest run tests/api/session-descriptor.test.ts` | new |
| D-06 | Write is atomic: no `.tmp` residue after success; canonical bytes untouched when the write fails mid-way | unit | same | new (`tests/api/draft-atomicity.test.ts` is the model) |
| D-07 | `chmod 0644` on the file → read refused; `chmod 0755` on `sessions/` → refused; symlink in place of the file → refused | unit | same | new |
| D-07 | A descriptor whose `uid` differs is refused (simulate via an injected `lstat` port) | unit | same | new |
| D-08 | Descriptor removed after Finish; after SIGINT; after the fatal-error path | unit + e2e | `npx vitest run tests/cli/request.test.ts` then the e2e spec | new — the existing SIGINT test harness at `request.test.ts:388+` uses an injected `EventEmitter` `signalSource` |
| D-08 | A descriptor with a dead pid is ignored **and removed** by discovery | unit | `npx vitest run tests/cli/session-discovery.test.ts` | new |
| D-08 | A descriptor with an EPERM pid is treated as alive, not pruned | unit | same | new |
| D-09 | `sessionId` differs from `storageScope`, from the browser token, and from the agent token | unit | `npx vitest run tests/cli/request.test.ts` | new |
| D-10 | Conversation stderr = URL line, fallback line, then exactly one session-ID line containing `wait --session <id>` | unit | same | new (separate test; does not relax the 2.2 sequence assertion) |
| D-11 | `--session` wins over env; env wins over sole-descriptor; zero → `none`; two → `ambiguous` listing id/mode/startedAt/pid for each | unit | `npx vitest run tests/cli/session-discovery.test.ts` | new |
| D-12 | Discovery from a nested subdirectory of the repository resolves the same session | unit | same | new — use `createDirtyGitFixture`'s `nestedCwd` (`tests/helpers/git-fixture.ts`), the same fixture property `startAttachedCli` already uses |
| D-13 | Spawned attached process → descriptor on disk → `GET /api/agent/session` with the descriptor's token → `{sessionId, mode, status}` | e2e | `npm run build:web && npx playwright test tests/e2e/pinned-session.spec.ts` | new |

### Harness Guidance

- **Prefer `tests/e2e/pinned-session.spec.ts` over `tests/e2e/agent-ready-export.spec.ts` for the cross-process proof.** `pinned-session.spec.ts` is **not** in `custodyGatedSpecs` `[VERIFIED: playwright.runtime-artifact.config.ts:4-9]`, it builds and packs in its own `beforeAll` (`:278-300`), and it already spawns the real CLI with a stdin request: `spawn(process.execPath, [executablePath], { … stdio: ['pipe', …] })` followed by `child.stdin?.end(JSON.stringify(request))` `[VERIFIED: tests/e2e/pinned-session.spec.ts:179-197,212-224]`. `agent-ready-export.spec.ts` is custody-gated (needs `pack:runtime-artifact`) **and** carries the documented `:1157` flake.
- **The `startAttachedCli` pattern is still the reference for stdin+stderr plumbing** `[VERIFIED: tests/e2e/agent-ready-export.spec.ts:151-187]` — note the deliberate `EPIPE` tolerance on `child.stdin` and the separate stdout/stderr file descriptors.
- **Await exit separately from reading output, and re-read after exit** (§Pitfall 10).
- **Descriptor-port injection** lets the entire D-06/D-07/D-08 matrix run in-process in Vitest without spawning anything; reserve the spawn test for D-13 and D-05 only.

### Wave 0 Gaps

- [ ] `tests/api/agent-auth.test.ts` — token matrix (D-03, D-04, AGENT-11, AGENT-12). Model on `tests/api/security.test.ts` (same `createSessionApp` + `bindSessionSecurity` + `app.inject()` shape).
- [ ] `tests/api/session-descriptor.test.ts` — D-06, D-07. Model on `tests/api/draft-atomicity.test.ts`.
- [ ] `tests/cli/session-discovery.test.ts` — D-08 (stale prune), D-11, D-12. Needs a real Git fixture (`tests/helpers/git-fixture.ts`).
- [ ] Extensions to `tests/cli/request.test.ts` — D-01, D-05 (mint-site independence), D-09, D-10.
- [ ] One new `tests/e2e/pinned-session.spec.ts` case — D-13 end-to-end, D-05 stderr negative.
- Framework install: **none needed.**

## Security Domain

`workflow.security_enforcement: true`, `security_asvs_level: 1` `[VERIFIED: .planning/config.json]`.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | **yes** | Two independent 32-byte `randomBytes` bearer credentials, constant-time compared via the existing `tokenMatches` (`security.ts:68-74`). No derivation, no reuse, no user-supplied material. |
| V3 Session Management | **yes** | Session lifetime == process lifetime. The descriptor is the only externalization and is removed on every graceful exit (D-08); a stale one is pruned on read. No expiry timer is needed because there is no server-side session store to leak. |
| V4 Access Control | **yes** | URL-prefix partition enforced in one global hook; the agent capability is structurally incapable of reaching any mutating route (§Route/Token Matrix). This is the AGENT-11 control. |
| V5 Input Validation | **yes** | Zod `strictObject` on the request (`conversation`), on the descriptor envelope, and on the D-13 response; the route preamble rejects unexpected query/body/content-type exactly as its siblings do (`routes.ts:164-171`). |
| V6 Cryptography | **yes** | `randomBytes(32)` (CSPRNG) and `timingSafeEqual` only. **No hand-rolled derivation, no hashing of one token into the other.** |
| V12 Files & Resources | **yes** | `lstat` (not `stat`) + `isSymbolicLink()` refusal + explicit `0600`/`0700` modes + atomic `wx` create. Mirrors the existing managed-export-pair discipline (`export-store.ts:103-111`). |

### Known Threat Patterns for this stack

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Capability secret in `argv` → readable via `ps` / `/proc/*/cmdline` | Information Disclosure | Descriptor file carries the secret; only its *path* (or nothing at all — discovery derives the path) ever appears on a command line. D-05. |
| Shared-token privilege escalation (agent acts as developer) | Elevation of Privilege | Two independent tokens, URL-partitioned, verified by the §Route/Token Matrix test table. AGENT-11. |
| DNS rebinding / cross-origin reach into the loopback server | Spoofing | **Unchanged and still load-bearing:** `request.headers.host !== target.expectedHost` → 403, and the Origin check, both at `security.ts:121-130`, apply to agent routes too because they share the one hook. A second listener would have bypassed this. |
| Error-message oracle distinguishing token classes | Information Disclosure | One `deny()` helper, one `REQUEST_UNAVAILABLE_ERROR` body, one random `correlationId` (`security.ts:101-111`). D-04. |
| Symlink / TOCTOU substitution of the descriptor | Tampering | `lstat` + `isSymbolicLink()` refusal before read; `open(…, 'wx')` refuses to clobber on write; owner + mode gate. D-07. |
| Stale descriptor pointing at a reused pid / foreign port | Spoofing | pid probe is a pre-filter only; the authority is a matching `sessionId` from `GET /api/agent/session` on the recorded port. §Pitfall 9. |
| Secret at rest readable by other local users | Information Disclosure | `0700` directory + `0600` file, both explicitly set (never inherited), and both re-verified on read. D-06/D-07. |
| Descriptor committed to the repository | Information Disclosure | `.gitignore:1` is `.loopnote/` `[VERIFIED: .gitignore:1]`, and `inspectLoopnoteIgnore`/`appendLoopnoteIgnoreRule` already surface a missing rule to the developer (`gitignore-capability.ts:8`). No new control needed; a test asserting the descriptor path is ignored is cheap insurance. |

## Project Constraints (from `.claude/CLAUDE.md`)

The repository has no `AGENTS.md`; `config.json` points `claude_md_path` at `./.claude/CLAUDE.md` `[VERIFIED: .planning/config.json]`. Binding directives for this phase:

- **Runtime:** Node.js 24 LTS, TypeScript end to end `[CITED: .claude/CLAUDE.md:13]`. `engines.node` is `>=24`.
- **Server:** "Fastify bound only to `127.0.0.1` on an ephemeral port — … no LAN service is exposed" `[CITED: .claude/CLAUDE.md:16]`. **One listener; the agent route shares it.**
- **Contracts:** "Zod schemas shared by API, draft persistence, and export generation — incompatible or corrupt data fails explicitly" `[CITED: .claude/CLAUDE.md:18]`. The descriptor must have a Zod envelope and fail loudly, not coerce.
- **Persistence:** "Versioned JSON files in a gitignored repository-local `.loopnote/` directory — no database" `[CITED: .claude/CLAUDE.md:19]`. The descriptor carries `schemaVersion` (D-06 already requires it).
- **Testing:** "Vitest for Git, diff, persistence, and export contracts; Playwright for the browser review flow" `[CITED: .claude/CLAUDE.md:21]` — matches §Validation Architecture's split.
- **Git semantics:** "Invoke the installed Git CLI as the source of truth" `[CITED: .claude/CLAUDE.md:14]` — D-12 must use `discoverGitRepository`, never a `.git` directory walk.
- **Identity literals:** every product-name-derived string comes from `RENAME_MAP` (`src/domain/product-identity.ts`), never a literal. The file's own comment is explicit `[VERIFIED: src/domain/product-identity.ts:96-99]`: "Every later plan in this phase imports this constant — not process.env, not a config file — so no form of the new name is re-derived or hardcoded independently." `.planning/STATE.md` records a full-tree `grep -rliE cumpa` reconciliation as a standing audit (`17.1-22`).
- **Module location:** new source files must live under `src/cli/`, `src/contracts/`, `src/git/`, or `src/server/` or they are not compiled `[VERIFIED: tsconfig.json:15-20]`.

## Sources

### Primary (HIGH confidence)

Read directly in this repository this session, at the Phase-26 tip (`cc8bbe7` lineage):
- `src/server/security.ts` (whole file) — hook, token compare, image-route exception, deny/diagnostics.
- `src/cli/run.ts:212-235, 270-345, 656-800, 822-945, 977-1300, 1470-1510` — dependency ports, three interactive launch paths, `launchAttachedSession`, four agent launch paths, Commander entry.
- `src/server/draft-store.ts:1-200` — atomic write, `nodeFileSystem`, failure union.
- `src/server/draft-loader.ts:1-40, 100-180` — `.loopnote/drafts` path derivation, `assertAttachedStorageScope`, strict UTF-8 decode.
- `src/server/export-store.ts:100-230` — managed-root creation at `0700`, `lstat`/symlink discipline, directory-identity re-verification.
- `src/server/app.ts:119-250` — four app factories, `registerSessionSecurity` call sites.
- `src/server/capabilities.ts:170-240, 545-575, 845-865, 1200-1220, 1570-1590` — `CapabilityRegistryOptions.conversationCapable`, four registry return sites.
- `src/server/routes.ts:135-250, 420-520` + full `/api` route inventory — conditional registration idiom, Phase 26 `conversationUnavailable` gate.
- `src/server/lifecycle.ts`, `src/server/attached-completion.ts` (whole files) — shutdown funnel, coordinator state machine.
- `src/contracts/request.ts:60-147`, `src/cli/request.ts` (whole file) — four request schemas, parse/freeze path.
- `src/git/repository.ts:134-164`, `src/domain/product-identity.ts` (whole file), `src/server/gitignore-capability.ts:1-60`, `src/server/support-store.ts:60-85`.
- `tests/cli/request.test.ts:225-400`, `tests/api/draft.test.ts:60-130, 340-400`, `tests/api/security.test.ts:1-60`, `tests/e2e/agent-ready-export.spec.ts:120-270`, `tests/e2e/pinned-session.spec.ts:40-300`, `tests/helpers/acceptance-runtime.ts`.
- `package.json`, `tsconfig.json`, `tsconfig.test.json`, `vitest.config.ts`, `playwright.config.ts`, `playwright.runtime-artifact.config.ts`, `.gitignore`, `.planning/config.json`.
- `.planning/REQUIREMENTS.md`, `.planning/ROADMAP.md` (Phase 27/28), `.planning/STATE.md` (Deferred Items), `.planning/research/SUMMARY.md`, `.planning/phases/26-reply-data-model-draft-mutation/26-CONTEXT.md`.
- `node_modules/fastify/docs/Reference/Hooks.md:714-727` — route-level hook ordering (vendored copy of the official Fastify 5.10.0 docs).

In-session empirical probes (Node v24.22.1, darwin 27.2.0, `umask 022`):
- `process.kill` on pids `1` / self / `999999` → `EPERM` / alive / `ESRCH`.
- `fs.mkdirSync` with/without `mode`, `fs.openSync(…, 'wx', 0o600)` → `0755` / `0700` / `0700` / `0600`, uid `501`.
- Throwaway `git init` + nested subdirectory + `git worktree add` → `rev-parse --path-format=absolute --show-toplevel` behaviour in both locations.

### Secondary (MEDIUM confidence)
- [Node.js v24 `process` API](https://nodejs.org/docs/latest-v24.x/api/process.html#processkillpid-signal) — fetched 2026-12-02; `process.kill(pid, 0)` existence-test semantics, and "Sending signal `0` can be used as a platform independent way to test for the existence of a process."
- `/Users/alessandro/projects/shipwithai-skills/skills/loopnote/SKILL.md` §5 and §Agent-specific lifecycle — how each of the four runtimes launches and supervises Loopnote; used only to close Open Question 1.

### Tertiary (LOW confidence)
- None. No claim in this document rests on a web search or on training memory alone; every `[ASSUMED]` item is enumerated in the Assumptions Log with its specific unverified edge.

## Metadata

**Confidence breakdown:**
- Standard stack: **HIGH** — zero new dependencies; every module cited by file and line from the installed tree.
- Architecture: **HIGH** — the hook-ordering constraint that decides CONTEXT.md's one open discretion is cited from the vendored Fastify 5.10.0 docs; all four launch sites and all four capability registries were read directly.
- Pitfalls: **HIGH** — eight of ten are grounded in verbatim quotes from existing tests or source; Pitfall 10 is grounded in this repository's own recorded post-mortem.
- Permission/liveness semantics: **HIGH for darwin** (measured this session), **MEDIUM for Linux** (A1, A2).

**Research date:** 2026-12-02
**Valid until:** 2027-01-01 (30 days — the stack is pinned exactly and no claim depends on an upstream release)
