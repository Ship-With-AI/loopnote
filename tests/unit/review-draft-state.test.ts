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

test('a background merge refuses a revision older than the canonical one, leaving an already-accepted newer draft intact', () => {
  const review = createReviewDraftState(draft(5));
  review.accept({ revision: 6, summary: 'Accepted after the poll read was issued', comments: [] });

  // The poll's `getDraft()` was issued before the mutation above and resolves
  // after it: merging it would un-send the developer's own just-accepted work.
  expect(review.observe(draft(5))).toBe(false);

  const snapshot = review.snapshot();
  expect(snapshot.canonical.revision).toBe(6);
  expect(snapshot.canonical.summary).toBe('Accepted after the poll read was issued');
});

test('a draft recovery restarts the revision counter at zero through a fresh state, and the next poll merges from there', () => {
  // `/api/draft/recover` is applied by `acceptRecoveredDraft()` →
  // `initializeReviewDraft()`, which builds a new state from the recovered
  // draft — the reset never reaches `observe()`, so the strictly-newer rule
  // above can never strand a recovered session.
  const recovered = createReviewDraftState({ revision: 0, summary: 'Recovered', comments: [] });
  expect(recovered.snapshot().canonical.revision).toBe(0);

  expect(recovered.observe({ revision: 1, summary: 'First save after recovery', comments: [] })).toBe(true);
  expect(recovered.snapshot().canonical.summary).toBe('First save after recovery');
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
