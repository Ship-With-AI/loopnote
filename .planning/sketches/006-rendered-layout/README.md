---
sketch: 006
name: rendered-layout
question: "What surrounds the rendered Markdown column in the editor once prose is capped?"
winner: "B"
tags: [markdown, rendered, layout, outline, navigation]
---

# Sketch 006: Rendered Layout

## Design Question

Capping the prose at a reading measure (sketch 005) leaves free width in the editor on any screen above ~1100px. Should that space stay empty, carry navigation for long agent-written documents, or show the source next to the rendering?

## How to View

open .planning/sketches/006-rendered-layout/index.html

(If `../themes/default.css` does not load from `file://`, serve the folder: `python3 -m http.server -d .planning/sketches` and open `/006-rendered-layout/`.)

## Variants

All three use the 005 A column (~75 characters, left-aligned).

- **A: Rendered only**: the column and an empty right margin. Navigation is scrolling plus the existing Source toggle. Least resistance: today's `RenderedMarkdownView` with a `max-width`.
- **B: Rendered + outline**: a sticky heading outline in the right margin shows the active section, comment counts per section and changed-section dots in Base | Head. When the pane is narrower than ~820px (side-by-side), the outline folds into a breadcrumb section picker (`PLAN.md › Default matrix ⌄`).
- **C: Source | Rendered**: single-file review shows Monaco-style source and the rendered column side by side. Hovering a rendered block highlights its source lines (the same `start`/`endLine` anchor comments use), clicking a source line jumps to its block, and scrolling syncs by block. Base | Head falls back to A, because the diff already is the source view.

## What to Look For

- Scroll `PLAN.md` (56 lines) with B's outline: does the active-section marker and the comment count earn the margin, or is it noise for a one-screen document?
- Switch to Base | Head in B: is the breadcrumb section picker enough when the outline has no room?
- C: is seeing the raw lines useful while reviewing an agent's document (e.g. checking table syntax or front matter), or does it halve the reading width for little gain?
- Comments: the hover `+` and threads should behave the same in every variant.
