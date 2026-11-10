---
status: complete
---

# 261110-l0w: Rendered Markdown default view, reading width, and outline

Three independent, already-sketched Rendered-Markdown improvements: D-01 (context-aware
default Source/Rendered view), D-02 (adjustable reading width), D-03 (sticky heading outline
with breadcrumb fallback).

## Commits

1. `eb40a65` — feat(quick-261110-l0w): default Markdown to Rendered by review context (D-01)
2. `7def33f` — feat(quick-261110-l0w): adjustable reading width for rendered Markdown (D-02)
3. `0a0be96` — feat(quick-261110-l0w): sticky rendered-Markdown outline with breadcrumb fallback (D-03)

## Files changed

**Task 1 (D-01):**
- `src/web/model/markdown-view-default.ts` (new) — `isMarkdownPath`, `defaultFileMode`
- `tests/unit/markdown-view-default.test.ts` (new)
- `src/web/App.vue` — `activeFileMode`'s fallback calls `defaultFileMode(...)`
- `src/web/components/workbench/EditorTitle.vue` — `isMarkdownFile` delegates to shared `isMarkdownPath`
- `README.md` — documents the default-view matrix
- `.planning/todos/pending/default-rendered-markdown-for-artifacts.md` → `.planning/todos/completed/`

**Task 2 (D-02):**
- `src/web/model/reading-width.ts` (new) — `READING_WIDTH_PRESETS`, `measureFor`, `cycleReadingWidth`
- `tests/unit/reading-width.test.ts` (new)
- `src/web/components/ReadingWidthMenu.vue` (new)
- `src/web/components/ui/UiIcon.vue` — new `reading-width` icon
- `src/web/components/workbench/EditorTitle.vue` — Reading-width button + menu
- `src/web/components/workbench/StatusBar.vue` — status-bar width item
- `src/web/components/DiffWorkspace.vue` — forwards `reading-width` to all three panes
- `src/web/components/RenderedMarkdownView.vue` — scroller/layout/doc restructure, `max-width` cap
- `src/web/App.vue` — `readingWidth` ref, `⌥Z` handler, wiring
- `src/web/styles.css` — `.rendered-markdown__layout`/`__doc`, `.reading-width-menu`
- `tests/e2e/rendered-markdown-preview.spec.ts` — width-cycling test

**Task 3 (D-03):**
- `src/web/model/rendered-markdown-blocks.ts` — `findActiveHeading`, `HeadingEntry` type
- `tests/unit/rendered-markdown-blocks.test.ts` — `findActiveHeading` coverage
- `src/web/components/workbench/RenderedOutline.vue` (new)
- `src/web/components/RenderedMarkdownView.vue` — headings/active-section tracking, 820px fold ResizeObserver, per-section comment counts and Base/Head changed dots
- `src/web/components/DiffWorkspace.vue` — relays primary pane's `outline-update`, exposes `scrollToHeading`
- `src/web/components/workbench/Breadcrumbs.vue` — folded-pane section crumb + heading menu
- `src/web/App.vue` — threads outline state into `Breadcrumbs`
- `src/web/styles.css` — `.rendered-outline` rules, 820px `@container` fold
- `DESIGN.md` — documents the new breakpoint
- `tests/e2e/rendered-markdown-preview.spec.ts` — outline/breadcrumb-fold test

## Verification run (actual results)

- `npx vitest run tests/unit/markdown-view-default.test.ts` — 7 passed
- `npx vitest run tests/unit/reading-width.test.ts` — 5 passed
- `npx vitest run tests/unit/rendered-markdown-blocks.test.ts` — 23 passed (includes pre-existing cases plus new `findActiveHeading` coverage)
- Combined run of all three above: 35 passed, 0 failed
- `npm run typecheck:web` (`vue-tsc --noEmit --project tsconfig.web.json`) — clean, no errors
- `npm run build:web` (`vite build`) — builds clean (pre-existing >500KB chunk-size warning only, unrelated to this change)
- `npx playwright test tests/e2e/rendered-markdown-preview.spec.ts` — 4 passed (the pre-existing toggle test and comment-anchoring test, plus the two new D-02/D-03 tests)

Also spot-checked (not required by the plan's `<verification>` list, but touched the shared
`RenderedMarkdownView.vue`/`styles.css`): `tests/e2e/rendered-markdown-security.spec.ts` (3
passed) and the Markdown-toggle test in `tests/e2e/live-region-announcements.spec.ts` (1
passed) — no regressions.

Per the plan's explicit instruction, the full `npm test` / `test:package*` /
`test:runtime-artifact*` suites were **not** run (none of the three tasks touch `src/cli/`,
`src/server/`, or packaging).

## Deviations from the plan

- **[Rule 3 — blocking issue] `tests/helpers/git-fixture.ts` left untouched; D-03's e2e test
  builds its own extra headings via `fixture.write()` + `fixture.git(['add','-A']); fixture.git(['commit', ...])`
  on top of the already-created fixture** instead of adding headings to the shared
  `markdownPreview` fixture content. The shared fixture's `docs/preview.md` only has one
  heading (`# Preview Heading`), and it isn't in this plan's `files_modified`; a separate
  `tests/unit/markdown-preview-fixture.test.ts`-style byte-diff test elsewhere asserts exact
  parity between `docs/preview.md`'s base/head content outside the shared lines list, so
  editing it directly would have risked breaking an unrelated test. The new test instead
  extends `docs/added-note.md` (already single-pane/added, owned only by this fixture call)
  with two extra headings after creation, scoped entirely inside the new e2e test.
- **[Rule 1 — bug fix] `RenderedOutline.vue`'s `aria-current` binding compares `heading.start === active.start`,
  not `heading === active`** as a literal object identity check would do. `activeHeading` is
  computed via a spread (`{ ...headings.value[index]!, top }`) inside `syncOutline()`, so it is
  never reference-equal to the corresponding entry in the `headings` array; a reference
  comparison would always render every item as inactive. Caught by the new e2e test, fixed
  before landing.
- **[Rule 1 — bug fix] The new D-03 e2e test asserts `.rendered-outline:visible` has count 0
  below 820px, not `.rendered-outline` (DOM count) has count 0.** The outline element is
  still present in the DOM (Vue renders it whenever `headings.length > 0`) and is hidden only
  via the `@container (max-width: 820px)` CSS rule, so a DOM-count assertion fails even when
  the feature works correctly.
- No other deviations. All three tasks' `must_haves` truths, artifacts, and key_links were
  implemented as specified.
