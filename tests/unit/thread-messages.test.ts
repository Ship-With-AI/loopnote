import { describe, expect, it } from 'vitest';

import type { ReviewCommentProjection, ReviewReplyProjection } from '../../src/web/model/comment-groups.js';
import { hasUnseenReply, isWaitingForAgent, projectThreadMessages } from '../../src/web/model/thread-messages.js';

const path = { bytesBase64url: 'c3JjL2EudHM', display: 'src/a.ts' };

function reply(overrides: Partial<ReviewReplyProjection> & { id: string }): ReviewReplyProjection {
  return {
    author: 'agent',
    body: 'reply body',
    createdAt: '2026-07-21T00:01:00.000Z',
    ...overrides,
  };
}

function comment(overrides: Partial<ReviewCommentProjection> = {}): ReviewCommentProjection {
  return {
    id: 'comment_1',
    state: 'open',
    body: 'original body',
    side: 'head',
    line: 5,
    createdAt: '2026-07-21T00:00:00.000Z',
    path,
    ...overrides,
  };
}

describe('projectThreadMessages', () => {
  it('returns the original comment first, then replies in array order', () => {
    const messages = projectThreadMessages(comment({
      replies: [
        reply({ id: 'reply_1', author: 'developer', createdAt: '2026-07-21T00:01:00.000Z' }),
        reply({ id: 'reply_2', author: 'agent', createdAt: '2026-07-21T00:02:00.000Z' }),
      ],
    }));

    expect(messages.map((message) => message.id)).toEqual(['comment_1', 'reply_1', 'reply_2']);
    expect(messages[0]).toMatchObject({ kind: 'comment', author: 'developer', body: 'original body' });
    expect(messages[1]).toMatchObject({ kind: 'reply', author: 'developer' });
    expect(messages[2]).toMatchObject({ kind: 'reply', author: 'agent' });
  });

  it('returns only the original comment when there are no replies', () => {
    expect(projectThreadMessages(comment())).toEqual([
      { id: 'comment_1', kind: 'comment', author: 'developer', body: 'original body', createdAt: '2026-07-21T00:00:00.000Z' },
    ]);
  });
});

describe('hasUnseenReply', () => {
  it('is true for a resolved comment whose newest reply landed after resolvedAt', () => {
    expect(hasUnseenReply(comment({
      state: 'resolved',
      resolvedAt: '2026-07-21T00:01:00.000Z',
      replies: [reply({ id: 'reply_1', createdAt: '2026-07-21T00:02:00.000Z' })],
    }))).toBe(true);
  });

  it('is false for a resolved comment with no reply after resolvedAt', () => {
    expect(hasUnseenReply(comment({
      state: 'resolved',
      resolvedAt: '2026-07-21T00:03:00.000Z',
      replies: [reply({ id: 'reply_1', createdAt: '2026-07-21T00:02:00.000Z' })],
    }))).toBe(false);
  });

  it('is false for an open comment, regardless of its replies', () => {
    expect(hasUnseenReply(comment({
      state: 'open',
      replies: [reply({ id: 'reply_1', createdAt: '2026-07-21T00:02:00.000Z' })],
    }))).toBe(false);
  });
});

describe('isWaitingForAgent', () => {
  it('is true for an open comment with no replies at all', () => {
    expect(isWaitingForAgent(comment({ state: 'open' }))).toBe(true);
  });

  it('is true for an open comment whose newest reply is developer-authored', () => {
    expect(isWaitingForAgent(comment({
      state: 'open',
      replies: [
        reply({ id: 'reply_1', author: 'agent', createdAt: '2026-07-21T00:01:00.000Z' }),
        reply({ id: 'reply_2', author: 'developer', createdAt: '2026-07-21T00:02:00.000Z' }),
      ],
    }))).toBe(true);
  });

  it('is false for an open comment whose newest reply is agent-authored', () => {
    expect(isWaitingForAgent(comment({
      state: 'open',
      replies: [reply({ id: 'reply_1', author: 'agent', createdAt: '2026-07-21T00:01:00.000Z' })],
    }))).toBe(false);
  });

  it('is false for a resolved comment, regardless of its replies', () => {
    expect(isWaitingForAgent(comment({
      state: 'resolved',
      resolvedAt: '2026-07-21T00:03:00.000Z',
    }))).toBe(false);
  });
});
