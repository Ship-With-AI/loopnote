import { describe, expect, it } from 'vitest';

import type { LivenessDisplay } from '../../src/web/model/conversation-liveness.js';
import {
  emphasisLabel,
  livenessItemProps,
  openCommentSegment,
  staleCommentSegment,
} from '../../src/web/components/workbench/StatusBar.vue';

describe('openCommentSegment', () => {
  it('renders the bare count with no word when zero', () => {
    expect(openCommentSegment(0)).toBe('0');
  });

  it('renders "N open" for a non-zero count, never pluralized', () => {
    expect(openCommentSegment(2)).toBe('2 open');
    expect(openCommentSegment(1)).toBe('1 open');
  });
});

describe('staleCommentSegment', () => {
  it('is undefined when there are no stale comments', () => {
    expect(staleCommentSegment(0)).toBeUndefined();
  });

  it('renders "N stale" for a non-zero count, never pluralized', () => {
    expect(staleCommentSegment(1)).toBe('1 stale');
    expect(staleCommentSegment(3)).toBe('3 stale');
  });
});

describe('emphasisLabel', () => {
  it('reads "Export" when not attached', () => {
    expect(emphasisLabel(undefined)).toBe('Export');
  });

  it('reads "Finish review" while waiting', () => {
    expect(emphasisLabel('waiting')).toBe('Finish review');
  });

  it('reads "Finishing…" while finishing', () => {
    expect(emphasisLabel('finishing')).toBe('Finishing…');
  });

  it('reads "Finished" once completed', () => {
    expect(emphasisLabel('completed')).toBe('Finished');
  });
});

describe('livenessItemProps', () => {
  it('renders nothing before the first successful payload', () => {
    expect(livenessItemProps({ kind: 'none' })).toBeUndefined();
  });

  it('carries the exact-time title while listening', () => {
    const display: LivenessDisplay = {
      kind: 'listening',
      label: 'Agent listening · checked just now',
      title: '12/3/2026, 12:00:00 PM',
      relative: 'just now',
    };
    expect(livenessItemProps(display)).toEqual({
      label: 'Agent listening · checked just now',
      title: '12/3/2026, 12:00:00 PM',
    });
  });

  it('carries the exact-time title while not listening', () => {
    const display: LivenessDisplay = {
      kind: 'not-listening',
      label: 'Agent not listening (last checked 4 min ago)',
      title: '12/3/2026, 11:56:00 PM',
      relative: '4 min ago',
    };
    expect(livenessItemProps(display)).toEqual({
      label: 'Agent not listening (last checked 4 min ago)',
      title: '12/3/2026, 11:56:00 PM',
    });
  });

  it('carries no title for never-connected or unavailable', () => {
    expect(livenessItemProps({ kind: 'never-connected', label: 'Agent hasn’t connected yet' })).toEqual({
      label: 'Agent hasn’t connected yet',
    });
    expect(livenessItemProps({ kind: 'unavailable', label: 'Agent status unavailable' })).toEqual({
      label: 'Agent status unavailable',
    });
  });
});
