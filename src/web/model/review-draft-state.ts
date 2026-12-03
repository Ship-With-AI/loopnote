import type { AppendLoopnoteIgnoreResult, DraftLoadResponse, LoopnoteIgnoreStatus, ExportReviewResult, SelectorDriftResponse } from '../../contracts/api.js';

import {
  projectCommentGroups,
  type ChangedFileInventoryEntry,
  type CommentGroupSections,
  type ReviewCommentProjection,
  type ReviewPathIdentity,
  type ReviewReplyProjection,
} from './comment-groups.js';

export { projectCommentGroups, type ReviewCommentProjection, type ReviewReplyProjection } from './comment-groups.js';

export type ReviewCanonicalDraft = Readonly<{
  revision: number;
  summary: string;
  comments: readonly ReviewCommentProjection[];
}>;

/**
 * Shape of a canonical draft as it arrives from the server: the `GET /api/draft`
 * view (`DraftViewSchema`) and every mutation response (`ReviewDraftV1Schema`)
 * both satisfy it. `replies` is optional because a thread without replies omits
 * the key entirely (D-15).
 */
export type ServerCanonicalDraft = Readonly<{
  revision: number;
  summary: string;
  comments: readonly Readonly<{
    id: string;
    state: 'open' | 'resolved';
    body: string;
    createdAt: string;
    anchor: Readonly<{ side: 'base' | 'head'; line: number; path: ReviewPathIdentity }>;
    replies?: readonly ReviewReplyProjection[];
    resolvedAt?: string;
  }>[];
}>;

/** Projects a server-authoritative draft onto the browser's canonical model. */
export function projectCanonicalDraft(draft: ServerCanonicalDraft): ReviewCanonicalDraft {
  return {
    revision: draft.revision,
    summary: draft.summary,
    comments: draft.comments.map((comment) => ({
      id: comment.id,
      state: comment.state,
      body: comment.body,
      side: comment.anchor.side,
      line: comment.anchor.line,
      createdAt: comment.createdAt,
      path: comment.anchor.path,
      ...(comment.replies === undefined ? {} : { replies: comment.replies }),
      ...(comment.resolvedAt === undefined ? {} : { resolvedAt: comment.resolvedAt }),
    })),
  };
}

export type DeleteConflictResolution = 'threadHasReplies' | 'retryDelete' | 'alreadyDeleted';

/**
 * Decides how a `deleteComment` revision conflict must be recovered (D-11).
 *
 * The delayed delete behind the 5s Undo window always carries the revision the tab
 * observed before the window opened, so a reply that lands during the window makes
 * the server answer `revisionConflict` — not `threadHasReplies`. The canonical draft
 * returned with that conflict is what distinguishes the three outcomes.
 */
export function resolveDeleteConflict(
  latestComments: readonly Readonly<{ id: string; replies?: readonly unknown[] }>[],
  commentId: string,
): DeleteConflictResolution {
  const target = latestComments.find((comment) => comment.id === commentId);
  if (target === undefined) return 'alreadyDeleted';
  return (target.replies?.length ?? 0) > 0 ? 'threadHasReplies' : 'retryDelete';
}

export type ReviewPendingOperation = 'summary' | 'comment' | 'add' | 'delete' | 'resolve' | 'reopen' | 'reply';

export type ReviewExportState = Readonly<{
  pending: boolean;
  progress: 'preparing' | 'validating' | 'publishing' | null;
  phase: 'ready' | 'pending' | 'drift' | 'conflict' | 'failed' | 'exported' | 'unavailable';
  failure: 'publicationFailed' | 'reExportUnsupported' | 'recoveryRequired' | null;
  conflict: Readonly<{ expectedRevision: number; actualRevision: number }> | null;
  receipt: Extract<ExportReviewResult, { readonly kind: 'exported' }> | null;
  previousConfirmedReceipt: Extract<ExportReviewResult, { readonly kind: 'exported' }> | null;
  driftAcknowledgementToken: string | null;
  driftObservation: SelectorDriftResponse | null;
  ignoreStatus: LoopnoteIgnoreStatus | null;
  ignoreAppendResult: AppendLoopnoteIgnoreResult | null;
  driftStale: boolean;
}>;

