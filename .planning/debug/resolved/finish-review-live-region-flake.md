---
status: resolved
trigger: "tests/e2e/finish-review-live-region.spec.ts times out waiting for .attached-completion__progress; --repeat-each 20 gives 3/20 timeouts at 5f296d2 and 9/20 at HEAD"
created: 2026-12-03
updated: 2026-12-03
---

# Debug: finish-review live-region progress-element flake

## Symptoms

- **Expected:** `Finish review announces the validating-start and completed transitions exactly once each, from the single live-region owner` passes on every run.
- **Actual:** the `.attached-completion__progress` lookup hangs and the test dies on the 90 s test timeout. Reported rates with `--repeat-each 20`: 3/20 at `5f296d2`, 9/20 at HEAD (v2.3, phases 26-30). Passing runs reported at ~1 s (base) and ~2 s (HEAD).
- **Errors:** Playwright timeout waiting for the locator; no application error.
- **Reproduction:** `npx playwright test tests/e2e/finish-review-live-region.spec.ts --repeat-each 20`.
- **Timeline:** the test has always raced; v2.3 was reported to triple the rate.

## Evidence

All timings below are in-page `performance.now()` marks (a `MutationObserver` over
`document` plus a `fetch` wrapper installed through `page.addInitScript`), with the
Playwright side timestamped on the same clock via `Date.now() - performance.timeOrigin`
so no extra round trip perturbs the measurement. The harness is a byte-identical copy
of the real spec's sequence; HEAD ran in the repository, `5f296d2` in the `/tmp/ln-base`
worktree, same machine, same Playwright 1.61.1, `workers: 1`.

- 2026-12-03 — **The asserted element's whole lifetime is the finish round trip.** Median
  timeline, identical in shape at both revisions:

  | mark | HEAD | 5f296d2 |
  |---|---|---|
  | click → `fetch` start | 0.2 ms | 0.2 ms |
  | → `.attached-completion__progress` mounts **and** live region reads `Validating…` (one flush) | 1.2 ms | 1.3 ms |
  | → finish response headers | 7.7 ms | 7.4 ms |
  | → progress unmounts, `Review finished.`, success notice (one flush) | 8.5 ms | 8.5 ms |

  Window (mount → unmount), medians across three batches: HEAD 7.5 / 7.6 / 9.7 ms,
  base 7.2 / 7.5 / 8.1 ms. Overlapping distributions.

- 2026-12-03 — **The assertion is issued after that window has nearly closed.** The test
  needs three sequential CDP round trips after the click: `toHaveText` resolves at +1 ms,
  `liveRegionVersion` at +2 ms, and the `getByRole('region') >> .attached-completion__progress`
  resolve/evaluate takes a further 8-11 ms. Slack between the moment the progress query is
  issued and the unmount: median 3.7-4.6 ms, minimum **-1.8 ms**. The outcome is decided by
  scheduler jitter of a few milliseconds.

- 2026-12-03 — **The failure rate tracks ambient machine load, not the commit.** Same harness,
  four batches run at different times:

  | batch | `5f296d2` | HEAD |
  |---|---|---|
  | A (n=20 each) | 1/20 | 2/20 |
  | B (n=12 each) | 3/12 | 0/12 |
  | C (n=10 each) | 6/10 | 9/10 |
  | D (n=8, HEAD only, 3 extra live pages open) | — | 2/8 |

  Totals: base 10/42 (24 %), HEAD 13/50 (26 %). The sign of the base-vs-HEAD difference
  flips between batches, and HEAD's own rate ranges 0 % → 90 % depending only on when the
  batch ran. Within each tree the rate rises monotonically with per-test wall time
  (HEAD: 6.8 s/test → 0/12, 7.2 s/test → 2/20, 12.4 s/test → 9/10).

- 2026-12-03 — **Phase 29 announce ownership/batching: eliminated.** `finishAttachedReview`
  (`src/web/App.vue:979-985`) sets `attachedLifecycle.value = 'finishing'` and calls
  `announce(...)` synchronously, so both land in one Vue flush: at both revisions the
  progress mount and the `Validating accepted revision 0 and its recorded anchors.` text
  appear in the *same* `MutationObserver` callback, at the same timestamp. Announcement
  order and count are identical — the version delta was `(1, 2)` in all 20/20 HEAD runs.

- 2026-12-03 — **Phase 29 poll/liveness/ticker in non-conversation sessions: eliminated.**
  `src/cli/run.ts:1372` passes `conversation: request.conversation === true`, and this spec's
  stdin `review-request` omits the flag, so `conversationEnabled` is false and neither
  `useConversationPolling` nor `useRelativeTimeTicker` is acquired. Measured: zero requests to
  `/api/conversation/*`; total request count 11 at both revisions; active `setInterval`s at
  click time 3 at both revisions with delays `[30000, 30000, 150000]` — no 2 s poll, no 5 s
  ticker. DOM size at the Export tab: 263 nodes at both revisions.

