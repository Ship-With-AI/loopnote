---
title: Rendered Markdown as the default view for artifacts
date: 2026-11-10
context: Exploration of opening Markdown in the rendered preview without a manual toggle
---

# Rendered Markdown as the Default View for Artifacts

## Observations

- Phase 16 (v2.0) shipped the Source/Rendered toggle with block-anchored comments (`endLine`); it survived the v2.1 workbench redesign.
- The view mode lives in memory per file (`fileModeByFileId` in `src/web/App.vue`) and `activeFileMode` falls back to `'source'`, so every launch and every file opens in Source.
- Reviewing agent-written documents (plans, docs, READMEs) means reading them as documents; the extra click on every file is friction.
- Diffs of existing Markdown still need Source: the line-level change is what is under review.

## Decision

Choose the default view from the review context, not one global setting:

| Context | Default |
|---|---|
| Standalone file/glob review (CLI paths) | Rendered |
| Agent stdin `files` request | Rendered |
| Uncommitted review, Markdown file newly added | Rendered |
| Uncommitted review, Markdown file modified | Source |
| Branch/worktree diff | Source |

- The per-file toggle stays; a user choice overrides the default for that file in the session.
- No protocol change: no `view` field on the stdin request, no new request or export version.
- No persisted preference for now (rejected: sticky per-repo choice in `.loopnote/`; revisit only if re-toggling becomes a complaint).
