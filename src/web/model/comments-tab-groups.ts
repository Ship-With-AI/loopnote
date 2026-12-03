import type { DraftReply } from '../../contracts/draft.js';
import type { VisibleFileTreeLeaf } from './file-tree.js';
import { hasUnseenReply, isWaitingForAgent } from './thread-messages.js';
import type { WorkspaceComment } from './workspace-state.js';

export type CommentsTabBucket = 'open' | 'stale' | 'resolved';

export type CommentsTabRow = Readonly<{
  comment: WorkspaceComment;
  bucket: CommentsTabBucket;
  /** Creation-order replies (THREAD-10); empty, never undefined, when the comment carries none. */
  replies: readonly DraftReply[];
  /** Derived via `isWaitingForAgent` (thread-messages.ts) — never re-implemented here (AGENT-10, D-10). */
  waiting: boolean;
  /** Derived via `hasUnseenReply` (thread-messages.ts) — the same "New reply" marker the inline card shows (D-05). */
  newReply: boolean;
}>;

export type CommentsTabFileGroup = Readonly<{
  leaf: VisibleFileTreeLeaf;
  rows: readonly CommentsTabRow[];
}>;

const BUCKET_RANK: Readonly<Record<CommentsTabBucket, number>> = {
  open: 0,
  stale: 1,
  resolved: 2,
};

function bucketFor(comment: WorkspaceComment): CommentsTabBucket {
  if (comment.state === 'resolved') return 'resolved';
  if (comment.status === 'stale') return 'stale';
  return 'open';
}

function orderText(left: string, right: string): number {
  const sharedLength = Math.min(left.length, right.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function orderRows(left: CommentsTabRow, right: CommentsTabRow): number {
  const bucketOrder = BUCKET_RANK[left.bucket] - BUCKET_RANK[right.bucket];
  if (bucketOrder !== 0) return bucketOrder;
  if (left.comment.line !== right.comment.line) return left.comment.line - right.comment.line;
  return orderText(left.comment.id, right.comment.id);
}

/**
 * Groups comments file-outer (in `flatFileRows` tree order) then
 * state-inner (open -> stale -> resolved, resolved wins over stale per
 * 23-UI-SPEC.md's chip-priority rule, each bucket ordered by line
 * ascending). Orphaned comments (`status === 'orphaned'`) and comments
 * whose `fileId` is `null` or has no matching entry in `flatFileRows` are
 * excluded entirely; a file with zero matching comments produces no group.
 */
export function projectCommentsTabFileGroups(
  comments: readonly WorkspaceComment[],
  flatFileRows: readonly VisibleFileTreeLeaf[],
): readonly CommentsTabFileGroup[] {
  const fileOrder = new Map(flatFileRows.map((row, index) => [row.fileId, index]));

  const rowsByFileId = new Map<string, CommentsTabRow[]>();
  for (const comment of comments) {
    if (comment.status === 'orphaned') continue;
    if (comment.fileId === null) continue;
    if (!fileOrder.has(comment.fileId)) continue;
    const rows = rowsByFileId.get(comment.fileId) ?? [];
    rows.push({
      comment,
      bucket: bucketFor(comment),
      replies: comment.replies ?? [],
      waiting: isWaitingForAgent(comment),
      newReply: hasUnseenReply(comment),
    });
    rowsByFileId.set(comment.fileId, rows);
  }

  return [...rowsByFileId.entries()]
    .sort(([leftFileId], [rightFileId]) => fileOrder.get(leftFileId)! - fileOrder.get(rightFileId)!)
    .map(([fileId, rows]) => ({
      leaf: flatFileRows[fileOrder.get(fileId)!]!,
      rows: [...rows].sort(orderRows),
    }));
}

/**
 * The count of rows across every group whose `waiting` flag is set — the
 * label on the Comments tab's waiting-filter toggle (29-UI-SPEC.md §
 * Comments Tab § Waiting filter, AGENT-10, D-10). No extra request: this is
 * a pure sum over the already-grouped projection.
 */
export function countWaitingRows(groups: readonly CommentsTabFileGroup[]): number {
  let count = 0;
  for (const group of groups) {
    for (const row of group.rows) {
      if (row.waiting) count += 1;
    }
  }
  return count;
}

/**
 * Drops every row whose `waiting` flag is clear, then drops any file group
 * left with no rows — the waiting-filter toggle's "on" projection. Group
 * order and row order within a surviving group are both unchanged.
 */
export function filterToWaitingRows(
  groups: readonly CommentsTabFileGroup[],
): readonly CommentsTabFileGroup[] {
  return groups
    .map((group): CommentsTabFileGroup => ({ ...group, rows: group.rows.filter((row) => row.waiting) }))
    .filter((group) => group.rows.length > 0);
}
