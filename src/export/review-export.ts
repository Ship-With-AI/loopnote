import { createHash } from 'node:crypto';

import { RENAME_MAP } from '../domain/product-identity.js';

import {
  AnchorVerificationSchema,
  ReviewDraftV1Schema,
  ReviewExportV1Schema,
  ReviewExportV2Schema,
  ReviewExportV3Schema,
  ReviewExportV4Schema,
  ReviewExportV5Schema,
  ReviewExportV6Schema,
  ReviewExportV7Schema,
  ReviewExportV7RangeSchema,
  ReviewExportV7PatchSchema,
  ReviewExportV7UncommittedSchema,
  ReviewExportV7StandaloneSchema,
  orderReviewExportComments,
  orderUtf16CodeUnits,
  type AnchorVerificationDto,
  type DraftReply,
  type ExactPatchExportScope,
  type ReviewDraftV1,
  type ReviewExport,
  type ReviewExportV1,
  type ReviewExportV2,
  type ReviewExportV3,
  type ReviewExportV4,
  type ReviewExportV5,
  type ReviewExportV6,
  type ReviewExportV7Range,
  type ReviewExportV7Patch,
  type ReviewExportV7Uncommitted,
  type ReviewExportV7Standalone,
  type ReviewExportCommentV1,
  type StandaloneExportScope,
  type UncommittedExportScope,
  type WorkingTreeDriftFlag,
} from '../contracts/draft.js';
export type {
  ReviewExport,
  ReviewExportV1,
  ReviewExportV2,
  ReviewExportV3,
  ReviewExportV4,
  ReviewExportV5,
  ReviewExportV6,
  ReviewExportV7Range,
  ReviewExportV7Patch,
  ReviewExportV7Uncommitted,
  ReviewExportV7Standalone,
} from '../contracts/draft.js';
import type { RangeReviewScope } from '../contracts/comparison.js';
import { orderExactPaths } from '../domain/path-bytes.js';



export interface AcceptedReviewSnapshotV1 {
  readonly acceptedDraft: ReviewDraftV1;
  readonly commentVerification: Readonly<Record<string, AnchorVerificationDto>>;
  readonly comparison: {
    readonly selectedBase: { readonly label: string; readonly launchOid: string };
    readonly selectedHead: { readonly label: string; readonly launchOid: string };
    readonly mergeBaseOid: string;
    readonly comparisonKey: string;
  };
  readonly drift: {
    readonly observedAt: string;
    readonly acknowledged: boolean;
    readonly base: { readonly launchOid: string; readonly currentOid: string | null; readonly status: 'unchanged' | 'moved' | 'unavailable' };
    readonly head: { readonly launchOid: string; readonly currentOid: string | null; readonly status: 'unchanged' | 'moved' | 'unavailable' };
  };
}

export interface AcceptedExactPatchReviewSnapshot {
  readonly acceptedDraft: ReviewDraftV1;
  readonly commentVerification: Readonly<Record<string, AnchorVerificationDto>>;
}

export interface AcceptedStandaloneReviewSnapshot {
  readonly acceptedDraft: ReviewDraftV1;
  readonly commentVerification: Readonly<Record<string, AnchorVerificationDto>>;
}

export interface AcceptedUncommittedReviewSnapshot {
  readonly acceptedDraft: ReviewDraftV1;
  readonly commentVerification: Readonly<Record<string, AnchorVerificationDto>>;
}

export interface ExportHash {
  readonly algorithm: 'sha256';
  readonly sha256: string;
  readonly bytes: number;
}


function assertCanonicalString(value: string): void {
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) {
    throw new TypeError('Canonical JSON rejects strings with lone UTF-16 surrogate code units.');
  }
}

function serializeCanonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') {
    assertCanonicalString(value);
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Canonical JSON rejects non-finite numbers.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(serializeCanonicalJson).join(',')}]`;
  if (typeof value !== 'object' || value === undefined) {
    throw new TypeError('Canonical JSON accepts only I-JSON primitives, arrays, and objects.');
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError('Canonical JSON accepts only plain objects.');
  }
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort(orderUtf16CodeUnits)
    .map((key) => `${serializeCanonicalJson(key)}:${serializeCanonicalJson(object[key])}`)
    .join(',')}}`;
}

