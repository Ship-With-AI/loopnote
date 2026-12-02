---
phase: 27-agent-capability-session-discovery
plan: 01
subsystem: server-auth
tags: [fastify, zod, agent-capability, bearer-auth, session-security]
provides:
  - second independent agentToken on SessionSecurityOptions, checked only against /api/agent/*
  - AGENT_ROUTE_PATTERN total classifier inside the single global onRequest hook
  - GET /api/agent/session proof route (sessionId, mode, status) gated on the agentSession capability
  - AttachedCompletionCoordinator.isTerminal() exposing the cancelled/terminal state
  - conversation: z.boolean().optional() on all four stdin request schemas (schemaVersion still 1)
  - table-driven route/token matrix proving the agent credential is inert outside /api/agent/*
affects: [27-02, 27-03, 27-04]
actuals:
  tokens: 4649
  tasks: 3
  commits: 3
tech-stack:
  added: []
  patterns:
    - "total two-class URL-prefix classifier inside one onRequest hook (no second Fastify listener, no route-scoped auth hook)"
    - "capability-gated route registration (if capabilities.agentSession !== undefined) mirroring the /api/review-completion pattern"
    - "exhaustive switch with never-typed default for coordinator status -> agent-session status mapping (Phase 26 D-16)"
key-files:
  created:
    - tests/api/agent-session.test.ts
    - tests/api/agent-auth.test.ts
  modified:
    - src/contracts/api.ts
    - src/contracts/request.ts
    - src/server/app.ts
    - src/server/attached-completion.ts
    - src/server/capabilities.ts
    - src/server/routes.ts
    - src/server/security.ts
    - tests/unit/agent-request.test.ts
key-decisions:
  - "AGENT_ROUTE_PATTERN = /^\\/api\\/agent(?:\\/[^?]*)?(?:\\?.*)?$/u — matches /api/agent and everything below it, optional query string; total over /api/* alongside the existing browser-token branch."
  - "Status mapping (constructed directly in Task 1/3 tests; plan 03 builds the production closure in run.ts): isTerminal() -> 'ended'; else waiting->'active', finishing->'finishing', completed->'ended'."
  - "agentSession capability signature plans 02-04 must match: readonly agentSession?: () => AgentSessionResponse; synchronous, no args, forwarded verbatim through CapabilityRegistryOptions -> CapabilityRegistry at all four registry construction sites."
duration: ~55min
completed: 2026-12-02
status: complete
---

# Phase 27 Plan 01: Agent Capability & Session Proof Route Summary

**A second, independent 32-byte-class bearer token is now checked by the same global `onRequest` hook as the browser token, totally partitioned by URL prefix — the agent token reaches exactly `/api/agent/session` and nowhere else, proven by enumeration over every registered route.**

## Performance
- **Duration:** ~55min
- **Tasks:** 3/3 completed
- **Files modified:** 7 production files, 1 extended test file, 2 new test files

## Accomplishments
- `SessionSecurityOptions.agentToken` (optional) plus `AGENT_ROUTE_PATTERN` make the `onRequest` hook's classifier total over `/api/*`: agent paths check only the agent token (bearer only, no query-string exception), everything else checks only the browser token exactly as before. No agent token configured → agent routes deny with 401 (not 404), so an unregistered route is not a 404-vs-401 oracle.
- `AgentSessionResponseSchema` (`sessionId`, `mode`, `status`) and `GET /api/agent/session` ship behind the new `capabilities.agentSession` option, registered with the same no-query/no-body/no-content-type preamble as `/api/review-completion`.
- `AttachedCompletionCoordinator.isTerminal()` surfaces the cancelled-but-not-completed terminal state that `status()` alone hides, resolving 27-RESEARCH.md Pitfall 8 / Open Question 2 — a cancelled session now reports `'ended'`, not a stale `'active'`.
- `conversation: z.boolean().optional()` added as a sibling of `kind`/`schemaVersion`/`mode` on all four stdin request `strictObject` schemas; `schemaVersion` stays `z.literal(1)`; an omitted key leaves no `conversation` property on the parsed object (verified with `'conversation' in parsed`), preserving D-01's byte-identity promise. `tests/cli/request.test.ts` required zero edits.
- `tests/api/agent-auth.test.ts` enumerates every browser route (22 rows: `/api/session`, `/api/support/*`, `/api/review-completion[/finish]`, `/api/patch-status`, `/api/selector-drift`, `/api/refresh`, `/api/worktree-status`, `/api/uncommitted/recover-draft`, `/api/files/:id[/content|/image]`, `/api/draft[/mutations|/recovery|/reveal]`, `/api/export[/gitignore|/reveal]`) denying the agent token with the identical generic body, plus the two `/api/agent/session?token=` query-string rows, the full `addComment/editComment/deleteComment/resolveComment/reopenComment/setSummary` denial set with an unchanged-revision proof, a Finish-denial-leaves-coordinator-`waiting` proof, and the explicit D-04 no-oracle pairing (agent-on-browser-route vs. browser-on-agent-route rejections are byte-identical).

## Task Commits
1. **Task 1: End-to-end agent capability — one token class per request, one proof route** - `da4f87b`
2. **Task 2: conversation opt-in on all four stdin request schemas** - `96fd19e`
3. **Task 3: Route/token matrix — the agent credential cannot act as the developer** - `eed895f`

## Files Created/Modified
- `src/contracts/api.ts` — `AgentSessionResponseSchema` (strictObject: `sessionId`, `mode`, `status`) + inferred `AgentSessionResponse` type.
- `src/contracts/request.ts` — `conversation: z.boolean().optional()` on `ExactPatchRequestSchema`, `RevisionRequestSchema`, `UncommittedRequestSchema`, `FilesRequestSchema`.
- `src/server/app.ts` — `agentToken?: string` on `CreateSessionAppOptions`; no call-site change needed, confirmed `registerSessionSecurity(app, options)` already forwards the whole options object.
- `src/server/attached-completion.ts` — public `isTerminal(): boolean`.
- `src/server/capabilities.ts` — `agentSession?: () => AgentSessionResponse` on `CapabilityRegistryOptions` and `CapabilityRegistry`; forwarded at all four registry construction sites (`createCapabilityRegistry`, `createExactPatchCapabilityRegistry`, `createUncommittedCapabilityRegistry`, `createStandaloneCapabilityRegistry`).
- `src/server/routes.ts` — `GET /api/agent/session`, registered inside `if (capabilities.agentSession !== undefined)`, copying the `/api/review-completion` no-query/no-body/no-content-type guard verbatim.
- `src/server/security.ts` — `agentToken?` on `SessionSecurityOptions`; `expectedAgentToken` buffer; `AGENT_ROUTE_PATTERN`; restructured the `onRequest` hook's `authorized` computation into an agent-route branch (bearer-only against `expectedAgentToken`) and the unchanged browser-route branch (bearer or image-route query token against `expectedToken`).
- `tests/unit/agent-request.test.ts` — new `describe('AgentReviewRequestSchema - conversation opt-in (D-01)')`: per-mode `conversation: true` acceptance, `conversation: false` round-trip, omitted-key-leaves-no-key assertion, string/number rejection, `schemaVersion: 2` still rejected.
- `tests/api/agent-session.test.ts` (new) — the Task 1 tracer's behavior suite: 200 for the agent token with the exact D-13 body, 401 for the browser token, 401 with no `agentToken` configured, `'ended'` after `cancel()`, `'finishing'` mid-`finish()`, `'ended'` after a successful `finish()`, and the agent token denied on `/api/draft/mutations`.
- `tests/api/agent-auth.test.ts` (new) — the Task 3 route/token matrix described in Accomplishments.

## Decisions & Deviations
None — plan executed exactly as written. `tests/cli/request.test.ts` and `tests/api/security.test.ts` passed unedited, confirming the D-01 regression proof and the unchanged single-token behavior when `agentToken` is absent.

## Self-Check: PASSED
- `src/contracts/api.ts` — FOUND (AgentSessionResponseSchema present)
- `src/server/attached-completion.ts` — FOUND (isTerminal present)
- `src/server/security.ts` — FOUND (AGENT_ROUTE_PATTERN present)
- `src/server/capabilities.ts` — FOUND (agentSession forwarded at 4 sites)
- `src/server/routes.ts` — FOUND (GET /api/agent/session registered)
- `src/contracts/request.ts` — FOUND (conversation on all 4 schemas)
- `tests/api/agent-session.test.ts` — FOUND
- `tests/api/agent-auth.test.ts` — FOUND
- `da4f87b` — FOUND (ancestor of HEAD)
- `96fd19e` — FOUND (ancestor of HEAD)
- `eed895f` — FOUND (ancestor of HEAD)

## Next Phase Readiness
Plan 02 (CLI token minting + session descriptor) can rely on: the exact `agentSession` capability signature (`() => AgentSessionResponse`, synchronous); `SessionSecurityOptions.agentToken` and `CreateSessionAppOptions.agentToken` already threading through every `create*SessionApp` factory; `AttachedCompletionCoordinator.isTerminal()` for the descriptor-removal / status-reporting logic; and the `conversation` field now parsing on stdin so `run.ts` can gate attached-session wiring on it.
