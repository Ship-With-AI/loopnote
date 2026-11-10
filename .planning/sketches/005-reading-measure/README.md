---
sketch: 005
name: reading-measure
question: "How wide should rendered Markdown prose run, and what happens to content wider than that?"
winner: "C"
tags: [markdown, rendered, typography, measure]
---

# Sketch 005: Reading Measure

## Design Question

Rendered Markdown currently fills the whole editor width (`.rendered-markdown` in `src/web/styles.css` has no `max-width`), so prose lines run 150+ characters on a wide screen. How wide should the prose column be, where does it sit in the editor, and what happens to tables and code blocks that need more room?

## How to View

open .planning/sketches/005-reading-measure/index.html

(If `../themes/default.css` does not load from `file://`, serve the folder: `python3 -m http.server -d .planning/sketches` and open `/005-reading-measure/`.)

## Variants

- **A: Fixed ~75 chars, left-aligned**: VS Code Markdown preview plus one `max-width`. Prose, tables and code share the column; wide tables and long code lines scroll inside it. Least resistance: one CSS rule on `.rendered-markdown`.
- **B: Centered ~72 chars, wide blocks break out**: prose sits in a centered column; tables and code blocks widen by up to ~15 chars each side, never past the pane. Threads stay at the prose width.
- **C: Adjustable, left-aligned**: A plus a Reading width control in the editor title (Narrow ~60 / Comfortable ~75 / Wide ~95 / Full), `⌥Z` cycles, status bar shows the setting.

Layout tabs switch between a standalone single pane and side-by-side Base | Head (modified file, changed blocks marked, threads on Head).

## What to Look For

- Turn on **Ruler** in the sketch toolbar: it outlines the prose column and prints the measured characters per line (also in the status bar).
- Try 1280 / 1600 / 1920 and toggle the side bar (`⌘B`). A wide empty right margin (A, C) vs. a centered page (B): which feels more like a review tool and less like a blog?
- Default matrix table and the `ts` code block: is scrolling inside the column (A) acceptable, or does the breakout (B) read better?
- Side-by-side: each pane is already narrower than the cap, so the measure matters mostly for standalone review.
- Hover a block for the `+`, add a comment: threads should sit at the same width as the prose.

## Measure note

The column is set in `em`, not `ch`. `ch` is the width of "0", about 1.3x the average glyph of the UI font, so a `72ch` cap measured ~95 characters per line in the first build.
