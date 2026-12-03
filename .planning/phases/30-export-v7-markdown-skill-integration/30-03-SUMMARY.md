---
phase: 30-export-v7-markdown-skill-integration
plan: 03
subsystem: ui
tags: [vue, playwright, liveness, export, package]

requires:
  - phase: 29-conversation-ui
    plan: 05
    provides: "App.vue's conversationLivenessPayload (shallowRef<ConversationLiveness | undefined>)"
  - phase: 28-wait-reply-protocol-delivery-queue
    plan: 04
    provides: "ConversationLivenessSchema's threads[].awaitingAnswer field"
provides:
  - "App.vue: waitingThreadCount computed<number | undefined> — count of conversationLivenessPayload's threads[].awaitingAnswer, undefined when no payload exists"
  - "ExportReadinessSummary.vue: waitingThreadCount?: number prop and its '#export-waiting-heading' informational notice"
  - "BottomPanel.vue / ExportTab.vue / ExportSection.vue: waitingThreadCount?: number threaded unchanged in shape alongside isExactPatch"
  - "tests/integration/export-waiting-note.spec.ts: present/absent/never-gates/no-capability proofs"
affects: []

actuals:
  tokens: 0
  tasks: 2
  commits: 2
  plan_head_before: 43a0f836
  plan_head_after: 1e491483

tech-stack:
  added: []
  patterns:
    - "Optional-count prop threaded verbatim through the existing App.vue -> BottomPanel.vue -> ExportTab.vue -> ExportSection.vue chain (same shape as isExactPatch), terminating in a new conditional <section> on ExportReadinessSummary.vue rather than a new component"

requirements-completed: [EXP-11]

coverage:
  - id: D1
    description: "Export tab names how many threads the agent has not answered yet when the liveness payload reports any; renders nothing for zero, for no-capability sessions (absent from DOM, not hidden), and never changes the export/finish control's disabled state (D-05)"
    requirement: EXP-11
    verification:
      - kind: integration
        ref: "tests/integration/export-waiting-note.spec.ts (4 tests)"
        status: pass
      - kind: integration
        ref: "tests/integration/non-conversation-invariance.spec.ts (D-11 regression, unmodified)"
        status: pass
    human_judgment: false
  - id: D2
    description: "The manifest and both lockfile version occurrences read 2.3.0, with no publish, tag or push (D-10)"
    requirement: null
    verification:
      - kind: unit
        ref: "tests/package/runtime-package-contract.test.ts"
        status: pass
    human_judgment: false

duration: n/a
completed: 2026-12-03
status: complete
---

# Phase 30 Plan 03: Export tab waiting-threads note and the 2.3.0 bump Summary

**The Export tab names how many threads the agent has not answered yet — a pure
`App.vue` -> `BottomPanel.vue` -> `ExportTab.vue` -> `ExportSection.vue` ->
`ExportReadinessSummary.vue` prop (`waitingThreadCount`) computed once from the
liveness payload Phase 29 already holds — and never touches the export/finish
control. The package is now 2.3.0 in the manifest and both lockfile version
fields.**

## Accomplishments

- `App.vue` gained `waitingThreadCount = computed<number | undefined>(...)`,
  reading `conversationLivenessPayload.value?.threads` and counting entries
  whose `awaitingAnswer` is `true`. Returns `undefined` when no payload exists
  (every non-conversation session), so the prop is simply never bound in that
  case — no second fetch, no second derivation, no new timer.
- `waitingThreadCount?: number` is threaded unchanged in shape through
  `BottomPanel.vue` -> `ExportTab.vue` -> `ExportSection.vue` ->
  `ExportReadinessSummary.vue`, exactly beside the existing `isExactPatch`
  optional-flag prop at every hop.
- `ExportReadinessSummary.vue` renders one more conditional `<section
  class="inline-notice">` (the informational icon, not the warning one) when
  `(waitingThreadCount ?? 0) > 0`, headed `"<N> thread(s) still waiting for
  the agent"` (`id="export-waiting-heading"`), beside the two notices it
  already had. The Finish/export control's markup and bindings are completely
  untouched — no new `disabled` binding, no new guard.
- `tests/integration/export-waiting-note.spec.ts` (new): a conversation-capable
  single-file session stubbed over a Vite dev server (same harness style as
  `export-receipt-ui.spec.ts`), with `/api/conversation/revision` and
  `/api/conversation/liveness` stubs driving a mutable `awaitingAnswerCount`.
  Four cases: the note names the count; zero awaiting renders no note; a
  no-capability session (the `conversation` key entirely absent) omits the
  note from the DOM (`toHaveCount(0)`, not a visibility check); and the
  export/finish control's `isDisabled()` is asserted **equal** between the
  waiting and non-waiting cases (a relational assertion, not a fixed value).
- `package.json`'s `version` and both `package-lock.json` occurrences
  (`.version` and `.packages[""].version`) are now `2.3.0`. The one unrelated
  lockfile dependency already pinned at `2.3.0` (`why-is-node-running`) was
  identified first and left untouched.