- 2026-12-03 — **Phase 28 coordinator wiring: eliminated.** The `/api/review-completion/finish`
  handler body is unchanged in `5f296d2..HEAD`; the only `attached-completion.ts` change is an
  added `isTerminal()` accessor. Measured server round trip 6.4-8.9 ms at both revisions.

- 2026-12-03 — **Phase 30 prepare/finalize: eliminated.** The V7 builders
  (`buildReviewExportV7*`) are reached only when `conversationCapable === true && conversation
  !== undefined` (`src/server/capabilities.ts:592`, `:919`, `:1305`, `:1697`). This session
  builds V2 exactly as before, which is why the round trip is unchanged.

- 2026-12-03 — **The one real v2.3 delta on this test is off the race path.** Packaged CLI
  spawn → loopback URL: median 469 ms at base, 702 ms at HEAD (+50 %). It completes before the
  browser page is created, so it cannot shift the finishing window; it does lengthen every run,
  which raises the ambient load the outcome is sensitive to.

- 2026-12-03 — **Why a miss costs 90 s.** `playwright.config.ts` leaves `actionTimeout` at the
  default `0`, so `locator.evaluate` waits out the 90 s test timeout, and the page is closed
  only on the success path while the `browser` fixture is worker-scoped
  (`node_modules/playwright/lib/index.js:218` closes it at worker teardown, not per test), so a
  timed-out run leaves its page open for the rest of the worker.

- 2026-12-03 — **Falsification of the fix.** With the gate in place and
  `aria-live="polite" role="status"` added to the progress paragraph in `ExportSection.vue:147`,
  the spec failed in 7.8 s at `expect(progressAttributes.ariaLive).toBeNull()` — `Received:
  "polite"`. Mutation reverted; `git diff -- src` empty; full `npm run build` re-run.

- 2026-12-03 — **Verification.** `tests/e2e/finish-review-live-region.spec.ts --repeat-each 20`
  → 20/20 passed in 166 s; single post-revert run green in 7.8 s;
  `tests/e2e/live-region-announcements.spec.ts` → 7/7 passed; `npm run typecheck:tests` exit 0.

## Eliminated

- hypothesis: v2.3 delays or reorders the `Validating…` announcement relative to the
  `finishing` lifecycle flip — ELIMINATED: both are produced in one synchronous block and
  observed in one `MutationObserver` callback at both revisions.
- hypothesis: v2.3 adds work to the Finish path in non-conversation sessions (polling,
  liveness, ticker, V7 export) — ELIMINATED: identical request count (11), zero conversation
  requests, identical interval set, identical DOM size, identical server round trip; every new
  path is gated behind `conversation: true`, which this request does not set.
- hypothesis: v2.3 made the finish response faster, narrowing the window — ELIMINATED: median
  round trip 7.4 ms (base) vs 7.7 ms (HEAD).
- hypothesis: v2.3 enlarged the page so Playwright resolves the locator more slowly —
  ELIMINATED: 263 DOM nodes at both; `versionToProbe` median 9-11 ms at both.

## Resolution

root_cause: The test asserts on `.attached-completion__progress`, an element that exists only
while `attachedLifecycle === 'finishing'` — a state the server closes in ~7 ms — and it issues
that assertion two CDP round trips (~9 ms) after the announcement it waits on, leaving a median
margin of ~4 ms that goes negative under load. The pass/fail outcome is therefore decided by
millisecond-scale scheduler jitter, which tracks ambient machine load; measured across 92 runs
the per-run rate is 24 % at `5f296d2` and 26 % at HEAD, with batch-to-batch swings of 0-90 % at
a single revision. No v2.3 change touches this path: product behaviour is unchanged.

fix: Hold the `/api/review-completion/finish` response in a `page.route` handler until the
finishing-state assertions have run, then release it unmodified with `route.continue()`. The
request, the announcements and their order are untouched — only the reply waits — so the
`finishing` state is pinned for the duration of the assertions instead of being raced.

verification: 20/20 with `--repeat-each 20` (166 s, no timeouts); `live-region-announcements.spec.ts`
7/7; `npm run typecheck:tests` exit 0; mutation at the assertion's target
(`aria-live`/`role` on the progress paragraph) turns the spec RED in 7.8 s instead of needing to
win a race, which also drops the cost of a genuine failure from 90 s to ~8 s.

files_changed:
  - `tests/e2e/finish-review-live-region.spec.ts`
  - `.planning/debug/resolved/finish-review-live-region-flake.md`
  - `.planning/debug/knowledge-base.md`
cycles: 1 investigation + 1 fix
