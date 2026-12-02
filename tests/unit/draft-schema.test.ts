import { describe, expect, test } from 'vitest';

import {
  DraftMutationSchema,
  ReplyIdSchema,
  ReviewDraftV1Schema,
  type ReviewDraftV1,
} from '../../src/contracts/draft.js';

const objectId = 'a'.repeat(40);
const commentId = 'comment_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function anchor() {
  return {
    version: 'durable-anchor-v1' as const,
    path: {
      utf8: 'src/review.ts',
      display: 'src/review.ts',
      bytesBase64url: 'c3JjL3Jldmlldy50cw',
    },
    safeDisplayPath: 'src/review.ts',
    side: 'head' as const,
    line: 1,
    blobOid: objectId,
    selectedText: 'after',
    context: {
      before: [],
      target: { line: 1, text: 'after' },
      after: [],
    },
    contextHash: { algorithm: 'sha256-v1' as const, value: 'b'.repeat(64) },
    uniqueKey: 'c'.repeat(64),
  };
}

function draftWithComment(comment: Record<string, unknown>): unknown {
  return {
    schemaVersion: 1,
    comparison: {
      baseCommitOid: objectId,
      headCommitOid: 'b'.repeat(40),
      mergeBaseOid: 'c'.repeat(40),
    },
    revision: 4,
    summary: '',
    comments: [comment],
  };
}

function baseComment(): Record<string, unknown> {
  return {
    id: commentId,
    state: 'open' as const,
    body: 'Original body',
    anchor: anchor(),
    createdAt: '2026-07-22T08:00:00.000Z',
    updatedAt: '2026-07-22T08:00:00.000Z',
  };
}

function reply(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: 'reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    author: 'developer' as const,
    body: 'A reply',
    createdAt: '2026-07-22T08:05:00.000Z',
    ...overrides,
  };
}

describe('reply schema', () => {
  test('a comment with no replies round-trips with no replies key present', () => {
    const parsed = ReviewDraftV1Schema.parse(draftWithComment(baseComment())) as ReviewDraftV1;
    const parsedComment = parsed.comments[0] as unknown as Record<string, unknown>;
    expect('replies' in parsedComment).toBe(false);
  });

  test('a comment with one reply parses with the exact reply shape', () => {
    const parsed = ReviewDraftV1Schema.parse(
      draftWithComment({ ...baseComment(), replies: [reply()] }),
    ) as ReviewDraftV1;
    const parsedComment = parsed.comments[0] as unknown as Record<string, unknown>;
    expect(parsedComment.replies).toEqual([reply()]);
  });

  test('rejects a reply carrying an unknown key', () => {
    const result = ReviewDraftV1Schema.safeParse(
      draftWithComment({ ...baseComment(), replies: [{ ...reply(), unexpected: true }] }),
    );
    expect(result.success).toBe(false);
  });

  test('rejects duplicate reply ids within one thread', () => {
    const result = ReviewDraftV1Schema.safeParse(
      draftWithComment({
        ...baseComment(),
        replies: [reply(), reply({ createdAt: '2026-07-22T08:06:00.000Z' })],
      }),
    );
    expect(result.success).toBe(false);
  });

  test('rejects out-of-order createdAt within one thread', () => {
    const result = ReviewDraftV1Schema.safeParse(
      draftWithComment({
        ...baseComment(),
        replies: [
          reply({ id: 'reply_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', createdAt: '2026-07-22T08:10:00.000Z' }),
          reply({ id: 'reply_cccccccc-cccc-4ccc-8ccc-cccccccccccc', createdAt: '2026-07-22T08:05:00.000Z' }),
        ],
      }),
    );
    expect(result.success).toBe(false);
  });

  test('ReplyIdSchema rejects a comment_ prefixed id', () => {
    expect(ReplyIdSchema.safeParse(commentId).success).toBe(false);
    expect(ReplyIdSchema.safeParse('reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa').success).toBe(true);
  });

  test('DraftMutationSchema accepts addReply and rejects an addReply payload carrying author', () => {
    const payload = {
      type: 'addReply' as const,
      commentId,
      replyId: 'reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      body: 'Agent answer',
    };
    expect(DraftMutationSchema.safeParse(payload).success).toBe(true);
    expect(
      DraftMutationSchema.safeParse({ ...payload, author: 'agent' }).success,
    ).toBe(false);
  });
});
