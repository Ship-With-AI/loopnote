import { describe, expect, test } from 'vitest';

import type { ReviewCommentProjection, ReviewReplyProjection } from '../../src/web/model/comment-groups.js';
import { applyUnreadTick, clearUnreadThread } from '../../src/web/model/unread-threads.js';

const comment = (overrides: Partial<ReviewCommentProjection>): ReviewCommentProjection => ({
  id: 'comment_00000000-0000-4000-8000-000000000001',
  state: 'open',
  body: 'Review this.',
  side: 'head',
  line: 10,
  createdAt: '2026-07-22T00:00:00.000Z',
  path: { bytesBase64url: 'c3JjL2EudHM', display: 'src/a.ts' },
  ...overrides,
});

const reply = (overrides: Partial<ReviewReplyProjection>): ReviewReplyProjection => ({
  id: 'reply_00000000-0000-4000-8000-000000000001',
  author: 'agent',
  body: 'Looks good.',
  createdAt: '2026-07-22T00:01:00.000Z',
  ...overrides,
});

const noneViewed = new Set<string>();
const noneUnread = new Set<string>();

describe('applyUnreadTick', () => {
  test('marks a thread unread when an agent reply arrives and the thread is not viewed', () => {
    const previous = [comment({ id: 'c1', side: 'base', line: 4 })];
    const next = [
      comment({ id: 'c1', side: 'base', line: 4, replies: [reply({ id: 'r1', author: 'agent' })] }),
    ];

    const result = applyUnreadTick(previous, next, noneViewed, noneUnread);

    expect(result.unread.has('c1')).toBe(true);
    expect(result.announcement).toBe('Agent replied in Base L4.');
  });

  test('never marks unread when the new reply is the developer\'s own', () => {
    const previous = [comment({ id: 'c1' })];
    const next = [
      comment({ id: 'c1', replies: [reply({ id: 'r1', author: 'developer' })] }),
    ];

    const result = applyUnreadTick(previous, next, noneViewed, noneUnread);

    expect(result.unread.has('c1')).toBe(false);
    expect(result.announcement).toBeUndefined();
  });

  test('does not mark unread when the thread gaining the agent reply is currently viewed', () => {
    const previous = [comment({ id: 'c1' })];
    const next = [
      comment({ id: 'c1', replies: [reply({ id: 'r1', author: 'agent' })] }),
    ];

    const result = applyUnreadTick(previous, next, new Set(['c1']), noneUnread);

    expect(result.unread.has('c1')).toBe(false);
    expect(result.announcement).toBeUndefined();
  });

  test('an already-unread thread that gains another agent reply stays marked once, not twice', () => {
    const previous = [
      comment({ id: 'c1', replies: [reply({ id: 'r1', author: 'agent' })] }),
    ];
    const next = [
      comment({
        id: 'c1',
        replies: [reply({ id: 'r1', author: 'agent' }), reply({ id: 'r2', author: 'agent' })],
      }),
    ];
    const alreadyUnread = new Set(['c1']);

    const result = applyUnreadTick(previous, next, noneViewed, alreadyUnread);

    expect(result.unread.size).toBe(1);
    expect(result.unread.has('c1')).toBe(true);
  });

  test('announces the single-thread location form when exactly one thread becomes unread', () => {
    const previous = [comment({ id: 'c1', side: 'head', line: 51 })];
    const next = [
      comment({ id: 'c1', side: 'head', line: 51, replies: [reply({ id: 'r1', author: 'agent' })] }),
    ];

    const result = applyUnreadTick(previous, next, noneViewed, noneUnread);

    expect(result.announcement).toBe('Agent replied in Head L51.');
  });

  test('announces the counted form when two or more threads become unread in one tick', () => {
    const previous = [comment({ id: 'c1' }), comment({ id: 'c2' })];
    const next = [
      comment({ id: 'c1', replies: [reply({ id: 'r1', author: 'agent' })] }),
      comment({ id: 'c2', replies: [reply({ id: 'r2', author: 'agent' })] }),
    ];

    const result = applyUnreadTick(previous, next, noneViewed, noneUnread);

    expect(result.unread.has('c1')).toBe(true);
    expect(result.unread.has('c2')).toBe(true);
    expect(result.announcement).toBe('Agent replied in 2 threads.');
  });

  test('returns the unread set unchanged by reference and no announcement when nothing changed', () => {
    const previous = [comment({ id: 'c1' })];
    const next = [comment({ id: 'c1' })];

    const result = applyUnreadTick(previous, next, noneViewed, noneUnread);

    expect(result.unread).toBe(noneUnread);
    expect(result.announcement).toBeUndefined();
  });
});

describe('clearUnreadThread', () => {
  test('removes exactly the given thread id from the set', () => {
    const unread = new Set(['c1', 'c2']);

    const next = clearUnreadThread(unread, 'c1');

    expect(next.has('c1')).toBe(false);
    expect(next.has('c2')).toBe(true);
  });

  test('returns the set unchanged by reference when the id was not a member', () => {
    const unread = new Set(['c1']);

    const next = clearUnreadThread(unread, 'c2');

    expect(next).toBe(unread);
  });
});
