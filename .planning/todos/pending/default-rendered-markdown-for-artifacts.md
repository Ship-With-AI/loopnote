---
title: Default Markdown to Rendered for artifact reviews
date: 2026-11-10
priority: medium
---

# Default Markdown to Rendered for Artifact Reviews

Open Markdown files in the rendered preview when they are reviewed as documents, keep Source for diffs. Rationale: `.planning/notes/markdown-rendered-default.md`.

## Outcome

- Standalone file/glob review and agent stdin `files` requests open Markdown in Rendered.
- Uncommitted review opens newly added Markdown files in Rendered and modified ones in Source.
- Branch/worktree diffs keep Source as the default.
- Non-Markdown files are unaffected; the per-file Source/Rendered toggle still overrides the default within the session.
- Stdin protocol, request kinds, and export versions are unchanged.

## Starting point

- `src/web/App.vue`: `fileModeByFileId` / `activeFileMode` currently fall back to `'source'`.
