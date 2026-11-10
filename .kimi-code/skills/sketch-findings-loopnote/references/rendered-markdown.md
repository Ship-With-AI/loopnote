# Rendered Markdown

## Design Decisions

- **Cap the prose, left-aligned.** Rendered Markdown reads in a column capped at `35em` of the 14px prose font (~75 characters per line), aligned to the left edge of the pane like the VS Code Markdown preview. Today `.rendered-markdown` in `src/web/styles.css` has no `max-width`, so prose runs the full editor width (150+ characters on a wide screen). A centered "page" column (005 B) read like a blog, not a review tool.
- **Measure in `em`, never `ch`.** `ch` is the width of "0", about 1.3x the average glyph of the UI font: a `72ch` cap measured ~95 characters per line. Every width preset below is in `em` and was checked with the sketch's Ruler (characters per line of the first paragraph).
- **Reading width is adjustable (005 C).** An icon button in the editor-title actions opens a "Reading width" menu; `⌥Z` cycles; a status-bar item shows the current preset and also cycles on click. The width applies to the rendered view only; Source stays Monaco.

  | Preset | `--measure` | ≈ chars/line (14px) |
  |---|---|---|
  | Narrow | `28em` | ~60 |
  | Comfortable (default) | `35em` | ~75 |
  | Wide | `44em` | ~95 |
  | Full width | none | pane width |

  Whether the choice persists beyond the session is open; the 2026-11-10 explore session rejected persisting the Source/Rendered choice, so default to session-only.
- **Everything shares the column.** Tables and code blocks stay at the prose width and scroll horizontally inside it; comment threads and the composer use the same width. The breakout variant (wide blocks spilling past the column, 005 B) was rejected.
- **VS Code preview typography with Loopnote tokens.** Prose 14px / 22px; h1 26px and h2 19px, both with a 1px `--border-default` bottom rule; h3 16px; 14px block gap, 22px before headings; inline code 12.5px mono on `--surface-raised`; `pre` on `--surface-panel` with 1px border and `--radius-control`, code font and line height from the code tokens; blockquote 3px `--border-control` left rule in `--text-muted`; tables 13px/20px with `--surface-panel` header cells; YAML front matter as a muted 12px mono key/value table; task lists render disabled checkboxes with `accent-color: var(--interactive-accent-emphasis)`.
- **Block affordances stay as shipped in Phase 16.** Each top-level block is a commentable unit anchored to its source line range (`start`/`endLine`): a 2px left bar on hover (`--border-control`), status colors for changed/added/removed blocks, accent for commented blocks, and an 18px `+` button in the left gutter on hover/focus.
- **Outline in the free margin (006 B).** The width freed by the cap holds a sticky "Outline" view (180–240px) to the right of the column: headings indented 12px per level, 22px rows in `--font-size-meta`, a 1px `--border-default` rail with a 2px accent bar on the active section, a comment-count badge per section, and a status dot on sections that changed (Base | Head). Clicking a heading scrolls its block to the top. The active section is the last heading whose top passed 24px from the top of the scroller.
- **Narrow panes fold the outline into the breadcrumbs.** Below ~820px of pane width (container query on the scroller; always true in side-by-side Base | Head), the outline hides and the breadcrumb gains a section crumb (`PLAN.md › Default matrix ⌄`) that tracks the active section and opens a heading menu with line numbers.

## CSS Patterns

```css
/* rendered column: VS Code preview + a measure (map sketch names to styles.css tokens) */
.rendered-markdown { container-type: inline-size; overflow: auto; }
.rendered-markdown__doc {
  --measure: 35em;                       /* Comfortable; Narrow 28em, Wide 44em, Full: max-width none */
  font-size: 14px; line-height: 22px;
  max-width: calc(var(--measure) + 64px); /* + gutter for the + button and padding */
  padding: 20px 28px 96px 36px;
  position: relative;
}
.rendered-markdown__doc[data-width="full"] { max-width: none; }
.tbl-wrap, .rendered-markdown pre { overflow-x: auto; } /* wide content scrolls inside the column */

/* outline beside the column, folds away when the pane is narrow */
.rendered-markdown__layout {
  display: grid;
  grid-template-columns: minmax(0, 554px) minmax(180px, 240px); /* 554 = 35em * 14px + 64 */
  column-gap: 16px; align-items: start;
}
.rendered-outline { position: sticky; top: 0; padding: 20px 12px 24px 0; font-size: var(--font-size-metadata); line-height: 20px; }
.rendered-outline__item { min-height: 22px; border-left: 1px solid var(--border-default); color: var(--text-muted); }
.rendered-outline__item:hover { color: var(--text-primary); background: var(--surface-hover); }
.rendered-outline__item[aria-current="true"] { color: var(--text-primary); border-left: 2px solid var(--interactive-accent); margin-left: -1px; }
@container (max-width: 820px) {
  .rendered-markdown__layout { display: block; }
  .rendered-outline { display: none; }   /* breadcrumb section picker takes over */
}
```

When the preset changes, the grid's first track must follow `--measure` (e.g. `minmax(0, calc(var(--measure) + 64px))` with the em resolved at 14px).

## HTML Structures

```html
<!-- editor title actions: view toggle, then reading width -->
<div class="seg" role="group" aria-label="View"><button>Source</button><button aria-pressed="true">Rendered</button></div>
<button class="icon-btn" title="Reading width (⌥Z cycles)" aria-haspopup="menu"><svg class="i"><!-- double arrow --></svg></button>
<!-- menu: "Reading width" header, Narrow ~60 / Comfortable ~75 / Wide ~95 / Full width, check on current -->

<!-- breadcrumbs, narrow pane only -->
<span class="crumb-sec" role="button" aria-haspopup="menu">› <span>Default matrix</span> ⌄</span>

<!-- scroller -->
<div class="rendered-markdown">
  <div class="rendered-markdown__layout">
    <div class="rendered-markdown__doc" data-width="comfortable">
      <div class="rendered-block" data-start="12" data-end="12"><button class="add" aria-label="Comment on Paragraph L12">+</button><p>…</p></div>
      <!-- thread / composer mounted after the block, same width -->
    </div>
    <nav class="rendered-outline" aria-label="Outline">
      <div class="label">Outline</div>
      <a class="rendered-outline__item" data-goto="10" style="padding-left:22px">Objective <span class="cbadge"><svg class="i"><!-- comment --></svg>1</span></a>
    </nav>
  </div>
</div>

<!-- status bar -->
<button class="sb-item">Width: ~75 chars</button>
```

## What to Avoid

- Uncapped prose (today's state) and caps written in `ch`.
- A centered page column with breakout tables/code (005 B): it reads as a blog layout and floats away from the side bar.
- A fixed cap with no control (005 A): wide monitors and dense tables need an escape hatch to Wide/Full.
- Source next to rendered as the default single-file layout (006 C): it halves the reading width; the Source toggle already covers checking raw syntax.
- Leaving the freed margin empty (006 A) on long agent documents; and squeezing the outline into side-by-side panes (it folds into the breadcrumb instead).

## Origin

Synthesized from sketches: 005, 006
Source files available in: sources/005-reading-measure/, sources/006-rendered-layout/
