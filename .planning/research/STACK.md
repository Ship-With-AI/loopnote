
# Technology Stack

**Project:** Loopnote — v2.3 Code Conversations
**Researched:** 2026-12-02
**Confidence:** HIGH for everything grounded in direct file reads (cited `path:line`); MEDIUM for the one external claim (Commander's default-command/subcommand interaction), cited to a primary GitHub source.

**Headline recommendation: add zero new runtime dependencies.** Every mechanism v2.3 needs — loopback transport, capability-secret storage, blocking "wait", and Commander subcommands — is already present in the codebase in a different shape. The milestone is schema/contract and routing work on top of the existing stack, not a stack change.

## Existing stack (unchanged)

| Area | Choice | Notes |
|------|--------|-------|
| Runtime | Node.js `>=24` LTS, ESM, TypeScript (native `tsc` 7.0.2 + TS6 shim for `vue-tsc`) | `package.json` engines/devDependencies; unchanged by this milestone. |
| CLI | Commander `15.0.0` + `@inquirer/search` `4.2.1` | One root `Command` in `src/cli/run.ts:1455-1511`; variadic `[paths...]` argument, flag options, no subcommands yet. |
| Server | Fastify `5.10.0` + `@fastify/static` `9.3.0`, bound to `127.0.0.1` on an ephemeral port | `src/server/app.ts`; one Fastify instance per launched session, closed on Finish/shutdown. |
| UI | Vue `3.5.39` + Vite `8.1.4` + Monaco `0.55.1` | `src/web/App.vue`, `src/web/components/`; workbench shell from v2.1, unchanged by this milestone's scope. |
| Contracts | Zod `4.4.3`, shared schemas in `src/contracts/{api,draft,request}.ts` | `CURRENT_DRAFT_SCHEMA_VERSION = 1` (`draft.ts:153`); exports versioned V1–V6 (`draft.ts:314-648`). |
| Persistence | Versioned JSON, atomic temp-write + `fsync` + `rename`, mode `0o600`, in gitignored repo-local `.loopnote/` | `src/server/draft-store.ts:160-178`; directory is `join(repositoryRoot, RENAME_MAP.repoStateDir, 'drafts')` (`draft-store.ts:398`), where `repoStateDir` is `` `.${slug}/` `` (`src/domain/product-identity.ts:86`). No database. |
| Tests | Vitest `4.1.10` (+ Fastify `inject()`), Playwright `1.61.1` | `package.json` scripts `test:unit`/`test:api`/`test:browser`. |

## What v2.3 actually needs

### 1. Discovery + auth for a separate `loopnote wait` / `loopnote reply` process

**Decision (locked):** loopback-only, authenticated by a session capability.

**Recommendation: loopback HTTP to the existing Fastify server, with the capability secret in a `0600` file under the existing `.loopnote/` session scope — not a Unix domain socket, not a new file-mailbox protocol.**

Why this, concretely, from what's already there:

- The running session is already one Fastify instance bound to `127.0.0.1` on an ephemeral port, authenticated by a 32-byte random bearer token checked in `registerSessionSecurity` (`src/server/security.ts:94-174`): host must equal the bound loopback authority, `Origin` (if present) must match, and every `/api/*` request needs `Authorization: Bearer <token>` or (image route only) a matching query token (`security.ts:121-137`). `bind()` refuses anything that isn't a `127.0.0.1:<port>` authority (`security.ts:164-169`). A second CLI process talking to this same server over HTTP reuses every one of these checks unchanged — no new auth code path, no new attack surface beyond "a second local process holds the token."
- Today that token and port exist only in the launching process's memory and are surfaced to the human as one line on stderr: `` `http://${authority}/#token=${token}` `` (`src/cli/run.ts:1039-1040`, repeated at `:336`, `:769`, `:916`). The browser extracts the token from the URL fragment (never sent over the wire to the server) and the terminal's own `r`-refresh keypress handler reuses the same token straight from closure scope to call `fetch(`http://${authority}/api/refresh`, { headers: { Authorization: \`Bearer ${token}\` } })` (`run.ts:605-607`) — i.e. "plain `fetch()` + Bearer header" is already the exact in-process pattern; `wait`/`reply` need only the same call from a *different* process, which means the token has to be discoverable from disk, not just stderr.
- The draft store already writes exactly this kind of secret-bearing, session-scoped file today: atomic temp-write → `fsync` → `rename`, opened `wx` at mode `0o600` (`draft-store.ts:160-178`), inside `.loopnote/<repo>/...`, keyed by a `storageScope` string the attached-session launch already mints per session (`` `agent-${randomBytes(16).toString('hex')}` ``, `run.ts:1014`). **Recommendation: extend this exact mechanism** — write a capability file (e.g. `.loopnote/<storageScope>/session.json` with `{ port, token, pid, startedAt }`) at the same point the token and port are already known (`run.ts:1034-1039`, mirrored at the three other launch sites), using the same `DraftFileSystem`/mode-`0o600`/atomic-rename helpers `draft-store.ts` already exports, and delete it on shutdown (`lifecycle.ts`'s `closeListener` already runs `app?.close()` — add the file removal there). No env var, because `wait`/`reply` run as new CLI invocations with a fresh environment, not children of the original process, so there is nothing to inherit. No stderr-handshake parsing, because stderr is a transient stream a later `loopnote wait` invocation never saw.
- **Discovery for `wait <?>`/`reply <thread>`:** these commands need to find *which* session file to read when run from the repository they were launched in. Simplest option consistent with "no new dependency, no new data model": resolve the repository root the same way `run.ts` already does (`discoverGitRepository`), then look at `.loopnote/` for session directories whose `session.json` is still live (process still running — `pid` field + an `ESRCH`-on-`kill(pid,0)` liveness check, no new dependency, `node:process`/`node:child_process` already imported). If exactly one live session exists for that repo, use it; if more than one, require/accept an explicit session id (surfaced on the original launch's stderr line next to the URL) as a disambiguator. This stays inside the existing repo-scoped, gitignored `.loopnote/` directory — no new persistence technology.

Rejected: a Unix domain socket would need a second listener (`node:net.createServer({ path: ... })`) alongside the Fastify HTTP listener for no functional gain — Fastify already is the loopback-only, authenticated channel, and `wait`/`reply` are infrequent, latency-insensitive CLI calls, not a high-throughput local IPC case that would justify bypassing HTTP. A pure file-mailbox (agent writes a reply file, server polls a directory) would need to invent its own atomicity/ordering/liveness protocol from scratch; HTTP against the already-running, already-authenticated server gives that for free.

### 2. "Wait" semantics: long-poll over the existing loopback HTTP server, not SSE, not WebSocket

**Server side (`loopnote wait`):** reuse the blocking-promise pattern that already ships for Finish. `AttachedCompletionCoordinator.finish()` holds a response open on a `Promise.withResolvers()` pair until a terminal result exists (`src/server/attached-completion.ts:52-91`), and the route built on it does not reply until that promise settles (`src/server/routes.ts:173-203`, `186-189`). **Recommendation:** a parallel `ConversationWaitCoordinator` with the same shape — a `GET /api/conversation/wait?afterRevision=<n>` (or similar) handler that `await`s a promise resolved by the draft-mutation path whenever a new comment/reply lands at a revision greater than `afterRevision`, with a server-side timeout (e.g. 25–30s) after which it returns "no new activity yet" so the CLI process can simply call it again — exactly the same client-side retry loop the CLI's `wait` subcommand would run, and exactly the same one-request-at-a-time blocking primitive the codebase has already tested in production under `/api/review-completion/finish`.

Rejected alternatives, with the actual tradeoff:
- **WebSocket** needs a new dependency (`@fastify/websocket`, not currently installed — `package.json` dependencies confirmed above) for a CLI usage pattern (`wait` → get exactly one event → exit) that is a single request/response, not a persistent duplex stream. A socket that's opened, used for one message, and torn down is strictly more moving parts than one held-open HTTP GET.
- **SSE** (`text/event-stream` via `reply.raw`) needs no new dependency but also no existing precedent anywhere in this codebase, and a continuous event stream is the wrong shape for a CLI command that blocks once and exits — the long-poll GET already matches `wait`'s actual call/return contract with code the project already has proof against.

**Browser side (pushing the agent's reply into the open page live):** the web app has zero push transport today — every "live-ish" update is a recursive `setInterval`/`setTimeout` poll: support status (`src/web/App.vue:1305-1325`, backoff-array poll then 30s `setInterval`), patch status (`App.vue:1379`, 30s), worktree-indicator (`App.vue:1411`, 30s), and a configurable-interval variant in `src/web/model/selector-drift-state.ts:21,51`. There is no `EventSource`/`WebSocket` import anywhere in `src/web/` (confirmed by grep). **Recommendation:** extend the *same* convention — a short-interval poll (a few seconds, not 30s, since "immediate" per-comment delivery is a locked decision) against a lightweight `GET /api/conversation/status`-style endpoint that returns the current revision, falling back to the existing `createSessionClient` (`src/web/api/client.ts`) fetch-plus-Bearer-token plumbing already used for every other endpoint. Do not add `EventSource`/SSE or a WebSocket client to the browser bundle for this: it would be the only streaming transport in an otherwise entirely request/response app, for a requirement ("immediate," i.e. no human-triggered send step — not "sub-second") that a short poll already satisfies within this project's own established idiom.

### 3. Commander subcommand wiring alongside the existing stdin/TTY dispatch

**Current state, precisely:** `run()` builds exactly one `Command` with `.option(...)` flags and one variadic `.argument('[paths...]')`, then one `.action(...)` that dispatches internally — standalone-file paths, uncommitted flags, packaged launch options, or (the fallback) `runOrdinaryAction`, which itself branches on `process.stdin.isTTY` between the interactive `runCli` and the agent-stdin `readAgentReviewRequest` path (`src/cli/run.ts:1158-1165`, `:1444-1511`). There are no `.command(...)` subcommands registered anywhere today.

**Recommendation:** add `wait` and `reply <thread>` as ordinary Commander subcommands on the same root `Command` instance — `.command('wait').action(...)` and `.command('reply <thread>').action(...)` — each with its own small action that does the capability-file lookup from §1 and the long-poll/POST from §2, entirely separate from the `runOrdinaryAction`/`runCli` dispatch (they never touch stdin or spawn a server; they only call out to one already running). This needs no new CLI dependency — Commander 15 already supports attaching an `.action()` handler to a `.command()` on the same program object alongside a root-level action/arguments ([Commander Readme, "Commands"](https://github.com/tj/commander.js/blob/v15.0.0/Readme.md)).

**One real, narrow risk to flag, not a reason to add a library:** Commander has a long-standing, still-open-pattern limitation where a program with *both* a root action that consumes free-form positional arguments *and* named subcommands can have the subcommand name "steal" a literal positional argument that happens to match it — tracked upstream as ["Default subcommand not possible in example"](https://github.com/tj/commander.js/issues/469) (tj/commander.js#469). Concretely here: `loopnote wait` or `loopnote reply` as typed by a human would, after this change, always route to the new subcommands rather than ever being treated as `loopnote <path-argument>` for a file literally named `wait` or `reply`. That's an acceptable, narrow collision (two reserved words out of an unbounded path-argument space) and is exactly the kind of thing to verify with one Playwright/CLI test (`loopnote <existing-file-named-wait>` still opens standalone review) rather than something to re-architect the CLI parser around.

### 4. New dependency verdict

**None needed — for any of the above.**

| Need | Already in the codebase, with no new package | Rejected alternative |
|------|-----------------------------------------------|------------------------|
| Outbound HTTP call from `wait`/`reply` to the running server | Global `fetch()` (Node 24 built-in), already used identically at `run.ts:605-607` with `Authorization: Bearer` | `undici`, `node-fetch`, `axios` as explicit dependencies |
| Capability-secret storage | `.loopnote/` atomic `0o600` JSON file, exact pattern in `draft-store.ts:160-178` | A secrets/keytar library, an env var (no parent process to inherit from), a new config format |
| Blocking "wait until new data" on the server | `Promise.withResolvers()` + held-open route, exact pattern in `attached-completion.ts`/`routes.ts:173-203` | `@fastify/websocket`, SSE helper packages |
| CLI subcommands | Commander `.command()` on the existing `Command` instance | A second CLI framework, `yargs` migration |
| Reply/thread data model | New Zod schema additions inside `src/contracts/draft.ts`/`api.ts` (schema/version work, not a dependency) | A separate conversation-storage library or embedded DB |

### What NOT to add

| Avoid | Why |
|-------|-----|
| `@fastify/websocket` / `ws` | Solves a persistent-duplex-stream problem `wait` (one request, one event, exit) doesn't have; the existing long-poll primitive already covers it. |
| `EventSource`/SSE on the browser side | Zero existing precedent in `src/web/`; every live-ish update there is a poll; a streaming transport for "immediate per-comment delivery" is solving a latency problem ("immediate" ≠ "sub-second") the existing short-interval-poll idiom already solves without adding a new client transport. |
| A Unix domain socket for `wait`/`reply` | Fastify is already the loopback-only authenticated channel; a second listener duplicates the auth/host/origin checks in `security.ts` for no functional gain over calling the same HTTP server. |
| An env var for the capability secret | `wait`/`reply` are fresh CLI invocations, not children of the launching process — there is no parent to inherit an env var from; the `.loopnote/` file is the only thing both processes can actually see. |
| A new CLI framework / Commander major-version bump | Commander 15 already supports `.command()` alongside a root action; the only real issue (tj/commander.js#469-style name collision) is a two-reserved-word edge case, not a framework limitation worth migrating away from. |
| SQLite / an embedded database for conversations | Replies are small, append-only, per-session structured data — exactly what the existing versioned-JSON-with-atomic-rename draft format already handles; a database would be new infrastructure for a milestone that is additive within the current persistence model (locked decision: additive within 2.x). |

## Contract/schema surface this milestone touches (not a stack change, but what the stack additions above feed)

- `src/contracts/draft.ts`: `DraftCommentSchema` currently has only `open`/`resolved` states with no reply/author field (`draft.ts:131-151`), and `DraftMutationSchema` has no `addReply`-shaped variant (`draft.ts:650-659`) — both need additive Zod union members, not new libraries.
- `CURRENT_DRAFT_SCHEMA_VERSION = 1` (`draft.ts:153`) needs a bump for the reply-capable draft schema named in the milestone decisions.
- `ReviewExportV6Schema` is the latest export version (`draft.ts:629-648`); the milestone's "export V7 carries full conversations" is one more `ReviewExportV<n>Schema` added the same way V2–V6 were each added before it — same Zod pattern, same file.

## Sources

- `src/server/security.ts:94-174` (session auth, loopback-only bind, bearer-token/host/origin checks) — read directly.
- `src/cli/run.ts:605-620, 977-1056, 1158-1165, 1444-1511` (existing `fetch`+Bearer precedent, token/URL minting and stderr output, TTY/stdin dispatch, Commander root command) — read directly.
- `src/server/draft-store.ts:142-178, 393-424` (atomic `0o600` JSON persistence pattern, `.loopnote/` directory construction) — read directly.
- `src/domain/product-identity.ts:85-90` (`repoStateDir` = `` `.${slug}/` ``) — read directly.
- `src/server/attached-completion.ts`, `src/server/routes.ts:156-204` (`Promise.withResolvers`-based long-poll precedent for Finish) — read directly.
- `src/web/App.vue:1305-1411`, `src/web/model/selector-drift-state.ts:21,51` (existing `setInterval`/backoff poll idioms; no SSE/WebSocket anywhere in `src/web/`) — read + grepped directly.
- `src/contracts/draft.ts:131-659` (comment/mutation/export schema versions, no existing reply concept) — read directly.
- `package.json` (installed dependency/devDependency versions; confirms no `ws`/`@fastify/websocket`/socket library present) — read directly.
- [commander.js Readme, `v15.0.0`](https://github.com/tj/commander.js/blob/v15.0.0/Readme.md) — `.command()`/`.addCommand()` usage.
- [tj/commander.js#469, "Default subcommand not possible in example"](https://github.com/tj/commander.js/issues/469) — the root-action/subcommand positional-argument collision risk.

---
*Stack research for: Loopnote v2.3 Code Conversations — CLI-subcommand agent conversation loop over the existing local stack*
*Researched: 2026-12-02*
