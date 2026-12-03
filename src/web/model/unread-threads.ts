import type { ReviewCommentProjection } from './comment-groups.js';

/**
 * The result of applying one poll tick's before/after comment projections to
 * the session-scoped unread set: the next unread set (returned unchanged, by
 * reference, when nothing became unread this tick) and the optional polite
 * announcement for the tick (UI-SPEC § Announcements, § Unread State).
 */
export type UnreadTickResult = Readonly<{
  unread: ReadonlySet<string>;
  announcement: string | undefined;
}>;

/**
 * Pure tick decision: compares `previous` and `next` comment projections to
 * find threads that gained a new agent-authored reply while not currently
 * viewed, folds those thread ids into `unread`, and builds the tick's
 * announcement string (UI-SPEC § Announcements).
 *
 * - A thread that gained only a developer reply is never marked unread
 *   (checked by `reply.author === 'agent'`).
 * - A thread in `viewedCommentIds` is never marked unread, regardless of what
 *   it gained.
 * - A thread already in `unread` that gains another agent reply stays marked
 *   once — `Set` membership is idempotent.
 * - No new agent reply landed in any unviewed thread this tick → `unread` is
 *   returned by reference (no new `Set` allocated) and `announcement` is
 *   `undefined`.
 */
export function applyUnreadTick(
  previous: readonly ReviewCommentProjection[],
  next: readonly ReviewCommentProjection[],
  viewedCommentIds: ReadonlySet<string>,
  unread: ReadonlySet<string>,
): UnreadTickResult {
  const previousById = new Map(previous.map((comment) => [comment.id, comment]));
  const repliedUnviewed: ReviewCommentProjection[] = [];

  for (const comment of next) {
    if (viewedCommentIds.has(comment.id)) continue;

    const previousReplyIds = new Set(
      (previousById.get(comment.id)?.replies ?? []).map((reply) => reply.id),
    );
    const gainedAgentReply = (comment.replies ?? []).some(
      (reply) => reply.author === 'agent' && !previousReplyIds.has(reply.id),
    );
    if (gainedAgentReply) repliedUnviewed.push(comment);
  }

  if (repliedUnviewed.length === 0) {
    return { unread, announcement: undefined };
  }

  const nextUnread = new Set(unread);
  for (const comment of repliedUnviewed) nextUnread.add(comment.id);

  const announcement =
    repliedUnviewed.length === 1
      ? `Agent replied in ${repliedUnviewed[0]!.side === 'base' ? 'Base' : 'Head'} L${repliedUnviewed[0]!.line}.`
      : `Agent replied in ${repliedUnviewed.length} threads.`;

  return { unread: nextUnread, announcement };
}

/**
 * Pure removal of one thread id from the unread set, independent of
 * `applyUnreadTick`. Returns `unread` by reference when the id was not a
 * member, so callers can skip a reactive write when nothing changed.
 */
export function clearUnreadThread(
  unread: ReadonlySet<string>,
  commentId: string,
): ReadonlySet<string> {
  if (!unread.has(commentId)) return unread;
  const next = new Set(unread);
  next.delete(commentId);
  return next;
}