export function buildReviewExportV1(snapshot: AcceptedReviewSnapshotV1, exportedAt: string): ReviewExportV1 {
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  const comments = draft.comments.map((comment) => {
    const verification = snapshot.commentVerification[comment.id];
    if (verification === undefined) {
      throw new TypeError(`Missing anchor verification for accepted comment ${comment.id}.`);
    }
    const verified = AnchorVerificationSchema.parse(verification);
    return {
      id: comment.id,
      state: comment.state,
      body: comment.body,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
      resolvedAt: comment.state === 'resolved' ? comment.resolvedAt : null,
      verification: verified,
      anchor: comment.anchor,
    };
  });

  const groups = new Map<string, { path: (typeof comments)[number]['anchor']['path']; comments: typeof comments }>();
  for (const comment of comments) {
    const key = comment.anchor.path.bytesBase64url;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, { path: comment.anchor.path, comments: [comment] });
    } else {
      group.comments.push(comment);
    }
  }

  const files = [...groups.values()]
    .sort((left, right) => orderExactPaths(left.path, right.path))
    .map((group) => ({ path: group.path, comments: group.comments.sort(orderReviewExportComments) }));
  const allComments = files.flatMap((file) => file.comments);
  const document = {
    schemaVersion: 1 as const,
    kind: `${RENAME_MAP.kindPrefix}/export` as const,
    exportedAt,
    acceptedDraftRevision: draft.revision,
    comparison: snapshot.comparison,
    drift: snapshot.drift,
    summary: { markdown: draft.summary === '' ? null : draft.summary },
    files,
    counts: {
      all: allComments.length,
      openActionable: allComments.filter((comment) => comment.state === 'open' && comment.verification.state === 'verified').length,
      openNeedsAttention: allComments.filter((comment) => comment.state === 'open' && comment.verification.state !== 'verified').length,
      resolved: allComments.filter((comment) => comment.state === 'resolved').length,
    },
  };

  return ReviewExportV1Schema.parse(document);
}

function hasMatchingRangeScope(left: RangeReviewScope, right: RangeReviewScope): boolean {
  return left.requestedBase === right.requestedBase
    && left.requestedHead === right.requestedHead
    && left.baseOid === right.baseOid
    && left.headOid === right.headOid
    && left.reviewKey === right.reviewKey
    && left.pathspecs.length === right.pathspecs.length
    && left.pathspecs.every((pathspec, index) => pathspec === right.pathspecs[index]);
}

export function buildReviewExportV2(
  snapshot: AcceptedReviewSnapshotV1,
  range: RangeReviewScope,
  exportedAt: string,
): ReviewExportV2 {
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  if (
    'kind' in draft.comparison
    ||
    draft.comparison.range === undefined
    || !hasMatchingRangeScope(draft.comparison.range, range)
    || snapshot.comparison.selectedBase.label !== range.requestedBase
    || snapshot.comparison.selectedHead.label !== range.requestedHead
    || snapshot.comparison.selectedBase.launchOid !== range.baseOid
    || snapshot.comparison.selectedHead.launchOid !== range.headOid
    || snapshot.comparison.mergeBaseOid !== range.baseOid
    || snapshot.comparison.comparisonKey !== range.reviewKey
  ) {
    throw new TypeError('Range export provenance does not match the frozen comparison.');
  }
  const versionOne = buildReviewExportV1(snapshot, exportedAt);
  return ReviewExportV2Schema.parse({ ...versionOne, schemaVersion: 2, range });
}

