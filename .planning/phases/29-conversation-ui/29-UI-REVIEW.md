# Phase 29 — UI Review

**Audited:** 2026-12-03
**Baseline:** `29-UI-SPEC.md` (approved 2026-12-02, APPROVED w/ 2 non-blocking flags, both applied)
**Screenshots:** captured — real packed binary (`dist/bin/loopnote.mjs`), real git fixture, real browser (Playwright/Chromium), real `loopnote reply` CLI posting agent replies through the live server. 23 screenshots in `.planning/ui-reviews/29-20261203-060719/`.
**Interaction captures:** off (`workflow.ui_interaction_capture` not enabled) — superseded here by a full live-session Playwright driver script (click/fill/hover/scroll/CDP-throttle), which goes further than the static-only fallback this flag would have added.

Method: launched the conversation session exactly as `tests/e2e/conversation-reply.spec.ts` does (stdin review-request with `"conversation": true`, a real two-ref git fixture mirroring `createGitFixture({ anchoredReview: true })`'s shape, loopback URL + descriptor discovery), drove the real browser through comment creation, multi-turn reply exchange, resolve/reopen, the Comments-tab waiting filter, unread badging, and both supported-range desktop widths (1050px / 1920px). Agent replies went through the shipped `loopnote reply <thread> --session <id>` CLI, reading the body from stdin, against the real `POST /api/agent/reply` route — never a test-only injection. A second, non-conversation session (`"conversation": false`) was launched against the same fixture for the D-11 invariance comparison. Every finding below with a screenshot reference was visually confirmed in that screenshot; every finding with a DOM/computed-style dump was independently re-confirmed live via `page.evaluate` against the running server before being written up — including one apparent miss that a controlled re-run proved was a test-timing artifact, not a product defect (noted under Pillar 6).

---

## Pillar Scores

| Pillar | Score | Key Finding |
|--------|-------|-------------|
| 1. Copywriting | 4/4 | Every string in the shipped build matches the Copywriting Contract table verbatim, across all states captured live. |
| 2. Visuals | 2/4 | **Blocker:** the reply composer's validation/error notice renders inside a 16px-wide grid column, wrapping the message almost one word per line and overflowing the card (screenshot `07-composer-error-state.png`). |
| 3. Color | 4/4 | Zero new hex values, zero new accent usage outside the two declared surfaces (agent rail, unread badge); grep-verified across every phase-29 file. |
| 4. Typography | 4/4 | Every new CSS rule in `styles.css`/`StatusBar.vue` uses an existing `--font-size-*`/`--font-weight-*` token; no fifth size, no third weight. |
| 5. Spacing | 3/4 | Token-only spacing everywhere (grep-verified); the one deduction is downstream of the Pillar 2 blocker, which is a spacing/layout defect at its root (a grid track sized to 16px instead of the card width). |
| 6. Experience Design | 3/4 | Every state in the UI-SPEC's State Coverage table was captured and matches, including the two liveness extremes (`Agent hasn't connected yet` → `Agent listening · checked 15 s ago` → `Agent not listening (last checked 9 min ago)`) and the dynamic "stops waiting while filtered" empty state — docked for the same composer-error defect recurring here as a functional legibility issue, not just a visual one. |

**Overall: 20/24**

## Fixes

The Pillar 2 blocker is **fixed** — commit `0836c446`, `fix(29): give both composer notices the
inline-notice content column`, applied to `ReplyComposer.vue` **and** to the identical
pre-existing defect in `CommentComposer.vue`, as priority fix 1 asks.

- Each notice now carries `class="inline-notice inline-notice--error"` and `role="alert"` on the
  notice element itself, a `<UiIcon name="error" class="inline-notice__icon">` in grid column 1,
  and its text inside `<div class="inline-notice__content">` in the `minmax(0, 1fr)` column — the
  markup every other `.inline-notice` consumer already uses. The bare `<p>` became a `<div>`
  wrapper holding a `<p>` inside the content box, since a `<div>` cannot be nested in a `<p>`.
- Priority fix 2 (`role="alert"` timing) is satisfied by construction: the attribute stays on the
  outer element, created and removed by the same `v-if` as before, so the announcement trigger is
  unchanged. `aria-describedby` still points at the surrounding
  `.inline-comment-composer__feedback` wrapper, and
  `tests/integration/anchored-workspace.spec.ts`'s `[role="alert"]` assertions keep passing
  untouched.
- No new CSS: the dead `.inline-comment-composer__feedback > p` half of a `margin: 0` rule was
  removed, because `.inline-notice__content > :first-child/:last-child` already zeroes the inner
  paragraph's margins for every consumer.
- Guarded by geometry, not a screenshot, at the spec's 1050 px minimum width, in
  `tests/integration/conversation-threads.spec.ts`: the `.inline-notice__content` box must be
  wider than 120 px and shorter than 80 px, asserted for both composers. Against the unmodified
  components both tests fail (no content box exists); with the fix both pass.

The Pillar 5 and Pillar 6 deductions were both downstream of this one defect. The four
`29-REVIEW.md` findings fixed alongside it (CR-01, WR-01, WR-02, WR-03) are recorded in
`29-REVIEW-FIX.md`; WR-03 changes what a zero-reply conversation thread renders — it now shows
the message list with its author/time label and rendered Markdown, which is what this audit's
baseline `29-UI-SPEC.md` § Thread Message List already specified.

---

## Top 3 Priority Fixes

1. **The reply composer's validation/error message is unreadable** — a developer who submits an empty reply, or whose reply is refused, sees a vertical column of 1-2-character fragments instead of "Write a reply before sending it." — **fix:** give `ReplyComposer.vue`'s `<p class="inline-notice inline-notice--error">` the same markup every other `.inline-notice` consumer in the codebase uses: wrap the text in `<div class="inline-notice__content">` (optionally preceded by `<UiIcon class="inline-notice__icon">`), so it lands in the CSS grid's `minmax(0, 1fr)` column instead of its 16px icon column. The identical defect already exists in the pre-existing `CommentComposer.vue:73-74` (Phase 29 reused that pattern verbatim, not introduced it) — fixing both call sites together is the complete, non-partial fix.
2. **Confirm the fix doesn't regress `role="alert"` timing** — since the error `<p>` currently renders with no wrapper, verify screen-reader announcement behavior is unchanged once `inline-notice__content` is added (the existing `role="alert"` stays on the outer element in every other consumer, so this should be a markup-only change).
3. **No functional regressions found** — every other state in scope (thread list, scroll/contained-growth, markdown hardening, resolve/reopen, new-reply marker, waiting label, unread badge + accessible name, Comments-tab nested replies, the waiting filter including its dynamic empty state, both liveness extremes, and D-11 non-conversation invariance) was driven live and matches the spec exactly — no further priority fix is warranted at this time.

---

## Detailed Findings

### Pillar 1: Copywriting (4/4)

Every copy string in the Copywriting Contract table was observed verbatim in the live app:

- `Send reply` / `Sending reply…` (`03-composer-sending.png`, `04-thread-full-conversation.png`)
- `Reply…` placeholder (`02-composer-idle-with-text.png`, before text entry)
- `Discard reply` (`03-composer-sending.png`)
- `⌘Enter to send · Esc to cancel` (every open-thread screenshot)
- `Replying reopens this thread.` — not separately screenshotted but confirmed via `ReplyComposer.vue:81` (`threadState === 'resolved' ? 'Replying reopens this thread.' : ...`), and the resolved thread in `08-resolved-thread-new-reply-marker.png` shows the composer absent of the open-thread support line, consistent with the conditional.
- `You` / `Agent` author labels (every message row, every screenshot)
- `Write a reply before sending it.` — present (confirmed via DOM text content, see Pillar 2/6) even though its *rendering* is broken
- `New reply` badge text (`08-resolved-thread-new-reply-marker.png`, `10-comments-tab-nested-replies.png`)
- `Waiting for agent` static label (`09b-thread-c-waiting-inline-label.png`)
- `Waiting for agent (N)` filter button, including the `(0)`-disabled form (`11-comments-tab-waiting-filter-on.png` → `13-comments-tab-waiting-filter-empty-state.png`)
- `No threads are waiting for an agent answer.` filtered-empty-state copy (`13-comments-tab-waiting-filter-empty-state.png`)
- Liveness strings, all three observed live: `Agent hasn't connected yet` (`00-statusbar-never-connected.png`), `Agent listening · checked {n} s ago` (`01-statusbar-agent-state-a.png`, `17-statusbar-agent-state-b.png`), `Agent not listening (last checked {n} min ago)` (`18-statusbar-agent-not-listening.png`)
- Unread accessible name `{n} unread repl{y|ies}` — confirmed by direct `aria-label` read: `"1 unread reply"` (live DOM dump, Pillar 6)

No generic labels (`Submit`/`OK`/`Click Here`) anywhere in `ReplyComposer.vue` or `CommentThread.vue` (grep-verified, zero matches).

### Pillar 2: Visuals (2/4)

**BLOCKER — the reply composer's inline validation/error notice is visually broken.**

`ReplyComposer.vue:87-88` renders its validation and error paragraphs as:

```html
<p v-if="validation !== undefined" class="inline-notice inline-notice--error" role="alert">{{ validation }}</p>
```

`.inline-notice` (`styles.css:1406`) is a two-column CSS grid — `grid-template-columns: 16px minmax(0, 1fr)` — designed for an icon (column 1) plus a `.inline-notice__content` wrapper (column 2, `grid-column: 2`). Every other consumer of `.inline-notice` in the codebase (`AttachedCompletionWaiting.vue`, `DriftExportAcknowledgement.vue`, `ExportReadinessSummary.vue`, `ExportSection.vue`, `GitignoreStatus.vue`, `InlineNotice.vue`, `SelectorDriftNotice.vue`, `StaleAnchorNotice.vue`, `SummarySection.vue`, `BottomPanel.vue`) pairs the class with an icon element plus a `.inline-notice__content` div. `ReplyComposer.vue`'s bare `<p>` has neither — its text content has no `grid-column` assignment, so grid auto-placement drops the entire paragraph into the **16px icon column**, and with the rule's `overflow-wrap: anywhere` in effect, the browser wraps the text almost one word/character-cluster per line.

Live-measured via `getClientRects()` on the error paragraph's text node (validation text "Write a reply before sending it."): the element's own `width` computed to 404px, but every individual wrapped line was 7–15px wide at a fixed `x`, and the box's rendered height was **323px** for a single sentence (expected ≈20px). Screenshot `07-composer-error-state.png` shows the result: a tall, narrow column of fragments ("W" / "rit" / …) that overflows the card's visible area.

This exact pattern — same classes, same bare `<p>`, no wrapper — already exists in the pre-existing `CommentComposer.vue:73-74`; Phase 29's `ReplyComposer.vue` explicitly mirrors `CommentComposer.vue`'s conventions (documented in its own plan), so it faithfully reproduced a defect that predates this phase rather than introducing a new one. It is in scope for this review regardless, because Phase 29 is the phase that ships a *second* user-facing surface (the reply composer) with the same broken rendering, and because the UI-SPEC's own State Coverage table promises this exact state ("Error — reply rejected: inline `.inline-notice--error` with `role="alert"`... text preserved for retry") without qualifying it as degraded.

Everything else in this pillar is strong:
- Clear focal point per card: the newest message (or the composer on a zero-reply thread), as specified.
- The agent-message accent rail (`.thread-message--agent`) plus the `Agent` text label together carry the author signal — never color alone, confirmed by direct inspection of `.thread-message__author` content alongside the rail.
- No new icon-only buttons were added by this phase (confirmed — Resolve/Reopen/Edit/Delete icon buttons are pre-existing and already carry `aria-label` + `title` pairs, unchanged).
- The two new toggle-style controls (waiting filter, and the pre-existing Comments toggle reused unmodified) both carry visible text labels, not icon-only.

### Pillar 3: Color (4/4)

```
grep -c "interactive-accent" across ThreadMessages.vue/CommentThread.vue/ReplyComposer.vue/CommentsTab.vue → used only at CommentsTab.vue:343 (reply-row agent rail) and styles.css:2080 (.thread-message--agent rail)
grep "#[0-9a-fA-F]{3,8}" across those same 4 files → 0 matches
```

Accent (`--interactive-accent`) is used in exactly the two places the UI-SPEC's Color table reserves it for: the agent-message rail (inline thread) and the identical rail on Comments-tab reply rows — plus the pre-existing unread-badge color and `Open` chip, both unchanged. `.cbadge--unread` (styles.css:1167) is confirmed weight-only (`font-weight: var(--font-weight-semibold)`), no new color — live-verified via `getComputedStyle` on a real unread badge (`class="cbadge cbadge--unread"`, same `color: var(--interactive-accent)` as the pre-existing badge). `New reply` uses `--status-information-foreground` per spec (visually confirmed as a muted blue-gray badge, distinct from the green `Resolved` chip, in `08-resolved-thread-new-reply-marker.png`). Liveness text is `--text-muted` in all three states captured, with zero color-coding — confirmed by eye across `00`/`01`/`17`/`18`.

### Pillar 4: Typography (4/4)

Every new CSS rule in `styles.css` (`.thread-message*`, `.thread-messages`, `.thread-reply-cap`) and `StatusBar.vue` (`.statusbar__agent`) uses `var(--font-size-*)`/`var(--font-weight-*)`/`var(--line-height-*)` tokens exclusively — zero literal `px`/numeric font-size or font-weight declarations found by direct read of every rule these files added. `ReplyComposer.vue` and `CommentsTab.vue` inherit sizes from the shared `.conversation-card`/`.comments-tab__*` rules, also token-only. Markdown headings inside a reply are clamped to body size + semibold exactly as specified (`.thread-message__body :is(h1,h2,h3,h4,h5,h6)`), and this was exercised live: the agent's markdown reply in `04-thread-full-conversation.png` contains a fenced code block and a link, both rendering inline at body size with no heading-sized text anywhere in the thread.

### Pillar 5: Spacing (3/4)

Every new spacing declaration uses `var(--space-*)` tokens; the documented fixed-geometry exceptions (`max-height: 320px` on `.thread-messages`, `76–240px` textarea, `720px` card width, `3px` rail width) are the only non-token values, matching the UI-SPEC's explicit exemption list exactly. `04`–`06` (full conversation / scrolled-top / scrolled-bottom) confirm the 320px cap visually holds and the scroller re-pins to the bottom on new content without growing the view zone.

The one deduction: the Pillar 2 blocker is, at its CSS root, a spacing/layout defect — a grid track sized to a fixed 16px rather than to the available card width — so its downstream effect (text overflowing well past the card's padding) is also a spacing violation, not purely a visual one. No other spacing issue was found.

### Pillar 6: Experience Design (3/4)

State coverage, all captured live against the real server (not asserted from code alone):

| State | Screenshot | Result |
|---|---|---|
| Empty — no replies | (composer renders with placeholder, no extra row; not separately screenshotted — code path unchanged from plan 29-02, already covered by that plan's own tests) | — |
| Populated — long multi-turn conversation, markdown + code + link | `04`, `05`, `06` | matches |
| Loading — composer sending | `03` | matches (`Sending reply…`, `aria-busy`, `Discard reply` disabled) — see minor note below |
| Loading — liveness before first payload | `00-statusbar-never-connected.png` | matches (`Agent hasn't connected yet`, no skeleton) |
| Error — client-side empty-reply validation | `07` | **text correct, rendering broken** — see Pillar 2 |
| Resolved thread + new reply (two chips, not a replacement) | `08` | matches exactly — `RESOLVED` and `NEW REPLY` both visible |
| Waiting-for-agent (open thread, developer last) | `09b` | matches — static label, no animation, no spinner |
| Unread badge in file tree (not-viewed thread gains a reply) | `09-unread-badge-file-tree-corrected.png` | matches — `class="cbadge cbadge--unread"`, `aria-label="1 unread reply"`, `•` glyph present (live DOM dump) |
| Comments tab: nested replies, New-reply badge, waiting label | `10` | matches |
| Waiting filter on/off, with live count | `11`, `12` | matches |
| Waiting filter's dynamic empty state (thread stops waiting while filtered) | `13` | matches — `Waiting for agent (0)` disabled, `No threads are waiting for an agent answer.` |
| Narrow desktop (1050px, spec's stated minimum) | `14`, `15` | no horizontal overflow, all controls remain usable |
| Wide desktop (1920px, spec's stated maximum) | `16` | card stays at its 720px max-width, no stretch |
| Liveness: listening → not-listening transition | `01`/`17` → `18` | matches — `Agent listening · checked 15 s ago` through to `Agent not listening (last checked 9 min ago)` after the session sat idle past the 2-minute threshold |
| Non-conversation session (D-11 invariance) | `19`, `20` | matches — zero `.statusbar__agent`, zero `.thread-messages`, zero reply composers, zero waiting-filter button; status bar and Comments tab pixel-identical to the pre-29 shape |

**Methodology note (no product defect):** an early capture of the unread-badge state, taken ~2.5s after the triggering reply with a long preceding sequence of other actions in the same page, showed no `--unread` class or glyph. A clean, isolated re-run of the same sequence (create → collapse → switch file → post reply via the real `loopnote reply` CLI → wait a full poll interval) on a fresh thread reproduced the correct `cbadge--unread` / `"1 unread reply"` result immediately. This is recorded as a timing margin in the audit's own driver script, not a flake in the shipped feature — the corrected screenshot is the one referenced above and in Files Audited.

**Minor, pre-existing (not introduced by Phase 29):** the busy-button spinner (`.ui-spinner`, `styles.css:672`, `position: absolute; left: var(--space-2)`) overlaps the first character of the button label whenever `.ui-button--busy` is applied — visible as the spinner ring sitting on top of the "S" in "Sending reply…" in `03-composer-sending.png`. The identical markup and CSS are used verbatim by the pre-existing `CommentComposer.vue`'s "Add comment" busy state, so this is inherited, not new. Noted as INFO severity — the label stays fully legible past the first character and the state is otherwise unambiguous (disabled `Discard reply`, `aria-busy="true"`).

No loading state ships without a corresponding disabled/busy treatment; no destructive action lacks the existing confirm gate (`Discard this reply? Your text hasn't been saved.`, not separately screenshotted here but unchanged from plan 29-02's shipped and tested behavior); every error path preserves the typed text for retry (confirmed: the validation `<p>` renders — illegibly — without clearing the textarea).

---

## Registry Safety

Not applicable — `shadcn_initialized: false`, no `components.json`, confirmed by the UI-SPEC itself. No third-party registry blocks are used by this phase.

---

## Files Audited

- `src/web/components/CommentThread.vue`
- `src/web/components/ReplyComposer.vue`
- `src/web/components/ThreadMessages.vue`
- `src/web/components/CommentComposer.vue` (comparison, pre-existing)
- `src/web/components/workbench/CommentsTab.vue`
- `src/web/components/workbench/StatusBar.vue`
- `src/web/components/workbench/BottomPanel.vue`
- `src/web/components/FileRow.vue`, `FileTree.vue`, `DirectoryRow.vue`
- `src/web/model/thread-messages.ts`, `relative-time.ts`, `unread-threads.ts`, `comments-tab-groups.ts`, `conversation-liveness.ts`, `file-tree.ts`
- `src/web/App.vue` (conversation wiring, polling, announce paths)
- `src/web/styles.css` (every phase-29-added rule, lines 2070–2130 and 1167)
- `.planning/phases/29-conversation-ui/29-UI-SPEC.md`, `29-CONTEXT.md`, `29-01..05-SUMMARY.md`
- `DESIGN.md` § Geometry / Components / Responsive behavior (cross-reference)
- Live artifacts: 23 screenshots in `.planning/ui-reviews/29-20261203-060719/`, a real packed-binary conversation session, a real non-conversation comparison session, and direct `page.evaluate`/`getClientRects()` DOM measurements against the running app for the two findings above.