export type ReviewDraftSnapshot = Readonly<{
  canonical: ReviewCanonicalDraft;
  summaryBuffer: string;
  commentBuffers: ReadonlyMap<string, string>;
  pending: ReviewPendingOperation | null;
  conflict: Readonly<{ latest: ReviewCanonicalDraft; expectedRevision: number }> | null;
  retained: Readonly<{ summary: boolean; comments: ReadonlySet<string> }>;
  export: ReviewExportState;
}>;

export type ReadOnlyDraftLoad = Extract<
  DraftLoadResponse,
  { readonly kind: 'malformed' | 'schemaInvalid' | 'newerUnsupported' }
>;

export type AttachedLifecycle = 'ordinary' | 'waiting' | 'waitingDisconnected' | 'finishing' | 'completed' | 'retryableFailure' | 'terminalFailure';

export type ReviewPrimarySurface = 'loading' | 'workspace' | 'recovery' | 'upgrade';

export function reviewPrimarySurface(load: DraftLoadResponse | undefined): ReviewPrimarySurface {
  switch (load?.kind) {
    case undefined:
      return 'loading';
    case 'missing':
    case 'current':
      return 'workspace';
    case 'malformed':
    case 'schemaInvalid':
      return 'recovery';
    case 'newerUnsupported':
      return 'upgrade';
  }
}

function freezeCanonical(draft: ReviewCanonicalDraft): ReviewCanonicalDraft {
  return Object.freeze({
    revision: draft.revision,
    summary: draft.summary,
    comments: Object.freeze([...draft.comments]),
  });
}

export interface ReviewDraftState {
  accept(draft: ReviewCanonicalDraft, successfulBuffer?: 'summary' | string): void;
  conflict(latest: ReviewCanonicalDraft, expectedRevision: number): void;
  cancelExport(): void;
  completeExport(result: ExportReviewResult): void;
  fail(): void;
  groups(inventory: readonly ChangedFileInventoryEntry[]): CommentGroupSections;
  observe(draft: ReviewCanonicalDraft): boolean;
  reloadLatest(): void;
  setCommentBuffer(commentId: string, value: string): void;
  setIgnoreStatus(status: LoopnoteIgnoreStatus): void;
  setIgnoreAppendResult(result: AppendLoopnoteIgnoreResult): void;
  setSummaryBuffer(value: string): void;
  snapshot(): ReviewDraftSnapshot;
  startExport(driftAcknowledgementToken?: string): boolean;
  start(operation: ReviewPendingOperation): boolean;
}

