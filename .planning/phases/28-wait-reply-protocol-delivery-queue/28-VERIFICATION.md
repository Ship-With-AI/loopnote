---
phase: 28-wait-reply-protocol-delivery-queue
verified: 2026-12-03T09:30:00Z
status: passed
score: 5/5 must-haves verified
covered_files:
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-01-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-01-SUMMARY.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-02-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-02-SUMMARY.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-03-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-03-SUMMARY.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-04-PLAN.md"
  - ".planning/phases/28-wait-reply-protocol-delivery-queue/28-04-SUMMARY.md"
  - "README.md"
  - "docs/usage.md"
  - "src/cli/agent-commands.ts"
  - "src/cli/agent-conversation-client.ts"
  - "src/cli/run.ts"
  - "src/cli/stdout-writer.ts"
  - "src/contracts/api.ts"
  - "src/server/anchor-excerpt.ts"
  - "src/server/app.ts"
  - "src/server/capabilities.ts"
  - "src/server/conversation.ts"
  - "src/server/routes.ts"
  - "tests/api/agent-reply.test.ts"
  - "tests/api/agent-wait.test.ts"
  - "tests/api/conversation-excerpt.test.ts"
  - "tests/api/conversation-liveness.test.ts"
  - "tests/cli/agent-commands.test.ts"
  - "tests/cli/agent-subcommands.test.ts"
  - "tests/e2e/agent-wait-reply.spec.ts"
  - "tests/unit/conversation-log.test.ts"
covered_digest: "v4:sha256:4112294ead059720eaaaaceb33111b6b3a6ac30136b7aa57d6eefcb33d1d5166"
behavior_unverified: 0
overrides_applied: 0
re_verification:
  previous_status: passed
  previous_score: 5/5 must-haves verified
  gaps_closed: []
  gaps_remaining: []
  regressions: []
---

# Phase 28: Wait/Reply Protocol & Delivery Queue Verification Report

**Phase Goal:** A running conversation session delivers every new comment and reply to a polling agent process within a caller-bound timeout, accepts the agent's answers, and ends the conversation cleanly at Finish.
**Verified:** 2026-12-03T09:30:00Z
**Status:** passed
**Re-verification:** Yes — milestone close; later phases (29, 30) touched 4 files this phase's prior verification covered (`verification.status` flagged `stale`)

## Re-verification Scope (milestone close)

`query verification.status` flagged `src/contracts/api.ts`, `src/server/capabilities.ts`, `src/server/conversation.ts`, `src/server/routes.ts` as changed since the last `28-VERIFICATION.md` commit (`23e4d96`). `git log 23e4d96..HEAD -- <those 4 files>` names exactly three later-phase commits:

- `2050bc22` feat(29-01): conversation session capability and cheap revision probe
- `4dde758d` feat(30-01): wire V7 range Finish behind conversation opt-in
- `968b54ec` feat(30-04): every attached Finish agrees with itself about the version

Read the full diff (`git diff 23e4d96..HEAD -- <those 4 files>`) end to end. All of it is additive, consumed by Phase 29/30, and layers on top of Phase 28's existing surface without touching it:

