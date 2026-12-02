import {
  DraftMutationSchema,
  ReviewDraftV1Schema,
  type DraftMutation,
  type ReplyAuthor,
  type ReviewDraftV1,
} from '../contracts/draft.js';

export type DraftMutationFailureKind = 'invalidTarget' | 'illegalTransition' | 'threadHasReplies' | 'replyLimitExceeded';

export type DraftMutationApplication =
  | Readonly<{ readonly kind: 'applied'; readonly draft: ReviewDraftV1 }>
  | Readonly<{ readonly kind: DraftMutationFailureKind }>;

const MAX_REPLIES_PER_THREAD = 500;

export function applyDraftMutation(
  current: ReviewDraftV1,
  input: DraftMutation,
  timestamp: string,
  replyAuthor?: ReplyAuthor,
): DraftMutationApplication {
  const mutation = DraftMutationSchema.parse(input);

  if (mutation.type === 'addComment') {
    if (current.comments.some((comment) => comment.anchor.uniqueKey === mutation.anchor.uniqueKey)) {
      return Object.freeze({ kind: 'invalidTarget' });
    }
    return Object.freeze({
      kind: 'applied',
      draft: ReviewDraftV1Schema.parse({
        ...current,
        comments: [
          ...current.comments,
          {
            id: mutation.commentId,
            state: 'open',
            body: mutation.body,
            anchor: mutation.anchor,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
      }),
    });
  }

  if (mutation.type === 'setSummary') {
    return Object.freeze({
      kind: 'applied',
      draft: ReviewDraftV1Schema.parse({ ...current, summary: mutation.markdown }),
    });
  }

  const comment = current.comments.find((candidate) => candidate.id === mutation.commentId);
  if (comment === undefined) {
    return Object.freeze({ kind: 'invalidTarget' });
  }

  switch (mutation.type) {
    case 'editComment':
      if ((comment.replies?.length ?? 0) > 0) {
        return Object.freeze({ kind: 'threadHasReplies' });
      }
      return Object.freeze({
        kind: 'applied',
        draft: ReviewDraftV1Schema.parse({
          ...current,
          comments: current.comments.map((candidate) =>
            candidate.id === comment.id ? { ...candidate, body: mutation.body, updatedAt: timestamp } : candidate,
          ),
        }),
      });
    case 'deleteComment':
      if ((comment.replies?.length ?? 0) > 0) {
        return Object.freeze({ kind: 'threadHasReplies' });
      }
      return Object.freeze({
        kind: 'applied',
        draft: ReviewDraftV1Schema.parse({
          ...current,
          comments: current.comments.filter((candidate) => candidate.id !== comment.id),
        }),
      });
    case 'resolveComment':
      if (comment.state !== 'open') {
        return Object.freeze({ kind: 'illegalTransition' });
      }
      return Object.freeze({
        kind: 'applied',
        draft: ReviewDraftV1Schema.parse({
          ...current,
          comments: current.comments.map((candidate) =>
            candidate.id === comment.id
              ? { ...candidate, state: 'resolved', updatedAt: timestamp, resolvedAt: timestamp }
              : candidate,
          ),
        }),
      });
    case 'reopenComment':
      if (comment.state !== 'resolved') {
        return Object.freeze({ kind: 'illegalTransition' });
      }
      return Object.freeze({
        kind: 'applied',
        draft: ReviewDraftV1Schema.parse({
          ...current,
          comments: current.comments.map((candidate) => {
            if (candidate.id !== comment.id || candidate.state !== 'resolved') {
              return candidate;
            }
            const { resolvedAt: _resolvedAt, ...reopened } = candidate;
            return { ...reopened, state: 'open' as const, updatedAt: timestamp };
          }),
        }),
      });
    case 'addReply': {
      if (replyAuthor === undefined) {
        throw new Error('addReply requires a trusted replyAuthor.');
      }
      const existsOnAnotherThread = current.comments.some(
        (candidate) => candidate.id !== comment.id && (candidate.replies ?? []).some((reply) => reply.id === mutation.replyId),
      );
      if (existsOnAnotherThread) {
        return Object.freeze({ kind: 'invalidTarget' });
      }
      const replies = comment.replies ?? [];
      if (replies.some((reply) => reply.id === mutation.replyId)) {
        // Idempotent retry (D-01): return `current` itself. Callers detect the no-op by
        // reference and must neither consume a revision nor rewrite the draft.
        return Object.freeze({ kind: 'applied', draft: current });
      }
      if (replies.length >= MAX_REPLIES_PER_THREAD) {
        return Object.freeze({ kind: 'replyLimitExceeded' });
      }
      const newReply = { id: mutation.replyId, author: replyAuthor, body: mutation.body, createdAt: timestamp };
      const updatedReplies = [...replies, newReply];
      return Object.freeze({
        kind: 'applied',
        draft: ReviewDraftV1Schema.parse({
          ...current,
          comments: current.comments.map((candidate) => {
            if (candidate.id !== comment.id) {
              return candidate;
            }
            if (candidate.state === 'resolved' && replyAuthor === 'developer') {
              const { resolvedAt: _resolvedAt, ...reopened } = candidate;
              return { ...reopened, state: 'open' as const, updatedAt: timestamp, replies: updatedReplies };
            }
            return { ...candidate, updatedAt: timestamp, replies: updatedReplies };
          }),
        }),
      });
    }
    default: {
      const exhaustive: never = mutation;
      throw new Error(`Unhandled mutation type: ${(exhaustive as DraftMutation).type}`);
    }
  }
}