export function createReviewDraftState(initial: ReviewCanonicalDraft): ReviewDraftState {
  let canonical = freezeCanonical(initial);
  let summaryBuffer = canonical.summary;
  const commentBuffers = new Map<string, string>();
  let pending: ReviewPendingOperation | null = null;
  let latestConflict: Readonly<{ latest: ReviewCanonicalDraft; expectedRevision: number }> | null = null;
  let retainedSummary = false;
  const retainedComments = new Set<string>();
  let exportState: ReviewExportState = {
    pending: false,
    progress: null,
    phase: 'ready',
    failure: null,
    conflict: null,
    receipt: null,
    previousConfirmedReceipt: null,
    driftAcknowledgementToken: null,
    driftObservation: null,
    driftStale: false,
    ignoreStatus: null,
    ignoreAppendResult: null,
  };

  function snapshot(): ReviewDraftSnapshot {
    return {
      canonical,
      summaryBuffer,
      commentBuffers: new Map(commentBuffers),
      pending,
      conflict: latestConflict,
      retained: { summary: retainedSummary, comments: new Set(retainedComments) },
      export: exportState,
    };
  }

  return {
    accept(draft, successfulBuffer) {
      canonical = freezeCanonical(draft);
      pending = null;
      latestConflict = null;
      if (successfulBuffer === 'summary') {
        summaryBuffer = canonical.summary;
        retainedSummary = false;
      } else if (typeof successfulBuffer === 'string') {
        commentBuffers.delete(successfulBuffer);
        retainedComments.delete(successfulBuffer);
      }
    },
    cancelExport() {
      if (exportState.phase !== 'drift') return;
      exportState = {
        ...exportState,
        phase: 'ready',
        progress: null,
        driftAcknowledgementToken: null,
        driftObservation: null,
        driftStale: false,
      };
    },
    conflict(latest, expectedRevision) {
      latestConflict = { latest: freezeCanonical(latest), expectedRevision };
      pending = null;
    },
    completeExport(result) {
      if (result.kind === 'exported') {
        exportState = {
          ...exportState,
          pending: false,
          progress: null,
          phase: 'exported',
          failure: null,
          conflict: null,
          receipt: result,
          previousConfirmedReceipt: result,
          driftAcknowledgementToken: null,
          driftObservation: null,
          driftStale: false,
        };
      } else if (result.kind === 'revisionConflict') {
        exportState = {
          ...exportState,
          pending: false,
          progress: null,
          phase: 'conflict',
          failure: null,
          conflict: { expectedRevision: result.expectedRevision, actualRevision: result.actualRevision },
          receipt: null,
          driftAcknowledgementToken: null,
          driftObservation: null,
          driftStale: false,
        };
      } else if (result.kind === 'driftAcknowledgementRequired' || result.kind === 'driftAcknowledgementStale') {
        exportState = {
          ...exportState,
          pending: false,
          progress: null,
          phase: 'drift',
          failure: null,
          conflict: null,
          receipt: null,
          driftAcknowledgementToken: result.acknowledgementToken,
          driftObservation: result.observation,
          driftStale: result.kind === 'driftAcknowledgementStale',
        };
      } else if (result.kind === 'publicationFailed' || result.kind === 'reExportUnsupported' || result.kind === 'recoveryRequired') {
        exportState = {
          ...exportState,
          phase: 'failed',
          failure: result.kind,
          pending: false,
          progress: null,
          conflict: null,
          receipt: null,
          driftAcknowledgementToken: null,
          driftObservation: null,
          driftStale: false,
        };
      } else {
        exportState = {
          ...exportState,
          phase: 'unavailable',
          failure: null,
          conflict: null,
          receipt: null,
          driftAcknowledgementToken: null,
          pending: false,
          progress: null,
          driftObservation: null,
          driftStale: false,
        };
      }
    },
    fail() {
      pending = null;
    },
    groups(inventory) {
      return projectCommentGroups(canonical.comments, inventory);
    },
    // CR-01: the background poll's `getDraft()` and a `mutate()` sent from the
    // composer are unsequenced HTTP requests, so a read issued before a reply
    // was sent can resolve after that reply was accepted. Merging it back would
    // un-send the developer's own reply until the next tick re-fetched it, so
    // only a strictly newer revision may replace the canonical draft. A reset
    // that restarts the revision counter at zero (a draft recovery, D-03) never
    // arrives here: `/api/draft/recover` is handled by `acceptRecoveredDraft()`,
    // which builds a fresh state through `createReviewDraftState()`.
    observe(draft) {
      if (pending !== null || latestConflict !== null) return false;
      if (draft.revision <= canonical.revision) return false;
      canonical = freezeCanonical(draft);
      return true;
    },
    reloadLatest() {
      if (latestConflict === null) return;
      canonical = latestConflict.latest;
      retainedSummary ||= summaryBuffer !== canonical.summary;
      for (const [commentId, buffer] of commentBuffers) {
        const accepted = canonical.comments.find((comment) => comment.id === commentId)?.body;
        if (accepted !== buffer) retainedComments.add(commentId);
      }
      latestConflict = null;
      pending = null;
      if (exportState.phase === 'conflict') {
        exportState = { ...exportState, pending: false, phase: 'ready', conflict: null };
      }
    },
    setCommentBuffer(commentId, value) {
      commentBuffers.set(commentId, value);
    },
    setIgnoreStatus(status) {
      exportState = { ...exportState, ignoreStatus: status };
    },
    setIgnoreAppendResult(result) {
      exportState = { ...exportState, ignoreAppendResult: result };
    },
    setSummaryBuffer(value) {
      summaryBuffer = value;
    },
    snapshot,
    startExport(driftAcknowledgementToken) {
      if (pending !== null || latestConflict !== null || exportState.phase === 'pending' || exportState.phase === 'conflict' || exportState.phase === 'unavailable') {
        return false;
      }
      if (exportState.phase === 'drift' && driftAcknowledgementToken !== exportState.driftAcknowledgementToken) {
        return false;
      }
      exportState = {
        ...exportState,
        phase: 'pending',
        failure: null,
        conflict: null,
        receipt: null,
        pending: true,
        progress: 'preparing',
      };
      return true;
    },
    start(operation) {
      if (pending !== null || latestConflict !== null || exportState.phase === 'pending') return false;
      pending = operation;
      return true;
    },
  };
}
