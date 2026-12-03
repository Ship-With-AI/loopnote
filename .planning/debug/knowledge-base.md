---
status: resolved
---

# GSD Debug Knowledge Base

Resolved debug sessions. Used by `gsd-debugger` to surface known-pattern hypotheses at the start of new investigations.

---

## cwt-slow-picker-startup — Real multi-worktree picker blocked on exact dirty scans
- **Date:** 2026-07-31
- **Error patterns:** slow startup, picker readiness, CWT, worktree status, dirty-state scans
- **Root cause:** `discoverSourceCandidates` treated exact dirty-state completion as a prerequisite for publishing already-resolved worktree identities; CWT's 30 native status scans have an irreducible roughly 6.7-second completion cost.
- **Fix:** Publish ordered identities with explicit pending availability, start one shared asynchronous exact enrichment after initial prompt publication, refresh later prompt sources, and await enrichment before accepting worktree selections.
- **Files changed:** src/domain/source.ts, src/git/candidates.ts, src/cli/picker.ts, src/cli/run.ts, tests/git/candidates.test.ts, tests/cli/selection.test.ts
---

## stripe-checkout-popup-again — 100%-off comped Checkout Session was structurally unfulfillable
- **Date:** 2026-09-16
- **Error patterns:** support prompt reappears after paying, stuck on "Waiting for confirmation…", `installation_status` false, webhook 400, promotion code, 100%-off coupon, `no_payment_required`, missing PaymentIntent
- **Root cause:** `RetrievedCheckoutSchema` required `amount_total >= 1` and a non-empty `payment_intent`, neither of which a $0 fully discounted Stripe session provides, so `checkoutSessionInvariant` rejected it, `fulfill_checkout_session` never ran, and no `installation_bindings` row was written. `supporters.stripe_payment_intent_id NOT NULL` made the state unrepresentable even in principle.
- **Trap that cost a whole extra deploy cycle:** Stripe reports a 100%-off session as `payment_status: "paid"` (live event `evt_1UGHg1BbrqRlfgZV9Jotp4rp`), not `no_payment_required`. Keying a comped branch on the status string looks obviously right and silently still rejects. Key on `total_details.amount_discount` cancelling `amount_subtotal` exactly instead.
- **Fix:** Split the invariant into a paid/comped union over one shared identity schema (mode, USD, `amount_subtotal = 4999`, exact price, quantity 1, metadata, real Customer all retained), made `paymentIntentId` nullable end to end, dropped `NOT NULL` from `supporters.stripe_payment_intent_id`, narrowed the `supporter payment conflict` guard to two differing *charged* PaymentIntents, and gave every rejecting webhook branch a bounded log reason so a silent 400 can no longer hide which field failed.
- **Diagnostic shortcut:** local support state is machine-scoped (`~/Library/Application Support/Cumpa/support.json` on darwin, never repo-local), and `GET /functions/v1/support-api/status?installationId=…` answers the hosted truth directly — one curl separates "client never promoted" from "authority never bound". A rejected (non-2xx) webhook event is never recorded in `stripe_events`, so Stripe's own retry settles it once the code is fixed; no second purchase is needed.
- **Files changed:** supabase/functions/_shared/fulfillment.ts, supabase/migrations/20260916000000_comped_support_fulfillment.sql, supabase/functions/tests/stripe-webhook.test.ts, supabase/tests/support_authority.sql, docs/support-service-operations.md
---

## finish-review-live-region-flake — e2e assertion raced a DOM element whose lifetime is one HTTP round trip
- **Date:** 2026-12-03
- **Error patterns:** Playwright timeout waiting for locator, `.attached-completion__progress`, flaky `--repeat-each`, transient element, live-region announcement, 90 s test timeout
- **Root cause:** `tests/e2e/finish-review-live-region.spec.ts` asserted on an element that exists only while `attachedLifecycle === 'finishing'` — a ~7 ms window bounded by the `/api/review-completion/finish` round trip — and issued that assertion two CDP round trips (~9 ms) after the announcement it awaited, leaving a ~4 ms median margin that goes negative under load. Measured across 92 runs the per-run rate was 24 % at `5f296d2` and 26 % at HEAD, with 0-90 % batch swings at a single revision: the reported 3/20 → 9/20 jump was ambient machine load, not the v2.3 diff.
- **Fix:** Hold the finish response in a `page.route` handler until the finishing-state assertions are done, then `route.continue()` it unmodified; the state is pinned instead of raced, and every existing assertion is kept plus `toBeVisible()`, a second announcement-version check, and `toHaveCount(0)` after completion.
- **Files changed:** tests/e2e/finish-review-live-region.spec.ts
- **Why not caught:** no gate existed for this class — the race predates the milestone and the suite reports a flake as a 90 s timeout, which reads as a hang rather than a timing-margin defect.
- **Recurrence guard:** tests/e2e/finish-review-live-region.spec.ts:`Finish review announces the validating-start and completed transitions exactly once each, from the single live-region owner` now gates the response, so the assertion window is unbounded; a mutation adding `aria-live`/`role` to the progress paragraph turns it RED in 7.8 s. Pattern to reuse: when an e2e assertion targets a state bounded by one HTTP round trip, gate the response with `page.route` rather than widening timeouts.
---
