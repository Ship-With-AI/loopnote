---
status: passed
---

# 261110-l0w Verification: Rendered Markdown default view, reading width, outline

Goal-backward verification against commits `eb40a65` (D-01), `7def33f` (D-02), `0a0be96`
(D-03) on `main`. SUMMARY.md claims independently re-checked against the actual files; none
trusted at face value.

## Must-have: default-view matrix (D-01)

**VERIFIED.**

- `src/web/model/markdown-view-default.ts:37-46` — `defaultFileMode`: non-Markdown → `'source'`
  unconditionally (line 38); `session === 'standalone'` → `'rendered'` (line 41, covers both
  CLI file/glob review and agent stdin `files` requests per its own JSDoc at lines 14-18, both
  of which carry `sourceKind: 'standalone'` server-side — no separate code path, matching the
  plan's explicit design); `session === 'uncommitted'` → `'rendered'` only when
  `fileStatusKind === 'added'`, else `'source'` (line 43); `session === 'other'` (branch/worktree
  diff and exact-patch review both land here) → `'source'` (line 45).
- `src/web/App.vue:109-113` — `activeFileMode`'s fallback calls `defaultFileMode({...})` instead
  of the literal `'source'`; context built from `isMarkdownPath(selectedPath.value)`,
  `isStandaloneSession.value ? 'standalone' : isUncommittedSession.value ? 'uncommitted' : 'other'`,
  and `selectedFile.value?.status.kind`. `fileModeByFileId` (explicit per-file toggle,
  `setFileMode`) is checked first via `.get(...) ?? defaultFileMode(...)`, so the toggle still
  overrides the default for the session — confirmed unchanged elsewhere in the diff.
- `src/web/components/workbench/EditorTitle.vue:7,89` — `isMarkdownFile` now delegates to the
  shared `isMarkdownPath`, no duplicated check.
- `tests/unit/markdown-view-default.test.ts` — full matrix covered (non-Markdown always Source;
  standalone → Rendered; uncommitted+added → Rendered; every other uncommitted status kind
  (`modified`, `deleted`, `copied`, `type-changed`, `unsupported`, `renamed`) → Source; `other` →
  Source). 7 tests, all pass (see Commands below).
- **No stdin protocol / request `kind` / export-version change**: `git diff --stat 1b2cb5b..0a0be96`
  touches only `src/web/**`, `tests/**`, `README.md`, `DESIGN.md`, and the todo move — nothing
  under `src/server/`, `src/cli/`, or `src/contracts/` (the only contracts reference is a
  type-only import of the pre-existing `ChangedFileStatusKind`).
- `README.md:135` documents the full matrix in prose.

## Must-have: reading width presets (D-02)

**VERIFIED.**

- `src/web/model/reading-width.ts:19-24` — `READING_WIDTH_PRESETS` is `narrow`(`28em`,`~60 chars`)
  → `comfortable`(`35em`,`~75 chars`) → `wide`(`44em`,`~95 chars`) → `full`(no `measure`), in that
  order, frozen.
- `cycleReadingWidth` (lines 39-43) advances one step with wraparound; `measureFor` (line 30-32)
  returns the preset's measure or `undefined` for Full. `tests/unit/reading-width.test.ts`: 5
  tests cover order/measures, forward cycling, full→narrow wraparound, and `measureFor`
  including the Full-is-`undefined` case — all pass.
- Default is Comfortable: `src/web/App.vue:107` — `const readingWidth = ref<ReadingWidthPreset>('comfortable')`.
- Menu: `src/web/components/ReadingWidthMenu.vue` — `role="menu"` root (line 98), one
  `role="menuitemradio"` per preset with `:aria-checked="entry.id === current"` (lines 107-109),
  roving-tabindex + Escape/outside-click close, mirroring `ViewOptionsMenu.vue`'s pattern.
  Opened from `EditorTitle.vue:239-258`'s icon button, rendered only `v-if="mode === 'rendered'"`
  (line 239) — not shown for Source.
- `⌥Z`: `src/web/App.vue:1220-1222` — `event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z'`
  calls `readingWidth.value = cycleReadingWidth(readingWidth.value)`, independent of the current
  mode/menu-open state (global keydown handler, guarded only by the pre-existing input-focus
  early-return at line 1207).
- Status-bar item: `src/web/components/workbench/StatusBar.vue:79-85` — `statusbar__item` button,
  only rendered `v-if="readingWidth !== undefined"`, emits `cycleReadingWidth` on click; wired in
  `App.vue:1846,1849` with `:reading-width="isRenderedMarkdownActive ? readingWidth : undefined"`
  (hidden for Source/non-Markdown) and `@cycle-reading-width="readingWidth = cycleReadingWidth(readingWidth)"`.
  All three controls mutate/read the same `App.vue` `readingWidth` ref — confirmed in sync.
- Cap applies only to Rendered, never Source/Monaco: `measureFor`'s result is consumed solely
  inside `RenderedMarkdownView.vue`'s template (`:style="{ maxWidth: ... }"` on
  `.rendered-markdown__doc`, line 382); Monaco's `host` div (`DiffWorkspace.vue:580`) receives no
  `readingWidth`-derived style.
