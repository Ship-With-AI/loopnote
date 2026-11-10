import { describe, expect, test } from 'vitest';

import { defaultFileMode, isMarkdownPath } from '../../src/web/model/markdown-view-default.js';

describe('isMarkdownPath', () => {
  test('matches .md and .markdown case-insensitively', () => {
    expect(isMarkdownPath('docs/plan.md')).toBe(true);
    expect(isMarkdownPath('NOTES.MARKDOWN')).toBe(true);
  });

  test('rejects non-Markdown paths', () => {
    expect(isMarkdownPath('src/app.ts')).toBe(false);
  });
});

describe('defaultFileMode', () => {
  test('non-Markdown files are always Source regardless of session', () => {
    expect(defaultFileMode({ isMarkdownPath: false, session: 'standalone' })).toBe('source');
    expect(defaultFileMode({ isMarkdownPath: false, session: 'uncommitted', fileStatusKind: 'added' })).toBe('source');
    expect(defaultFileMode({ isMarkdownPath: false, session: 'other' })).toBe('source');
  });

  test('standalone review defaults Markdown to Rendered (covers CLI file/glob review and agent stdin files requests)', () => {
    expect(defaultFileMode({ isMarkdownPath: true, session: 'standalone' })).toBe('rendered');
  });

  test('uncommitted review defaults a newly added Markdown file to Rendered', () => {
    expect(defaultFileMode({ isMarkdownPath: true, session: 'uncommitted', fileStatusKind: 'added' })).toBe('rendered');
  });

  test('uncommitted review defaults every other status kind to Source', () => {
    const otherKinds = ['modified', 'deleted', 'copied', 'type-changed', 'unsupported', 'renamed'] as const;
    for (const fileStatusKind of otherKinds) {
      expect(defaultFileMode({ isMarkdownPath: true, session: 'uncommitted', fileStatusKind })).toBe('source');
    }
  });

  test('branch/worktree diffs and exact-patch reviews default Markdown to Source', () => {
    expect(defaultFileMode({ isMarkdownPath: true, session: 'other' })).toBe('source');
  });
});
