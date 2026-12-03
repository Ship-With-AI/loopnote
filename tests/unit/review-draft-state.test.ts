import { expect, test } from 'vitest';

import { createReviewDraftState } from '../../src/web/model/review-draft-state.js';

const commentId = 'comment_00000000-0000-4000-8000-000000000001';

function draft(revision: number) {
  return { revision, summary: '', comments: [] } as const;
}

test('a background merge with an unchanged revision changes nothing and reports no merge', () => {
  const review = createReviewDraftState(draft(5));

  expect(review.observe(draft(5))).toBe(false);
  expect(review.snapshot().canonical.revision).toBe(5);
});

test('a background merge refuses while a mutation is pending, leaving the pending slot intact', () => {
  const review = createReviewDraftState(draft(5));
  expect(review.start('comment')).toBe(true);

  expect(review.observe(draft(6))).toBe(false);
  expect(review.snapshot().canonical.revision).toBe(5);
  expect(review.snapshot().pending).toBe('comment');
});

test('a background merge refuses while an unresolved conflict is held', () => {
  const review = createReviewDraftState(draft(5));
  review.conflict(draft(7), 5);

  expect(review.observe(draft(8))).toBe(false);
  expect(review.snapshot().canonical.revision).toBe(5);
  expect(review.snapshot().conflict).not.toBeNull();
});

test('a background merge with a newer revision and no work in flight replaces the canonical draft and reports a merge', () => {
  const review = createReviewDraftState(draft(5));

  expect(review.observe(draft(6))).toBe(true);
  expect(review.snapshot().canonical.revision).toBe(6);
});

test('a background merge leaves every comment buffer, the summary buffer and the retained values untouched', () => {
  const review = createReviewDraftState(draft(5));
  review.setSummaryBuffer('Unsaved summary');
  review.setCommentBuffer(commentId, 'Unsaved comment');

  expect(review.observe(draft(6))).toBe(true);

  const snapshot = review.snapshot();
  expect(snapshot.summaryBuffer).toBe('Unsaved summary');
  expect(snapshot.commentBuffers.get(commentId)).toBe('Unsaved comment');
  expect(snapshot.pending).toBeNull();
  expect(snapshot.conflict).toBeNull();
});