- Shared column for prose/tables/code/threads: `RenderedMarkdownView.vue:380-392` wraps
  `.rendered-markdown__doc` (blocks + annotations, i.e. comment threads, render inside `doc` per
  `buildBlocks`/`mountAnnotation`) and `RenderedOutline` together inside one
  `.rendered-markdown__layout` flex row; `styles.css:2454-2458` sets the doc's `font-size: 14px;
  line-height: 22px`. No new CSS overrides tables/`pre`/`code` font-size, so they inherit via
  cascade as the plan specifies; they scroll horizontally inside the capped column (pre-existing
  `overflow` behavior on those elements, untouched).
- Session-only, never persisted: `readingWidth` is a plain `ref` in `App.vue`, not written to
  any storage/`.loopnote/` path — grepped the full diff, no `localStorage`/`sessionStorage`/file
  write touches it.
- e2e: `tests/e2e/rendered-markdown-preview.spec.ts:244` ("D-02: reading width is adjustable from
  the editor-title menu and the status bar, and caps the rendered column in em") exercises menu
  selection + status-bar cycling + computed `max-width` assertion. Passes (see Commands).

## Must-have: sticky outline (D-03)

**VERIFIED.**

- `src/web/model/rendered-markdown-blocks.ts:144-...` — `findActiveHeading` scans from the end
  for the last entry with `top <= thresholdPx`, falling back to `headings[0]`, `undefined` for
  empty input. `tests/unit/rendered-markdown-blocks.test.ts:184-196` covers all three cases
  verbatim from the plan's `<behavior>` block, plus every pre-existing case in the file (23 total,
  all pass).
- Active section: `RenderedMarkdownView.vue:308-319` (`syncOutline`) computes each heading's live
  `top` relative to the scroller's `getBoundingClientRect()`, calls `findActiveHeading(headingTops, 24)`
  — the 24px threshold from the locked decision — on every scroll (`handleScroll` → `syncOutline`,
  line 321-322) and on mount/resize.
- Comment counts: lines 79-87 (visible in read) build `Map<number, number>` keyed by heading
  `start`, incrementing per open comment (`comment.state !== 'open' → skip`) whose line falls in
  that section (`sectionForLine`). Rendered as `.rendered-outline__comment-count` only `v-if`
  count `> 0` (`RenderedOutline.vue:29-32`).
- Base/Head changed dots independently: `outlineBaseChanged`/`outlineHeadChanged` (lines 91-104)
  each run `classifyBlockChange(..., 'base'|'head', props.changes)` per heading and collect the
  starts that changed on *that* side only; `RenderedOutline.vue:33-42` renders
  `.rendered-outline__changed-dot--base`/`--head` from the two independent sets.
- Click scrolls: `RenderedOutline.vue:26` emits `select`; `RenderedMarkdownView.vue:389`
  `@select="(heading) => scrollToRange(heading.start + 1, heading.end)"` — the component's own
  existing scroll-to-range path, not a new one.
- Sticky, 180-240px width: `styles.css:2460-2468` — `.rendered-outline { position: sticky; top: 0;
  flex: 0 0 200px; ... }` — 200px is within the specified 180-240px range.
- Colors only from `styles.css` tokens: every color declaration in the new `.rendered-outline*`
  / `.reading-width-menu*` rules (`styles.css:994-1026,2460-2528`) uses `var(--...)` — grepped,
  no hardcoded hex/named colors introduced.
- Fold below 820px: `RenderedMarkdownView.vue:357-361` — `ResizeObserver` on the scroller sets
  `outlineFolded.value = (entries[0]?.contentRect.width ?? 0) < 820`; mirrored in CSS at
  `styles.css:2520-2527` (`@container (max-width: 820px)` hides `.rendered-outline`,
  collapses `.rendered-markdown__layout` to block). Always-true-in-side-by-side is structurally
  guaranteed: `DiffWorkspace.vue` only attaches `@outline-update` to the **Head** pane in
  side-by-side (line 626 on the Head mount; the Base mount at lines 581-603 has no
  `@outline-update` listener), so exactly one pane's fold/active-section state is ever relayed —
  matches the plan's "Head instance in side-by-side" primary-source design and avoids a
  base/head race.
- Breadcrumb fallback: `Breadcrumbs.vue:19` `showSectionCrumb = folded === true && activeSection
  !== undefined`; section crumb button (lines 111-120) opens a `role="menu"` listing every
  heading with `"{text} · line {start + 1}"` (line 137); `selectHeading` emits `select` consumed
  by `App.vue` → `diffWorkspace.value?.scrollToHeading(...)` (threaded via
  `DiffWorkspace.vue:370-377` `defineExpose`).
- e2e: `tests/e2e/rendered-markdown-preview.spec.ts:282` ("D-03: sticky outline tracks the active
  section and folds into a breadcrumb section picker below 820px") exercises both the folded
  (side-by-side, `.rendered-outline:visible` count 0, breadcrumb menu lists/selects headings) and
  unfolded (single-pane, `aria-current` moves on scroll) states. Passes (see Commands).
- `DESIGN.md:51` documents the new 820px breakpoint in the "## Responsive behavior" section,
  after the existing NARROW-01 bullet.

## Must-have: no protocol/persistence changes

**VERIFIED** — see D-01 section above (`git diff --stat` scope) and D-02 section (no
storage writes for either `readingWidth` or the default-view choice; `fileModeByFileId` persists
only the pre-existing explicit per-file toggle, in memory only, same as before this plan).

## Must-have: README.md / DESIGN.md / todo move

**VERIFIED.**

- `README.md:133-135` — "### Toggle Markdown rendering" section expanded with the full
  default-view matrix in prose.
- `DESIGN.md:51` — new bullet in "## Responsive behavior" documenting the 820px container-query
  breakpoint.
- `.planning/todos/pending/default-rendered-markdown-for-artifacts.md` no longer exists;
  `.planning/todos/completed/default-rendered-markdown-for-artifacts.md` exists (869B, confirmed
  via directory listing).

## No stubs/TODOs/placeholders

Grepped every file in `files_modified` under `src/web/` for `TODO|FIXME|not implemented
|placeholder|stub` — **no matches**.

## Commands run (this verification pass)

| Command | Result |
|---|---|
| `npx vitest run tests/unit/markdown-view-default.test.ts tests/unit/reading-width.test.ts tests/unit/rendered-markdown-blocks.test.ts` | 35 passed, 0 failed |
| `npm run typecheck:web` (`vue-tsc --noEmit --project tsconfig.web.json`) | clean, no errors |
| `npm run test:unit` (`node scripts/run-focused-vitest.mjs tests/unit` — **full** unit suite, 49 files) | 501 passed, 0 failed |
| `npm run typecheck:tests` (`tsc --noEmit --project tsconfig.test.json && vue-tsc --noEmit --project tsconfig.web.test.json`) | clean, no errors |
| `npm run build:web` (`vite build`) | built clean (pre-existing >500KB chunk-size warning only) |
| `npx playwright test tests/e2e/rendered-markdown-preview.spec.ts` | 4 passed, 0 failed (pre-existing toggle test + comment-anchoring test + both new D-02/D-03 tests) |

No failures were observed, so no pre-existing-vs-regression triage against `1b2cb5b` was needed.

## Human-check items (not machine-verifiable)

- **Visual check at 1600px+**: confirm the 200px `.rendered-outline` column reads as a comfortable
  margin (not cramped) beside the 35em-default `.rendered-markdown__doc` column on a 1600px+
  single-pane window, and that the Comfortable/Narrow/Wide/Full presets visually match the
  intended ~75/~60/~95/pane-width character counts at 14px.
- **Visual check of `aria-current` border/accent styling**: `.rendered-outline__item[aria-current="true"]`
  uses `border-left: 2px solid var(--interactive-accent)` — confirm this reads clearly against
  `--surface-panel`/`--text-muted` in both light/dark themes (not exercised by any automated test).
- **Keyboard-only pass**: Tab to the Reading-width button, `Enter`/`Space` to open, Arrow keys to
  move through `menuitemradio` items, `Escape` to close and refocus the button — covered in code
  (mirrors `ViewOptionsMenu.vue`'s pattern) but not asserted by an automated a11y test in this
  plan's e2e additions.

## Deviations noted (from SUMMARY.md, independently confirmed benign)

- `RenderedOutline.vue`'s `aria-current` compares `heading.start === active.start` rather than
  object identity — confirmed correct: `activeHeading` is built via spread in `syncOutline`, so a
  reference check would never match. Verified by reading `RenderedMarkdownView.vue:313-317` and
  `RenderedOutline.vue:25`.
- D-03's e2e test extends `docs/added-note.md` with extra headings via `fixture.write()` +
  `fixture.git(['add','-A'])`/`commit` rather than editing the shared `markdownPreview` fixture
  content — confirmed this file is outside `files_modified` and outside the shared fixture's
  byte-diff-tested lines, so this was the correct choice, not a shortcut.