export function buildReviewExportV3(
  snapshot: AcceptedExactPatchReviewSnapshot,
  patch: ExactPatchExportScope,
  exportedAt: string,
): ReviewExportV3 {
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  if (
    !('kind' in draft.comparison)
    || draft.comparison.kind !== 'exact-patch'
    || draft.comparison.digest !== patch.digest
    || draft.comparison.validationTarget.kind !== patch.validationTarget.kind
    || draft.comparison.reviewKey !== patch.reviewKey
  ) {
    throw new TypeError('Exact patch export provenance does not match accepted draft.');
  }

  const feedback = buildReviewExportV1(
    {
      acceptedDraft: draft,
      commentVerification: snapshot.commentVerification,
      comparison: {
        selectedBase: { label: 'preimage', launchOid: '0'.repeat(40) },
        selectedHead: { label: 'postimage', launchOid: '0'.repeat(40) },
        mergeBaseOid: '0'.repeat(40),
        comparisonKey: '0'.repeat(64),
      },
      drift: {
        observedAt: exportedAt,
        acknowledged: false,
        base: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
        head: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
      },
    },
    exportedAt,
  );
  const { comparison: _comparison, drift: _drift, ...document } = feedback;
  return ReviewExportV3Schema.parse({ ...document, schemaVersion: 3, patch });
}

export function buildReviewExportV4(
  snapshot: AcceptedStandaloneReviewSnapshot,
  standalone: StandaloneExportScope,
  exportedAt: string,
): ReviewExportV4 {
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  if (
    !('kind' in draft.comparison)
    || draft.comparison.kind !== 'uncommitted'
    || draft.comparison.sourceKind !== 'standalone'
    || draft.comparison.reviewKey !== standalone.reviewKey
  ) {
    throw new TypeError('Standalone export provenance does not match accepted draft.');
  }

  const feedback = buildReviewExportV1(
    {
      acceptedDraft: draft,
      commentVerification: snapshot.commentVerification,
      comparison: {
        selectedBase: { label: 'preimage', launchOid: '0'.repeat(40) },
        selectedHead: { label: 'postimage', launchOid: '0'.repeat(40) },
        mergeBaseOid: '0'.repeat(40),
        comparisonKey: '0'.repeat(64),
      },
      drift: {
        observedAt: exportedAt,
        acknowledged: false,
        base: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
        head: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
      },
    },
    exportedAt,
  );
  const { comparison: _comparison, drift: _drift, ...document } = feedback;
  return ReviewExportV4Schema.parse({ ...document, schemaVersion: 4, standalone });
}

export function buildReviewExportV5(
  snapshot: AcceptedUncommittedReviewSnapshot,
  uncommitted: UncommittedExportScope,
  drift: WorkingTreeDriftFlag,
  exportedAt: string,
): ReviewExportV5 {
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  if (
    !('kind' in draft.comparison)
    || draft.comparison.kind !== 'uncommitted'
    || draft.comparison.sourceKind !== uncommitted.sourceKind
    || draft.comparison.reviewKey !== uncommitted.reviewKey
  ) {
    throw new TypeError('Uncommitted export provenance does not match accepted draft.');
  }

  const feedback = buildReviewExportV1(
    {
      acceptedDraft: draft,
      commentVerification: snapshot.commentVerification,
      comparison: {
        selectedBase: { label: 'preimage', launchOid: '0'.repeat(40) },
        selectedHead: { label: 'postimage', launchOid: '0'.repeat(40) },
        mergeBaseOid: '0'.repeat(40),
        comparisonKey: '0'.repeat(64),
      },
      drift: {
        observedAt: exportedAt,
        acknowledged: false,
        base: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
        head: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
      },
    },
    exportedAt,
  );
  const { comparison: _comparison, drift: _drift, ...document } = feedback;
  return ReviewExportV5Schema.parse({
    ...document,
    schemaVersion: 5,
    uncommitted,
    workingTreeChangedAfterFinalSnapshot: drift,
  });
}

export function buildReviewExportV6(
  snapshot: AcceptedStandaloneReviewSnapshot,
  standalone: StandaloneExportScope,
  drift: WorkingTreeDriftFlag,
  exportedAt: string,
): ReviewExportV6 {
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  if (
    !('kind' in draft.comparison)
    || draft.comparison.kind !== 'uncommitted'
    || draft.comparison.sourceKind !== 'standalone'
    || draft.comparison.reviewKey !== standalone.reviewKey
  ) {
    throw new TypeError('Standalone export provenance does not match accepted draft.');
  }

  const feedback = buildReviewExportV1(
    {
      acceptedDraft: draft,
      commentVerification: snapshot.commentVerification,
      comparison: {
        selectedBase: { label: 'preimage', launchOid: '0'.repeat(40) },
        selectedHead: { label: 'postimage', launchOid: '0'.repeat(40) },
        mergeBaseOid: '0'.repeat(40),
        comparisonKey: '0'.repeat(64),
      },
      drift: {
        observedAt: exportedAt,
        acknowledged: false,
        base: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
        head: { launchOid: '0'.repeat(40), currentOid: '0'.repeat(40), status: 'unchanged' },
      },
    },
    exportedAt,
  );
  const { comparison: _comparison, drift: _drift, ...document } = feedback;
  return ReviewExportV6Schema.parse({
    ...document,
    schemaVersion: 6,
    standalone,
    workingTreeChangedAfterFinalSnapshot: drift,
  });
}

