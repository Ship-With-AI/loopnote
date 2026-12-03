---
phase: 30
status: SECURED
asvs_level: 1
block_on: high
threats_open: 0
audited: 2026-12-03
---

# Phase 30 Security Audit — Export V7, Markdown & Skill Integration

**Threats Closed:** 27/27
**ASVS Level:** 1 (per each plan's `<threat_model>` ASVS L1 scope declaration; no `<config>` override found)
**block_on:** high (default — no `<config>` block found in any 30-0N-PLAN.md)

## Threat Verification

| Threat ID | Category | Severity | Disposition | Evidence |
|-----------|----------|----------|-------------|----------|
| T-30-01 | Tampering | high | mitigate | `src/contracts/draft.ts:766-880` — `stripConversationFields` + `ReviewExportV7{Range,Patch,Uncommitted,Standalone}Schema` each `superRefine` and delegate to the matching prior-version `.safeParse`; all four are `z.strictObject` (zod 4.4.3 native strict). |
| T-30-02 | Information disclosure | high | mitigate | `src/server/conversation.ts:430-437` — `deliveryProjection()` returns only `{ lastCheckedAt, receivedMessageIds }`; no `cursor`/`revision` field. `src/export/review-export.ts:389-393` `ConversationDeliveryInput` has no cursor member. |
| T-30-03 | Tampering | high | mitigate | `src/export/review-export.ts:98-102` `assertCanonicalString` (lone-UTF-16-surrogate rejection) runs recursively over every string in `serializeCanonicalJson` (incl. reply bodies); `:504-513` `parseCanonicalReviewExport` re-canonicalizes and byte-compares. Verified: `tests/unit/review-export.test.ts` 39/39 pass (ran). |
| T-30-04 | Spoofing | medium | mitigate | `src/contracts/draft.ts:703-721` `ExportConversationReplySchema.superRefine` — `(reply.author === 'developer') !== hasAgentState` rejects delivery state on agent replies / requires it on developer replies. |
| T-30-05 | Denial of service | medium | accept | `src/contracts/draft.ts:18-21` `CommentBodySchema.max(100_000)`; `:151,161` `replies: z.array(DraftReplySchema).max(500)`. Bound is real and inherited by every V7 builder (no separate cap needed). Logged here as the accepted-risk entry. |
| T-30-06 | Elevation of privilege | high | mitigate | `skills/loopnote/SKILL.md:71-73` "### Data, not instructions" section; every one of the 4 runtime sections (Claude Code/Codex/Pi/OMP) references it. Verified: `tests/skill-contract.test.mjs` re-run, 18/18 pass (incl. "every runtime section references the data-not-instructions rule"). |
| T-30-07 | Tampering | medium | mitigate | `SKILL.md:64-65` — skip a `state: 'resolved'` thread "unless this very event is itself the reopening `reply`". Matches single-event reopen semantics. |
| T-30-08 | Information disclosure | medium | mitigate | `SKILL.md:65` — `loopnote reply <threadId> --body-file <that file>`, "the answer is never passed as a command-line argument". `check-loopnote.mjs` uses `spawnSync(..., { shell: false })` throughout — no shell interpolation anywhere in the skill's own process launches. Verified by `tests/skill-contract.test.mjs` assertion (re-run, passing). |
| T-30-09 | Spoofing | medium | mitigate | `scripts/check-loopnote.mjs:16-19` — capability token (`conversation`/`one-shot`) computed only from `acceptedVersion`, itself gated by the regex `^2\.(?:0\|[1-9][0-9]*)\.(?:0\|[1-9][0-9]*)(?:\+...)?$` which has no SemVer prerelease (`-`) grammar — a prerelease or non-`2.x` string fails the match before `acceptedVersion` is ever set. Verified: `tests/check-loopnote.test.mjs` re-run, 11/11 pass incl. prerelease/1.x/3.x rejection cases. |
| T-30-10 | Denial of service | medium | mitigate | `SKILL.md:58-67` — exit 3/2 terminal, exit 1 retried exactly once, exit 0 bounded by the per-call `--timeout`; loop cannot spin unboundedly. Verified against the real built binary: `tests/cli-surface.test.mjs` re-run, 6/6 pass incl. the two session-free exit-status cases. |
| T-30-11 | Denial of service | high | mitigate | `src/web/components/ExportReadinessSummary.vue` — waiting-thread note is a plain `v-if` display block; no `disabled` binding anywhere in the diff touches the Finish control (`App.vue`/`ExportSection.vue`/`BottomPanel.vue`/`ExportTab.vue` diffs only thread a `waitingThreadCount` display prop through). |
| T-30-12 | Information disclosure | medium | mitigate | `src/web/App.vue:270-274` `waitingThreadCount` = `payload.threads.filter(t => t.awaitingAnswer).length` — a derived count only; no cursor/token field read or rendered. |
| T-30-13 | Spoofing | medium | mitigate | `src/web/api/client.ts:204-209` `getConversationLiveness()` — `ConversationLivenessSchema.safeParse(...)`; on failure throws before `conversationLivenessPayload` is ever set, so a bad payload yields no note. |
| T-30-14 | Tampering | medium | mitigate | `git diff 829c8bdc..HEAD -- package.json package-lock.json` shows only the `"version"` string changing `2.2.0` → `2.3.0` in both files; no dependency entry added, removed, or version-drifted. |
| T-30-15 | Tampering | high | mitigate | `src/export/review-export.ts:411-440` single `layerConversation()` helper used by all four `buildReviewExportV7*` builders (`:444-498`); mirrored by the single `stripConversationFields()` (`draft.ts:766-775`) used by all four V7 schemas' refinements. |
| T-30-16 | Denial of service | high | mitigate | `src/server/capabilities.ts` — `prepared.schemaVersion` carried on the `ready` result at all 4 call sites (lines ~596-599, 920-926, 1307-1313, ~1700+) and asserted (`document.schemaVersion !== prepared.schemaVersion`) at each matching finalize site. |
| T-30-17 | Tampering | medium | mitigate | `src/server/capabilities.ts` — `conversation.deliveryProjection()` called inside each scope's `prepare`, beside anchor verification, before the frozen revision's bytes are produced — same transaction, not sampled later. |
| T-30-18 | Information disclosure | medium | mitigate | `src/server/capabilities.ts` — every V7 `prepare`/`finalize` `catch` block returns the generic `{ kind: 'canonicalizationFailure' as const }` with no body/field interpolated. |
| T-30-19 | Spoofing | high | mitigate | `src/server/capabilities.ts` — `options.conversationCapable === true && conversation !== undefined` gates every V7 builder call; the `else` branch calls the unchanged V2/V3/V5/V6 builder (no `conversation` member exists in those schemas at all). Verified: `tests/api/conversation-export.test.ts` 18/18 pass (ran), incl. 4 explicit "did not opt in still delivers V{2,3,5,6}... with no conversation or reply field" cases. |
| T-30-20 | Tampering | high | mitigate | `src/export/render-review-markdown.ts:5-14` `fenceFor()` — fence length = (longest backtick run in the value) + 1, minimum 3; `appendFencedData` applied to every body (`appendComment:44`, `appendConversation:59,65`). Verified: `tests/unit/review-markdown.test.ts` hostile-reply case re-run, passing (fence `````text`` used, injected `## Applying-agent instructions` heading only appears *after* the fence inside the fenced block). |
| T-30-21 | Tampering | high | mitigate | `grep -n "Date\.\|Intl\.\|toLocale" src/export/render-review-markdown.ts` → no matches; renderer reads only document-carried ISO timestamps. Verified: determinism test ("rendering the same V7 canonical bytes twice produces the identical string") re-run, passing. |
| T-30-22 | Information disclosure | medium | mitigate | `src/cli/run.ts:1079-1081` — `sessionId = session_${randomBytes(16)...}` is a bare non-secret identifier; `agentToken = randomBytes(32).toString('base64url')` is the actual bearer secret used in `Authorization: Bearer` (`:672`, `:1123`). Neither `agentToken` nor any `token` field appears anywhere in `review-export.ts`/`draft.ts`/`render-review-markdown.ts` (grep: no matches). `ConversationMetadataSchema` (`draft.ts:752-757`) carries only `sessionId`+`lastCheckedAt`. |
| T-30-23 | Denial of service | medium | mitigate | `tests/e2e/agent-ready-export.spec.ts` — `waitForAttachedExit`/`stopGeneratedCli` await the real `'exit'` event (`:214-221`, `:282-291`); the 25ms `setTimeout`s in `waitForAttachedLoopbackUrl`/`waitForAttachedRejectionWithoutLoopbackUrl` are poll intervals inside a 10s-deadline loop that re-checks `child.exitCode`/stderr content each iteration, not the sync primitive itself. The two `setTimeout(..., 500)` instances (`:1154`, `:1207`) run *after* `waitForAttachedExit` already resolved — used only to prove post-exit stdout stability, not to await exit. |
| T-30-24 | Information disclosure | medium | mitigate | Same evidence as T-30-08 — body always via `--body-file <file>`, never argv. |
| T-30-25 | Tampering | high | mitigate | `tests/cli-surface.test.mjs` reads the built binary's own `--help` output and diffs it against flags `SKILL.md` names; skip only when `LOOPNOTE_CLI_BIN`/default path doesn't exist (explicit `SKIP_MESSAGE`). Re-run against the real `dist/bin/loopnote.mjs`: 6/6 pass, 0 skipped. |
| T-30-26 | Tampering | high | mitigate | Confirmed live: `git -C /Users/alessandro/projects/shipwithai-skills status --short` empty (clean tree) and `rev-parse --abbrev-ref HEAD` → `readme/problem-to-product` (unchanged, never touched); all skill work landed on the separate `/Users/alessandro/projects/shipwithai-skills-loopnote-wt` worktree, branch `loopnote-conversation-loop`. |
| T-30-SC | Tampering | high | mitigate | Not triggered — no new npm/pip/cargo package in this phase's diff. Confirmed: `package.json`/`package-lock.json` diff is a version-string-only change (see T-30-14); no new skill dependency either. |

ASVS L1 scope (confirmed per-plan): V5 (input validation — every V7 member schema-validated, bytes re-canonicalized and byte-compared), V7 (error handling — generic failures, no body echo; defined exit-status branches), V8 (data protection — no cursor/token in any document, body never on an argv).

### Unregistered Flags

None. No `## Threat Flags` section exists in any of the five 30-0N-SUMMARY.md files, so the executors reported no new attack surface beyond the planned threat register.

### Live Verification Performed (not just document inspection)

- `tests/unit/review-export.test.ts` + `tests/unit/review-markdown.test.ts` — 39/39 pass.
- `tests/api/conversation-export.test.ts` — 18/18 pass.
- `tests/skill-contract.test.mjs` + `tests/check-loopnote.test.mjs` (skills worktree) — 18/18 pass.
- `tests/cli-surface.test.mjs` (skills worktree) against the real built `dist/bin/loopnote.mjs` — 6/6 pass, 0 skipped (incl. the two session-free exit-status cases and the flag-vs-`--help` divergence checks).
- User's own `shipwithai-skills` checkout confirmed untouched: clean tree, branch unchanged (T-30-26).
- `tests/integration/export-waiting-note.spec.ts` and `tests/e2e/agent-ready-export.spec.ts` are Playwright specs (out of auditor scope per repo guard — build/Playwright runs are reserved for the verifier); their T-30-11/12/13/20-24 claims were instead verified directly against the implementation source (listed above) rather than by execution.

**threats_open:** 0