- **`src/contracts/api.ts`**: new `ConversationRevisionProbeResponseSchema`, new `SessionConversationCapabilitySchema`, and an optional `conversation` field added to the three session-response schemas (Phase 29's cheap polling flag). `AgentWaitResponseSchema`, `AgentReplyResultSchema`, `ConversationLivenessSchema` — Phase 28's own schemas — are untouched in this diff.
- **`src/server/conversation.ts`**: `LogEntry` gained a `messageId` field (reply id for `reply` events, comment id otherwise); `RecordAcceptedInput` gained an optional `replyId`; a new `deliveryProjection()` method was added to the coordinator and its return type, computing `{ lastCheckedAt, receivedMessageIds }` for Phase 30's export. **No existing field, branch, or exported function was removed or narrowed** — `recordAccepted`'s append condition (`kind !== undefined && commentId !== undefined && advanced`), `wait()`'s cursor/admission/pre-abort logic, `reply()`'s bounded-CAS loop, and `endAllWaiters()` are byte-identical to the version re-verified at `23e4d96` (confirmed: the diff touches only the `recordAccepted`/`reply` lines that thread the new optional `replyId` through to the new `messageId` field, plus the new `deliveryProjection` function and its registration in the returned object).
- **`src/server/capabilities.ts`**: each of the 4 `create*CapabilityRegistry` functions now reports `conversation: { enabled: true }` in its session response when `conversationCapable` is set, and the Finish/export-build branch now calls `conversation.deliveryProjection()` to build a V7 export when conversation is capable (else falls back to the pre-existing V2/V3/V5/V6 builder, unchanged). This is Phase 30 consuming the new `deliveryProjection()` surface — it does not alter `createConversationCoordinator`'s construction (still `{ draftStore, hydrateThreads, isTerminal }` at all 4 sites) or `readAnchorSide`/`createThreadHydrator`.
- **`src/server/routes.ts`**: a new browser-token `GET /api/conversation/revision` route (Phase 29's cheap poll, gated the same way as the existing liveness route) and `replyId` now threaded into the `recordAccepted` call at the browser mutation site. `GET /api/agent/wait`, `POST /api/agent/reply`, and `GET /api/conversation/liveness` — the three routes Phase 28 shipped — are present verbatim; no route signature, guard, or response mapping changed.

**Conclusion: none of Phase 28's must-haves are weakened.** The additions give Phase 29/30 new read surface (`deliveryProjection`, the revision probe, the `conversation` capability flag) built *on top of* the coordinator's existing recordAccepted/wait/reply/endAllWaiters/liveness contract; nothing in that contract was edited to accommodate them beyond the additive `messageId`/`replyId` threading, which does not change any already-verified behavior (event-kind derivation, cursor arithmetic, admission cap, CAS retry, terminal gate).

## Must-Haves / Success Criteria Re-Checked Against Current HEAD

| # | Truth (ROADMAP SC) | Still holds? | Evidence at current HEAD |
|---|---|---|---|
| 1 | `wait` returns every comment/reply since a cursor with full thread + excerpt | ✓ Yes | `render()`, `readAnchorSide`/`buildAnchorExcerpt` chain unchanged in the diff; `tests/api/agent-wait.test.ts`, `tests/api/conversation-excerpt.test.ts` pass at HEAD |
| 2 | `idle` on timeout with unchanged cursor; at-least-once, no duplicates | ✓ Yes | `wait()` body unchanged in the diff (only the unrelated `recordAccepted`/`reply` lines touched); `tests/unit/conversation-log.test.ts` cursor/admission-cap tests pass at HEAD |
| 3 | `reply <thread>` posts from stdin/file, reports accepted reply | ✓ Yes | `reply()`'s CAS loop unchanged except the additive `replyId` passthrough to `recordAccepted`; `tests/api/agent-reply.test.ts`, `tests/cli/agent-commands.test.ts` pass at HEAD |
| 4 | Automatic session location; ambiguous listing + explicit selection | ✓ Yes | `src/cli/agent-commands.ts`, `src/cli/run.ts` untouched by this diff (not in the moved-files list); `tests/cli/agent-subcommands.test.ts` passes at HEAD |
| 5 | Finish ends in-flight wait/reply cleanly; exactly one export | ✓ Yes | `endAllWaiters()` unchanged; `src/server/app.ts`'s 4 `preClose` hooks untouched (not in the moved-files list) |

**Score:** 5/5 — unchanged from the prior verification.

## Behavioral Spot-Checks (this session — vitest only, per orchestrator instruction; no build/Playwright, dist/ owned by the milestone-close run)

| Check | Command | Result | Status |
|-------|---------|--------|--------|
| All 7 phase-28 pinning test files at current HEAD | `npx vitest run tests/api/agent-wait.test.ts tests/api/conversation-excerpt.test.ts tests/cli/agent-commands.test.ts tests/unit/conversation-log.test.ts tests/api/agent-reply.test.ts tests/api/conversation-liveness.test.ts tests/cli/agent-subcommands.test.ts` | 7 files, 101 tests, all passed | ✓ PASS |

(101 vs. the 97 at initial verification reflects the admission-cap/pre-abort tests added by the `603d346` fix already covered in the prior re-verification; no test was removed or weakened by the Phase 29/30 diff.)

### Anti-Patterns Found

None in the diff. The 156-line Phase 29/30 diff to these 4 files contains no `TBD`/`FIXME`/`XXX`/`TODO`/`HACK`/`PLACEHOLDER` and removes no test.

### Human Verification Required

N/A — same infrastructure/protocol rationale as prior verifications; nothing in this diff introduces a new Phase-28-owned behavior-dependent truth.

### Gaps Summary

None. All 5 ROADMAP success criteria, all 17 CONTEXT.md decisions, and the admission-cap/pre-abort fixes from the prior re-verification still hold verbatim at current HEAD. The 4 flagged files changed only to add Phase 29/30 surface (`deliveryProjection`, the revision probe, the `conversation` capability flag, V7 export wiring) layered on top of Phase 28's unmodified coordinator/route contract.

---

_Verified: 2026-12-03T09:30:00Z (re-verification, milestone close)_
_Verifier: Verify28 (gsd-verifier)_