// D-03: carries only the session id, the nullable last-checked stamp and a set of message ids
// (each is a comment id or a reply id) the agent has acknowledged — never the opaque cursor
// those ids were compared against (T-30-02). Supplied by the server's conversation coordinator
// via `deliveryProjection()`; this module stays pure over it, same as every other builder.
export interface ConversationDeliveryInput {
  readonly sessionId: string;
  readonly lastCheckedAt: string | null;
  readonly receivedMessageIds: ReadonlySet<string>;
}

// D-03: a developer-authored message (the comment itself at index -1, or a reply at `index`)
// is answered once any later entry in that same thread's reply list is agent-authored.
function answeredAfter(replies: readonly DraftReply[], index: number): boolean {
  for (let i = index + 1; i < replies.length; i += 1) {
    if (replies[i]!.author === 'agent') return true;
  }
  return false;
}

// D-02/D-03: shared by all four V7 builders below — the conversation metadata and the
// per-comment replies/agent-delivery-state layering happen in exactly one place, so a later
// delivery field lands in all four scopes rather than three of them (the builder-side mirror
// of the schema-side `stripConversationFields` helper in contracts/draft.ts, T-30-15). Each V7
// builder delegates field assembly to its matching V2/V3/V5/V6 counterpart, then calls this
// with that result's `files` and the accepted draft's own `replies[]` — never the
// counterpart's stripped comments, which carry no reply bodies.
function layerConversation<F extends { readonly comments: readonly ReviewExportCommentV1[] }>(
  files: readonly F[],
  acceptedDraft: ReviewDraftV1,
  delivery: ConversationDeliveryInput,
) {
  const repliesByCommentId = new Map(acceptedDraft.comments.map((comment) => [comment.id, comment.replies ?? []]));
  const layeredFiles = files.map((file) => ({
    ...file,
    comments: file.comments.map((comment) => {
      const replies = repliesByCommentId.get(comment.id) ?? [];
      return {
        ...comment,
        replies: replies.map((reply, index) => ({
          id: reply.id,
          author: reply.author,
          body: reply.body,
          createdAt: reply.createdAt,
          ...(reply.author === 'developer'
            ? { agent: { received: delivery.receivedMessageIds.has(reply.id), answered: answeredAfter(replies, index) } }
            : {}),
        })),
        agent: { received: delivery.receivedMessageIds.has(comment.id), answered: answeredAfter(replies, -1) },
      };
    }),
  }));
  return {
    conversation: { sessionId: delivery.sessionId, lastCheckedAt: delivery.lastCheckedAt },
    files: layeredFiles,
  };
}

// D-02: delegates the shared field assembly to buildReviewExportV2, then layers conversation
// metadata and per-comment replies/delivery state via the shared `layerConversation` helper.
export function buildReviewExportV7Range(
  snapshot: AcceptedReviewSnapshotV1,
  range: RangeReviewScope,
  delivery: ConversationDeliveryInput,
  exportedAt: string,
): ReviewExportV7Range {
  const versionTwo = buildReviewExportV2(snapshot, range, exportedAt);
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  const { conversation, files } = layerConversation(versionTwo.files, draft, delivery);
  return ReviewExportV7RangeSchema.parse({ ...versionTwo, schemaVersion: 7, conversation, files });
}

