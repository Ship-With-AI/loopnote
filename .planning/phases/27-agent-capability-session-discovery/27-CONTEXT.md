# Phase 27: Agent Capability & Session Discovery - Context

**Gathered:** 2026-12-02
**Status:** Ready for planning

<domain>
## Phase Boundary

An agent can launch a conversation-capable session through the stdin request, and a second, short-lived process can find that session and authenticate to it with a narrowly scoped agent credential that can never act as the developer. This phase delivers the request opt-in, the agent credential and `/api/agent/*` auth boundary, the 0600 session descriptor, session discovery logic, and a minimal `GET /api/agent/session` route proving the path end to end.

Not in this phase: `loopnote wait` / `loopnote reply` subcommands and the delivery queue (Phase 28), browser UI (29), export V7 and skill (30). Requirements: AGENT-11, AGENT-12, PROTO-01.

</domain>

<decisions>
## Implementation Decisions

### Request opt-in
- **D-01:** Top-level `"conversation": true` is accepted on every stdin mode (revisions, patch, uncommitted, files); `schemaVersion` stays `1`. Absent or `false` → behaviour byte-identical to 2.2 (one-shot Finish, same export version, same stderr). Interactive TTY launches unchanged. (2.2 CLIs reject the field via `strictObject` — the skill handles that in Phase 30, SKL-07.)
- **D-02:** The opt-in flag travels from the parsed request through the attached session's capability wiring so later phases (developer `addReply` route from Phase 26, wait/reply in 28, V7 selection in 30) can gate on it. Phase 26's developer `addReply` gate is lifted here for conversation sessions only.

### Agent credential
- **D-03:** Each conversation session mints a second, independent 32-byte random agent token (never derived from the browser token). The agent token is accepted ONLY on `/api/agent/*`; the browser token is rejected there; the agent token is rejected on every non-agent route (incl. `/api/draft/*`, summary, Finish, image routes). Both share the same Fastify instance and the existing Host/Origin pinning — no second listener.
- **D-04:** Rejections reuse the existing generic `REQUEST_UNAVAILABLE_ERROR` body and status codes (no oracle distinguishing "wrong token type").
- **D-05:** The agent token never appears in process arguments, URLs, stderr, diagnostics, or logs (AGENT-12). Tests assert it is absent from captured stderr and from the descriptor's directory listing names.

### Session descriptor
- **D-06:** On bind, write `.loopnote/sessions/<sessionId>.json` in the reviewed repository's managed `.loopnote/` root: `{ schemaVersion, sessionId, port, agentToken, pid, startedAt, mode }`. Directory mode 0700, file mode 0600, atomic temp-write + fsync + rename using the draft-store helpers.
- **D-07:** Readers refuse a descriptor whose file/dir permissions are wider than 0600/0700 or whose owner differs from the current user.
- **D-08:** The descriptor is removed on Finish, cancel, signal shutdown, and fatal error. Descriptors whose pid is not alive are ignored and removed on discovery.
- **D-09:** `sessionId` is a non-secret random identifier, distinct from the storage scope and from both tokens.

### stderr
- **D-10:** In conversation sessions, after the existing URL line, print one additional line containing the session ID and the hint `loopnote wait --session <id>`. Non-conversation sessions print exactly what 2.2 prints.

### Discovery (research flag: multi-session)
- **D-11:** Resolution order: `--session <id>` flag → `LOOPNOTE_SESSION` env var → the single live descriptor for the current repository. Zero live sessions → "no conversation session" error; more than one without selection → error listing each session's id, mode, start time and pid. Implemented as a library module with tests here; the CLI subcommands that call it ship in Phase 28.
- **D-12:** Repository resolution for discovery uses the same Git root logic `run.ts` already uses, so running from a subdirectory finds the session.

### Proof route
- **D-13:** `GET /api/agent/session` (agent token only) returns `{ sessionId, mode, status: 'active'|'finishing'|'ended' }`, tested end to end (spawned attached process → descriptor → HTTP call). No `loopnote sessions` command in v2.3.

### Claude's Discretion
- Exact descriptor field names beyond those listed; where the agent-route auth check lives (sibling check inside `registerSessionSecurity` vs route-scoped hook), as long as D-03/D-04 hold and every `/api/*` request is checked by exactly one token class.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `registerSessionSecurity` (`src/server/security.ts:94-174`): Host/Origin pinning, bearer check, `tokenMatches` constant-time compare, generic deny body.
- Atomic 0600 write helpers in `src/server/draft-store.ts` (~160-178).
- `launchAttachedSession` (`src/cli/run.ts:977-1056`): mints token + `storageScope`, binds security, prints URL, owns shutdown controller (`createShutdownController`) — hook descriptor write/removal here.
- `AttachedCompletionCoordinator` (`src/server/attached-completion.ts`) for session status (active/finishing/completed).

### Established Patterns
- Strict Zod request schemas (`src/contracts/request.ts`) with discriminated `mode`; `strictObject` everywhere.
- Capability objects threaded through `createApp` (`src/server/app.ts:142`, `src/server/capabilities.ts:186,382`) with optional `attachedCompletion` fields.

### Integration Points
- `src/contracts/request.ts` (four request schemas), `src/cli/request.ts` (stdin parse), `src/cli/run.ts` (attached launches for each mode: ~1068, 1111, 1140, 1264), `src/server/app.ts`, `src/server/routes.ts`, `src/server/security.ts`, `src/server/capabilities.ts`.

</code_context>

<specifics>
## Specific Ideas

- Research `.planning/research/SUMMARY.md` Resolved Conflicts 1 (separate agent capability) and 2 (descriptor primary); Pitfalls 4–7 (secret in argv/logs, shared-token escalation, second listener).
- Tests: browser token on agent route → 401; agent token on `/api/draft/mutations`, summary, Finish → 401; descriptor perms 0600/0700; tampered perms refused; descriptor removed on Finish and SIGINT; stale-pid descriptor cleaned; multi-session error lists sessions; non-conversation request leaves stderr and export byte-identical to 2.2.

</specifics>

<deferred>
## Deferred Ideas

- `loopnote sessions` listing command.
- Descriptor in the skill's private temp dir.
- AGENT-14 attach to interactive sessions.

</deferred>

---

*Phase: 27-agent-capability-session-discovery*
*Context gathered: 2026-12-02*
