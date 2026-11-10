import type { ChangedFileStatusKind } from '../../contracts/comparison.js';

/**
 * D-01: true when `path`'s extension is case-insensitively `.md` or `.markdown`.
 * Shared by `App.vue`'s default-view decision and `EditorTitle.vue`'s Source/Rendered
 * toggle visibility so the two checks can never drift apart.
 */
export function isMarkdownPath(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

/**
 * D-01's three review-context buckets the default-view matrix switches on:
 * `'standalone'` covers both standalone CLI file/glob review and agent stdin `files`
 * requests (both carry `sourceKind: 'standalone'` server-side); `'uncommitted'` covers
 * staged/unstaged/worktree reviews; `'other'` covers branch/worktree range diffs and
 * exact-patch review alike.
 */
export type MarkdownViewSession = 'standalone' | 'uncommitted' | 'other';

export type MarkdownViewContext = Readonly<{
  isMarkdownPath: boolean;
  session: MarkdownViewSession;
  fileStatusKind?: ChangedFileStatusKind;
}>;

/**
 * D-01: picks the default Source/Rendered view for a file from its review context, per
 * `.planning/notes/markdown-rendered-default.md`'s five-row matrix. Non-Markdown files are
 * always Source. A standalone review defaults every Markdown file to Rendered. An uncommitted
 * review defaults a newly `added` Markdown file to Rendered and every other status kind
 * (`modified`, `deleted`, `copied`, `type-changed`, `unsupported`, `renamed`) to Source. Every
 * other session (`'other'`) always defaults to Source. The per-file Source/Rendered toggle
 * (`setFileMode` in `App.vue`) always overrides this default for the rest of the session.
 */
export function defaultFileMode(context: MarkdownViewContext): 'source' | 'rendered' {
  if (!context.isMarkdownPath) return 'source';
  switch (context.session) {
    case 'standalone':
      return 'rendered';
    case 'uncommitted':
      return context.fileStatusKind === 'added' ? 'rendered' : 'source';
    case 'other':
      return 'source';
  }
}