// D-02: delegates the shared field assembly to buildReviewExportV3, then layers conversation
// metadata and per-comment replies/delivery state the same way the range builder does.
export function buildReviewExportV7Patch(
  snapshot: AcceptedExactPatchReviewSnapshot,
  patch: ExactPatchExportScope,
  delivery: ConversationDeliveryInput,
  exportedAt: string,
): ReviewExportV7Patch {
  const versionThree = buildReviewExportV3(snapshot, patch, exportedAt);
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  const { conversation, files } = layerConversation(versionThree.files, draft, delivery);
  return ReviewExportV7PatchSchema.parse({ ...versionThree, schemaVersion: 7, conversation, files });
}

// D-02: delegates the shared field assembly to buildReviewExportV5, then layers conversation
// metadata and per-comment replies/delivery state the same way the range builder does.
export function buildReviewExportV7Uncommitted(
  snapshot: AcceptedUncommittedReviewSnapshot,
  uncommitted: UncommittedExportScope,
  drift: WorkingTreeDriftFlag,
  delivery: ConversationDeliveryInput,
  exportedAt: string,
): ReviewExportV7Uncommitted {
  const versionFive = buildReviewExportV5(snapshot, uncommitted, drift, exportedAt);
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  const { conversation, files } = layerConversation(versionFive.files, draft, delivery);
  return ReviewExportV7UncommittedSchema.parse({ ...versionFive, schemaVersion: 7, conversation, files });
}

// D-02: delegates the shared field assembly to buildReviewExportV6, then layers conversation
// metadata and per-comment replies/delivery state the same way the range builder does.
export function buildReviewExportV7Standalone(
  snapshot: AcceptedStandaloneReviewSnapshot,
  standalone: StandaloneExportScope,
  drift: WorkingTreeDriftFlag,
  delivery: ConversationDeliveryInput,
  exportedAt: string,
): ReviewExportV7Standalone {
  const versionSix = buildReviewExportV6(snapshot, standalone, drift, exportedAt);
  const draft = ReviewDraftV1Schema.parse(snapshot.acceptedDraft);
  const { conversation, files } = layerConversation(versionSix.files, draft, delivery);
  return ReviewExportV7StandaloneSchema.parse({ ...versionSix, schemaVersion: 7, conversation, files });
}

export function canonicalizeReviewExport(document: unknown): Uint8Array {
  return new TextEncoder().encode(serializeCanonicalJson(document));
}

export function parseCanonicalReviewExport(bytes: Uint8Array): ReviewExport {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(text);
  const document = zodParseReviewExport(parsed);
  const canonicalBytes = canonicalizeReviewExport(document);
  if (bytes.byteLength !== canonicalBytes.byteLength || bytes.some((byte, index) => byte !== canonicalBytes[index])) {
    throw new TypeError('Export bytes are not the canonical representation of the validated document.');
  }
  return document;
}

function zodParseReviewExport(document: unknown): ReviewExport {
  if (document === null || typeof document !== 'object' || !('schemaVersion' in document)) {
    throw new TypeError('Export schema version is unsupported.');
  }
  if (document.schemaVersion === 1) return ReviewExportV1Schema.parse(document);
  if (document.schemaVersion === 2) return ReviewExportV2Schema.parse(document);
  if (document.schemaVersion === 3) return ReviewExportV3Schema.parse(document);
  if (document.schemaVersion === 4) return ReviewExportV4Schema.parse(document);
  if (document.schemaVersion === 5) return ReviewExportV5Schema.parse(document);
  if (document.schemaVersion === 6) return ReviewExportV6Schema.parse(document);
  // D-02: the public `ReviewExport` type stays `ReviewExportV7Range`-shaped for `schemaVersion
  // === 7` (see contracts/draft.ts) so render-review-markdown.ts's existing narrowing keeps
  // type-checking; this cast only affects that declared shape, never runtime validation —
  // `ReviewExportV7Schema.parse` above already rejects a document that is not one of the four
  // valid V7 scopes before this line runs.
  if (document.schemaVersion === 7) return ReviewExportV7Schema.parse(document) as unknown as ReviewExport;
  throw new TypeError('Export schema version unsupported.');
}

export function hashExportBytes(bytes: Uint8Array): ExportHash {
  return Object.freeze({
    algorithm: 'sha256' as const,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.byteLength,
  });
}