## Task Commits
1. **Task 1: The Export tab says how many threads are still waiting** - `5bb08eff` (feat)
2. **Task 2: The package becomes 2.3.0** - `1e491483` (chore)

## Files Created/Modified
- `src/web/App.vue` - `waitingThreadCount` computed; bound on `BottomPanel`
- `src/web/components/ExportReadinessSummary.vue` - `waitingThreadCount?` prop, new informational notice
- `src/web/components/ExportSection.vue` - prop threaded to `ExportReadinessSummary`
- `src/web/components/workbench/ExportTab.vue` - prop threaded to `ExportSection`
- `src/web/components/workbench/BottomPanel.vue` - prop threaded to `ExportTab`
- `tests/integration/export-waiting-note.spec.ts` (new) - present/absent/never-gates/no-capability proofs
- `package.json`, `package-lock.json` - version 2.3.0

## Decisions Made
- **Prop name/shape:** `waitingThreadCount?: number`, mirroring exactly how `isExactPatch?: boolean` is threaded through the same four-component chain (per the plan's instruction) — no new object shape, no new emit.
- **Test fixture needs a file:** `export-receipt-ui.spec.ts`'s `files: []` pattern could not be reused as-is — `App.vue` only creates its `workspace` controller once at least one file exists, and `conversationPollTick` (which fetches liveness) bails out early while `workspace` is `undefined`. The new spec includes one reviewable file (and the `/api/files` content/metadata routes it needs) purely so the poll tick runs; this is test-harness plumbing, not a behavior change.
- **Never-gates assertion uses two pages, not a reload:** `page.reload()` followed immediately by re-opening the panel raced against the SPA's own remount and reliably hung on the "Toggle panel" click. The spec instead opens a second `page` in the same browser context for the waiting-threads state, so each state gets its own fresh app mount with no shared client-side toggle state to race.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Invalid `newMode` field in the test's `/api/session` file entry**
- **Found during:** Task 1, first spec run — the app hung indefinitely on "Toggle panel" because `SessionFileSchema` (unlike `FileMetadataResponseSchema`) has no `newMode` field; the `strictObject` parse rejected the whole session response, `getSession()` threw, and `App.vue`'s mount `catch` showed the error screen instead of the workbench.
- **Fix:** Removed `newMode` from the session's file entry (kept it on the separate `/api/files` metadata response, which does require it).
- **Files modified:** `tests/integration/export-waiting-note.spec.ts`
- **Verification:** the three non-timing-sensitive cases passed immediately after the fix; full file verified below.
- **Committed in:** `5bb08eff` (Task 1 commit)

**2. [Rule 3 - Blocking] `page.reload()` race replaced with a second `page`**
- **Found during:** Task 1, the never-gates test — `page.reload()` immediately followed by re-clicking "Toggle panel" hung for the full 30s test timeout (the reload's remount raced the panel-toggle click, which sometimes closed an already-open panel from the prior state instead of opening a fresh one).
- **Fix:** The test now opens a second `page` via `context.newPage()` for the waiting-threads state, closing it after reading the control's disabled state, instead of reloading the first page.
- **Files modified:** `tests/integration/export-waiting-note.spec.ts`
- **Verification:** `npx playwright test tests/integration/export-waiting-note.spec.ts` — 4/4 pass.
- **Committed in:** `5bb08eff` (Task 1 commit)

---

**Total deviations:** 2 auto-fixed (both Rule 1/3, caught by the test itself before any assertion was trusted). No scope creep — both fixes are confined to the new spec file; no production component, route, or schema changed as a result.

## Issues Encountered
None beyond the two deviations above.

## User Setup Required
None - no external service configuration required.

## Verification Run
- `npm run build:web && npx playwright test tests/integration/export-waiting-note.spec.ts tests/integration/non-conversation-invariance.spec.ts` — build:web exits 0; Playwright 9/9 pass (4 new + 5 existing D-11 invariance, unmodified).
- `npx vitest run tests/package/runtime-package-contract.test.ts` — 6/6 pass.
- `npm run typecheck:tests:web` — exits 0.
- `node scripts/release-identity.mjs version` — prints `2.3.0`.
- `node -p "require('./package.json').version"` — prints `2.3.0`.
- `node -p "const l=require('./package-lock.json'); l.version+' '+l.packages[''].version"` — prints `2.3.0 2.3.0`.
- `git diff --stat package-lock.json` (at the time of that commit) — showed only 2 lines changed; `git tag --points-at HEAD` — empty.
- `grep -c "fetch\|setInterval" src/web/components/ExportReadinessSummary.vue` — `0`.

## Next Phase Readiness
- D-05 and D-10 are both fully delivered; no server route, schema, or export file was touched by this plan, matching its own success criteria.
- Phase 30's remaining plans (30-02, 30-04, 30-05) are unaffected by this plan's files; `waitingThreadCount` is a self-contained UI addition with no new exported contract surface for them to bind to.

---
*Phase: 30-export-v7-markdown-skill-integration*
*Completed: 2026-12-03*

## Self-Check: PASSED
