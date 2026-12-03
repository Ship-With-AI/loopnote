export type ThreadMessageKind = 'comment' | 'reply';

export type ThreadMessage = Readonly<{
  id: string;
  kind: ThreadMessageKind;
  author: 'developer' | 'agent';
  body: string;
  createdAt: string;
}>;

/**
 * The minimal shape every predicate and projection below needs — deliberately
 * structural (not imported from `workspace-state.ts` or `comment-groups.ts`)
 * so both `WorkspaceComment` and `ReviewCommentProjection` satisfy it without
 * this module depending on either call site's extra fields (`fileId`,
 * `path`, `status`, …).
 */
export type ThreadLike = Readonly<{
  id: string;
  state: 'open' | 'resolved';
  body: string;
  createdAt: string;
  replies?: readonly Readonly<{ id: string; author: 'developer' | 'agent'; body: string; createdAt: string }>[];
  resolvedAt?: string;
}>;

/**
 * Projects a thread into its ordered message list (29-UI-SPEC.md § Thread
 * Message List): the original comment first (`kind: 'comment'`, always
 * developer-authored), then every reply in array order (`kind: 'reply'`).
 * The draft schema's own `superRefine` already enforces chronological reply
 * order server-side, so this never re-sorts — it is a straight projection.
 */
export function projectThreadMessages(comment: ThreadLike): readonly ThreadMessage[] {
  const original: ThreadMessage = {
    id: comment.id,
    kind: 'comment',
    author: 'developer',
    body: comment.body,
    createdAt: comment.createdAt,
  };
  const replies = (comment.replies ?? []).map((reply): ThreadMessage => ({
    id: reply.id,
    kind: 'reply',
    author: reply.author,
    body: reply.body,
    createdAt: reply.createdAt,
  }));
  return [original, ...replies];
}

/**
 * A resolved thread whose newest reply landed after its `resolvedAt`
 * (Phase 26 D-07) has an unseen reply — the derived "New reply" marker
 * (D-05, never stored). Always false for an open thread, which has no
 * `resolvedAt` to compare against. Lexicographic comparison of the
 * RFC-3339 UTC `createdAt`/`resolvedAt` strings is a valid ordering here
 * (29-RESEARCH.md Assumption A3).
 */
export function hasUnseenReply(comment: ThreadLike): boolean {
  if (comment.state !== 'resolved' || comment.resolvedAt === undefined) return false;
  const resolvedAt = comment.resolvedAt;
  return (comment.replies ?? []).some((reply) => reply.createdAt > resolvedAt);
}

/**
 * An open thread whose newest message is developer-authored is waiting for
 * the agent (Phase 28 D-10, derived client-side — no extra request). A
 * thread with no replies at all counts as waiting, because its newest
 * message is then the original (developer-authored) comment itself. A
 * resolved thread is never waiting, and an open thread whose newest reply
 * is agent-authored is not.
 */
export function isWaitingForAgent(comment: ThreadLike): boolean {
  if (comment.state !== 'open') return false;
  const replies = comment.replies ?? [];
  const latestAuthor = replies.length === 0 ? 'developer' : replies[replies.length - 1]!.author;
  return latestAuthor === 'developer';
}
