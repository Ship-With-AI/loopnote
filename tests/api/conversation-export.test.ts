import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';

import { DraftLoadResponseSchema, DraftMutationResultSchema, FinishReviewResultSchema } from '../../src/contracts/api.js';
import type { PinnedComparison } from '../../src/contracts/comparison.js';
import type { RangeReviewScope } from '../../src/contracts/comparison.js';
import {
  ConversationMetadataSchema,
  ReviewExportV2Schema,
  ReviewExportV7RangeSchema,
  type DraftReply,
  type ReviewExportV7Range,
} from '../../src/contracts/draft.js';
import { rangeReviewKey } from '../../src/domain/comparison-key.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';
import { createSessionApp } from '../../src/server/app.js';
import { createAttachedCompletionCoordinator } from '../../src/server/attached-completion.js';
import {
  buildReviewExportV7Range,
  canonicalizeReviewExport,
  parseCanonicalReviewExport,
  type AcceptedReviewSnapshotV1,
  type ConversationDeliveryInput,
} from '../../src/export/review-export.js';
import type { GroundedExactPatch, UncommittedScope } from '../../src/contracts/comparison.js';
import { createExactPatchSessionApp, createUncommittedSessionApp, createStandaloneSessionApp } from '../../src/server/app.js';
import { createGitFixture, type GitFixture } from '../helpers/git-fixture.js';

const oid = 'a'.repeat(40);
const commentId = 'comment_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

// Exported for 30-04 (the patch/uncommitted/standalone V7 builders) and 30-05 (Markdown
// rendering) to import rather than re-deriving: one comment thread with a developer reply the
// agent answers, and a trailing developer reply the agent never answers before Finish.
export const CONVERSATION_FIXTURE_REPLY_IDS = {
  developerFirst: 'reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  agent: 'reply_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  developerTrailing: 'reply_cccccccc-cccc-4ccc-8ccc-cccccccccccc',
} as const;

export function conversationFixtureReplies(): DraftReply[] {
  return [
    {
      id: CONVERSATION_FIXTURE_REPLY_IDS.developerFirst,
      author: 'developer',
      body: 'Can you take a look at this?',
      createdAt: '2026-07-23T08:00:01.000Z',
    },
    {
      id: CONVERSATION_FIXTURE_REPLY_IDS.agent,
      author: 'agent',
      body: 'Looking into it now.',
      createdAt: '2026-07-23T08:00:02.000Z',
    },
    {
      id: CONVERSATION_FIXTURE_REPLY_IDS.developerTrailing,
      author: 'developer',
      body: 'Any update?',
      createdAt: '2026-07-23T08:00:03.000Z',
    },
  ];
}

// The comment itself and the first developer reply are acknowledged; the trailing developer
// reply is not — exercising both `received` outcomes and both `answered` outcomes at once.
export function conversationFixtureDelivery(
  overrides: Partial<ConversationDeliveryInput> = {},
): ConversationDeliveryInput {
  return {
    sessionId: 'session_fixture',
    lastCheckedAt: '2026-07-23T08:00:04.000Z',
    receivedMessageIds: new Set([commentId, CONVERSATION_FIXTURE_REPLY_IDS.developerFirst]),
    ...overrides,
  };
}

function path(utf8: string) {
  return {
    bytesBase64url: Buffer.from(utf8, 'utf8').toString('base64url'),
    display: utf8,
    utf8,
  };
}

function comment(overrides: Record<string, unknown> = {}) {
  return {
    id: commentId,
    state: 'open' as const,
    body: 'Please make this explicit.',
    createdAt: '2026-07-23T08:00:00.000Z',
    updatedAt: '2026-07-23T08:00:00.000Z',
    anchor: {
      version: 'durable-anchor-v1' as const,
      path: path('src/a.ts'),
      safeDisplayPath: 'src/a.ts',
      side: 'head' as const,
      line: 7,
      blobOid: oid,
      selectedText: 'const answer = 41;',
      context: {
        before: [{ line: 6, text: 'export function answer() {' }],
        target: { line: 7, text: 'const answer = 41;' },
        after: [{ line: 8, text: 'return answer;' }],
      },
      contextHash: { algorithm: 'sha256-v1' as const, value: 'b'.repeat(64) },
      uniqueKey: 'c'.repeat(64),
    },
    ...overrides,
  };
}

function range(): RangeReviewScope {
  return {
    kind: 'revisions' as const,
    requestedBase: 'main',
    requestedHead: 'topic',
    baseOid: oid,
    headOid: oid,
    pathspecs: [],
    reviewKey: 'd'.repeat(64),
  };
}

function rangeSnapshot(comments = [comment({ replies: conversationFixtureReplies() })]): AcceptedReviewSnapshotV1 {
  const scope = range();
  return {
    acceptedDraft: {
      schemaVersion: 1 as const,
      comparison: {
        baseCommitOid: oid,
        headCommitOid: oid,
        mergeBaseOid: oid,
        range: scope,
      },
      revision: 4,
      summary: '',
      comments,
    },
    commentVerification: Object.fromEntries(
      comments.map((item) => [item.id, { state: 'verified' as const, reason: 'exact-match' as const }]),
    ),
    comparison: {
      selectedBase: { label: scope.requestedBase, launchOid: scope.baseOid },
      selectedHead: { label: scope.requestedHead, launchOid: scope.headOid },
      mergeBaseOid: scope.baseOid,
      comparisonKey: scope.reviewKey,
    },
    drift: {
      observedAt: '2026-07-23T08:01:00.000Z',
      acknowledged: false,
      base: { launchOid: oid, currentOid: oid, status: 'unchanged' as const },
      head: { launchOid: oid, currentOid: oid, status: 'unchanged' as const },
    },
  };
}

function buildFixtureDocument(): ReviewExportV7Range {
  return buildReviewExportV7Range(rangeSnapshot(), range(), conversationFixtureDelivery(), '2026-07-23T08:02:00.000Z');
}

describe('buildReviewExportV7Range (D-02, D-03)', () => {
  test('carries ordered replies with per-message receipt and answered state', () => {
    const document = buildFixtureDocument();
    expect(ReviewExportV7RangeSchema.parse(document)).toEqual(document);
    expect(document.schemaVersion).toBe(7);
    expect(document.conversation).toEqual({ sessionId: 'session_fixture', lastCheckedAt: '2026-07-23T08:00:04.000Z' });

    const exportedComment = document.files[0]!.comments[0]!;
    expect(exportedComment.agent).toEqual({ received: true, answered: true });
    expect(exportedComment.replies.map((reply) => reply.id)).toEqual([
      CONVERSATION_FIXTURE_REPLY_IDS.developerFirst,
      CONVERSATION_FIXTURE_REPLY_IDS.agent,
      CONVERSATION_FIXTURE_REPLY_IDS.developerTrailing,
    ]);
    expect(exportedComment.replies[0]!.agent).toEqual({ received: true, answered: true });
    expect(exportedComment.replies[1]!.agent).toBeUndefined();
    expect(exportedComment.replies[2]!.agent).toEqual({ received: false, answered: false });
  });

  test('counts reflect comments only, never replies (D-02)', () => {
    const document = buildFixtureDocument();
    expect(document.counts).toEqual({ all: 1, openActionable: 1, openNeedsAttention: 0, resolved: 0 });
  });

  test('round-trips through canonical bytes and rejects a tampered byte', () => {
    const document = buildFixtureDocument();
    const bytes = canonicalizeReviewExport(document);
    expect(parseCanonicalReviewExport(bytes)).toEqual(document);

    const tampered = new Uint8Array(bytes);
    tampered[tampered.length - 2] = tampered[tampered.length - 2]! ^ 0x01;
    expect(() => parseCanonicalReviewExport(tampered)).toThrow();
  });
});

describe('ReviewExportV7RangeSchema validation (D-01, D-02, T-30-01, T-30-04)', () => {
  test('rejects replies out of chronological order', () => {
    const document = buildFixtureDocument();
    const replies = [...document.files[0]!.comments[0]!.replies];
    const [first, second, third] = replies;
    const reordered = { ...document, files: [{ ...document.files[0]!, comments: [{ ...document.files[0]!.comments[0]!, replies: [third!, second!, first!] }] }] };
    expect(ReviewExportV7RangeSchema.safeParse(reordered).success).toBe(false);
  });

  test('rejects an agent-authored reply that carries delivery state', () => {
    const document = buildFixtureDocument();
    const comment0 = document.files[0]!.comments[0]!;
    const agentReplyIndex = comment0.replies.findIndex((reply) => reply.author === 'agent');
    const poisoned = { ...comment0.replies[agentReplyIndex]!, agent: { received: true, answered: true } };
    const replies = [...comment0.replies];
    replies[agentReplyIndex] = poisoned;
    const mutated = { ...document, files: [{ ...document.files[0]!, comments: [{ ...comment0, replies }] }] };
    expect(ReviewExportV7RangeSchema.safeParse(mutated).success).toBe(false);
  });

  test('rejects a developer reply that omits delivery state', () => {
    const document = buildFixtureDocument();
    const comment0 = document.files[0]!.comments[0]!;
    const { agent: _agent, ...withoutAgent } = comment0.replies[0]!;
    const replies = [withoutAgent, ...comment0.replies.slice(1)];
    const mutated = { ...document, files: [{ ...document.files[0]!, comments: [{ ...comment0, replies }] }] };
    expect(ReviewExportV7RangeSchema.safeParse(mutated).success).toBe(false);
  });

  test('rejects an unknown top-level key', () => {
    const document = buildFixtureDocument();
    expect(ReviewExportV7RangeSchema.safeParse({ ...document, extra: 'not allowed' }).success).toBe(false);
  });

  test('rejects a document whose stripped form is not a valid V2 export (strip-and-delegate)', () => {
    const document = buildFixtureDocument();
    const mutated = { ...document, comparison: { ...document.comparison, comparisonKey: 'f'.repeat(64) } };
    expect(ReviewExportV7RangeSchema.safeParse(mutated).success).toBe(false);
  });

  test('a stripped V7 document is otherwise a valid V2 export', () => {
    const document = buildFixtureDocument();
    const { conversation: _conversation, files, ...rest } = document;
    const strippedFiles = files.map((file) => ({
      path: file.path,
      comments: file.comments.map(({ replies: _replies, agent: _agent, ...c }) => c),
    }));
    expect(ReviewExportV2Schema.safeParse({ ...rest, files: strippedFiles, schemaVersion: 2 }).success).toBe(true);
  });

  test('ConversationMetadataSchema accepts a null lastCheckedAt', () => {
    expect(ConversationMetadataSchema.safeParse({ sessionId: 's', lastCheckedAt: null }).success).toBe(true);
  });
});

const token = 't'.repeat(43);
const agentToken = 'a'.repeat(43);
const host = '127.0.0.1:43189';
const origin = `http://${host}`;
const fileId = `file_${'f'.repeat(43)}`;
const patchFileId = `file_${'q'.repeat(43)}`;
const browserHeaders = { host, origin, authorization: `Bearer ${token}` };
const agentHeaders = { host, authorization: `Bearer ${agentToken}` };
const storageScope = `agent-${'a'.repeat(32)}`;

const apps = new Set<FastifyInstance>();
const roots: string[] = [];
const fixtures: GitFixture[] = [];

async function makeFixture(): Promise<GitFixture> {
  const fixture = await createGitFixture();
  fixtures.push(fixture);
  return fixture;
}

function exactPath(value: string) {
  return {
    utf8: value,
    display: value,
    bytesBase64url: Buffer.from(value, 'utf8').toString('base64url'),
  };
}

function httpComparison(repositoryRoot: string): PinnedComparison {
  const pathspecs: string[] = [];
  return {
    repositoryRoot,
    objectFormat: 'sha1',
    base: { label: 'main', oid: '1'.repeat(40) },
    head: { label: 'topic', oid: '2'.repeat(40) },
    mergeBaseOid: '1'.repeat(40),
    changedFiles: [
      {
        id: fileId,
        status: { code: 'M', kind: 'modified', similarity: null },
        oldMode: '100644',
        newMode: '100644',
        oldBlobOid: '4'.repeat(40),
        newBlobOid: '5'.repeat(40),
        oldPath: exactPath('src/file.ts'),
        newPath: exactPath('src/file.ts'),
        additions: 1,
        deletions: 1,
        availability: { kind: 'text' },
      },
    ],
    hasCommittedChanges: true,
    range: {
      kind: 'revisions',
      requestedBase: 'main',
      requestedHead: 'topic',
      baseOid: '1'.repeat(40),
      headOid: '2'.repeat(40),
      pathspecs,
      reviewKey: rangeReviewKey('1'.repeat(40), '2'.repeat(40), pathspecs),
    },
  };
}

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-conversation-export-`));
  roots.push(value);
  return value;
}

function buildApp(repositoryRoot: string, delivered: Uint8Array[]): FastifyInstance {
  const app = createSessionApp(httpComparison(repositoryRoot), {
    sessionToken: token,
    agentToken,
    conversationCapable: true,
    agentSession: () => ({ sessionId: 'session_http_fixture', mode: 'revisions' as const, status: 'active' as const }),
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
    objectReader: {
      inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
      read: async (readOid: string) => ({
        kind: 'available' as const,
        bytes: Buffer.from(readOid === '4'.repeat(40) ? 'before\n' : 'line one\nline two\nline three\n'),
      }),
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

function buildNotOptedInApp(repositoryRoot: string, delivered: Uint8Array[]): FastifyInstance {
  const app = createSessionApp(httpComparison(repositoryRoot), {
    sessionToken: token,
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
    objectReader: {
      inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
      read: async (readOid: string) => ({
        kind: 'available' as const,
        bytes: Buffer.from(readOid === '4'.repeat(40) ? 'before\n' : 'line one\nline two\nline three\n'),
      }),
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

function groundedPatch(repositoryRoot: string): GroundedExactPatch {
  return {
    repositoryRoot,
    objectFormat: 'sha1',
    scope: {
      kind: 'exact-patch',
      digest: 'b'.repeat(64),
      validationTarget: { kind: 'repository' },
      submittedByteLength: 42,
    },
    changedFiles: [
      {
        id: patchFileId,
        status: { code: 'M', kind: 'modified', similarity: null },
        oldMode: '100644',
        newMode: '100644',
        oldBlobOid: '1'.repeat(40),
        newBlobOid: '2'.repeat(40),
        oldPath: exactPath('src/file.ts'),
        newPath: exactPath('src/file.ts'),
        additions: 1,
        deletions: 1,
        availability: { kind: 'text' },
      },
    ],
    contents: new Map([[patchFileId, { preimage: Buffer.from('before\n'), postimage: Buffer.from('after\n') }]]),
  };
}

async function buildPatchApp(delivered: Uint8Array[]): Promise<FastifyInstance> {
  const repositoryRoot = await root();
  const app = await createExactPatchSessionApp(groundedPatch(repositoryRoot), {
    sessionToken: token,
    agentToken,
    snapshotParent: repositoryRoot,
    observePatchTarget: async () => false,
    conversationCapable: true,
    agentSession: () => ({ sessionId: 'session_http_fixture', mode: 'revisions' as const, status: 'active' as const }),
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

async function buildNotOptedInPatchApp(delivered: Uint8Array[]): Promise<FastifyInstance> {
  const repositoryRoot = await root();
  const app = await createExactPatchSessionApp(groundedPatch(repositoryRoot), {
    sessionToken: token,
    snapshotParent: repositoryRoot,
    observePatchTarget: async () => false,
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

function uncommittedScopeFor(fixture: GitFixture): UncommittedScope {
  return {
    kind: 'uncommitted',
    sourceKind: 'unstaged',
    repositoryRoot: fixture.root,
    objectFormat: 'sha1',
    changedFiles: [],
  };
}

async function buildUncommittedApp(scope: UncommittedScope, delivered: Uint8Array[]): Promise<FastifyInstance> {
  const app = await createUncommittedSessionApp(scope, {
    sessionToken: token,
    agentToken,
    snapshotRoot: await root(),
    conversationCapable: true,
    agentSession: () => ({ sessionId: 'session_http_fixture', mode: 'revisions' as const, status: 'active' as const }),
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

async function buildNotOptedInUncommittedApp(scope: UncommittedScope, delivered: Uint8Array[]): Promise<FastifyInstance> {
  const app = await createUncommittedSessionApp(scope, {
    sessionToken: token,
    snapshotRoot: await root(),
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

function standaloneScopeFor(fixture: GitFixture, standaloneArguments: readonly string[]): UncommittedScope {
  return {
    kind: 'uncommitted',
    sourceKind: 'standalone',
    repositoryRoot: fixture.root,
    objectFormat: 'sha1',
    standaloneArguments: [...standaloneArguments],
    changedFiles: [],
  };
}

async function buildStandaloneApp(scope: UncommittedScope, delivered: Uint8Array[]): Promise<FastifyInstance> {
  const app = await createStandaloneSessionApp(scope, {
    sessionToken: token,
    agentToken,
    snapshotRoot: await root(),
    conversationCapable: true,
    agentSession: () => ({ sessionId: 'session_http_fixture', mode: 'revisions' as const, status: 'active' as const }),
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

async function buildNotOptedInStandaloneApp(scope: UncommittedScope, delivered: Uint8Array[]): Promise<FastifyInstance> {
  const app = await createStandaloneSessionApp(scope, {
    sessionToken: token,
    snapshotRoot: await root(),
    attachedCompletion: {
      coordinator: createAttachedCompletionCoordinator(),
      storageScope,
      deliver: async (bytes) => {
        delivered.push(bytes);
        return true;
      },
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

async function discoverFileId(app: FastifyInstance): Promise<string> {
  const session = await app.inject({ method: 'GET', url: '/api/session', headers: browserHeaders });
  // Test-only fixture response: the session route's own schema shape is asserted by the route's
  // own tests, so this call site only needs the one field it reads.
  const body = session.json() as { readonly files: ReadonlyArray<{ readonly fileId: string }> };
  return body.files[0]!.fileId;
}

// Shared by the three new attached-Finish describe blocks below (exact-patch/uncommitted/
// standalone): the HTTP sequence that exercises D-01/D-02/D-03 is identical regardless of
// scope, so it lives in one place rather than three (mirrors the range block above, which
// predates this plan and is left untouched).
async function runOptedInConversationFinish(app: FastifyInstance, fileId: string, delivered: Uint8Array[]): Promise<void> {
  const commentResponse = await app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: { type: 'addComment', expectedRevision: 0, fileId, side: 'head', line: 1, body: 'Please look at this.' },
  });
  expect(commentResponse.statusCode).toBe(201);
  const afterComment = DraftMutationResultSchema.parse(commentResponse.json());
  if (afterComment.kind !== 'accepted') throw new Error('expected the comment mutation to be accepted');
  const liveCommentId = afterComment.draft.comments.at(-1)!.id;

  const firstReplyResponse = await app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: {
      type: 'addReply',
      expectedRevision: afterComment.draft.revision,
      commentId: liveCommentId,
      replyId: CONVERSATION_FIXTURE_REPLY_IDS.developerFirst,
      body: 'Can you take a look at this?',
    },
  });
  expect(firstReplyResponse.statusCode).toBe(200);

  const agentReplyResponse = await app.inject({
    method: 'POST',
    url: '/api/agent/reply',
    headers: agentHeaders,
    payload: { commentId: liveCommentId, replyId: CONVERSATION_FIXTURE_REPLY_IDS.agent, body: 'Looking into it now.' },
  });
  expect(agentReplyResponse.statusCode).toBe(200);

  const draftAfterAgentReply = await app.inject({ method: 'GET', url: '/api/draft', headers: browserHeaders });
  const loadedAfterAgentReply = DraftLoadResponseSchema.parse(draftAfterAgentReply.json());
  if (loadedAfterAgentReply.kind !== 'current') throw new Error('expected a current draft after the agent reply');
  const revisionAfterAgentReply = loadedAfterAgentReply.draft.revision;

  const waitResponse = await app.inject({
    method: 'GET',
    url: `/api/agent/wait?after=${revisionAfterAgentReply}&timeout=1`,
    headers: agentHeaders,
  });
  expect(waitResponse.statusCode).toBe(200);

  const trailingReplyResponse = await app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: {
      type: 'addReply',
      expectedRevision: revisionAfterAgentReply,
      commentId: liveCommentId,
      replyId: CONVERSATION_FIXTURE_REPLY_IDS.developerTrailing,
      body: 'Any update?',
    },
  });
  expect(trailingReplyResponse.statusCode).toBe(200);
  const afterTrailingReply = DraftMutationResultSchema.parse(trailingReplyResponse.json());
  if (afterTrailingReply.kind !== 'accepted') throw new Error('expected the trailing reply mutation to be accepted');

  const finishResponse = await app.inject({
    method: 'POST',
    url: '/api/review-completion/finish',
    headers: browserHeaders,
    payload: { expectedRevision: afterTrailingReply.draft.revision },
  });
  expect(finishResponse.statusCode).toBe(201);
  expect(FinishReviewResultSchema.parse(finishResponse.json()).kind).toBe('completed');

  expect(delivered).toHaveLength(1);
  const document = parseCanonicalReviewExport(delivered[0]!);
  expect(document.schemaVersion).toBe(7);
  if (document.schemaVersion !== 7) throw new Error('unreachable');
  expect(document.conversation.sessionId).toBe('session_http_fixture');
  expect(document.conversation.lastCheckedAt).not.toBeNull();

  const exportedComment = document.files[0]!.comments[0]!;
  expect(exportedComment.id).toBe(liveCommentId);
  expect(exportedComment.agent).toEqual({ received: true, answered: true });
  expect(exportedComment.replies.map((reply) => reply.id)).toEqual([
    CONVERSATION_FIXTURE_REPLY_IDS.developerFirst,
    CONVERSATION_FIXTURE_REPLY_IDS.agent,
    CONVERSATION_FIXTURE_REPLY_IDS.developerTrailing,
  ]);
  expect(exportedComment.replies[0]!.agent).toEqual({ received: true, answered: true });
  expect(exportedComment.replies[1]!.agent).toBeUndefined();
  expect(exportedComment.replies[2]!.agent).toEqual({ received: false, answered: false });
}

async function runNotOptedInConversationFinish(
  app: FastifyInstance,
  fileId: string,
  delivered: Uint8Array[],
  expectedVersion: number,
): Promise<void> {
  const commentResponse = await app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: { type: 'addComment', expectedRevision: 0, fileId, side: 'head', line: 1, body: 'Please look at this.' },
  });
  expect(commentResponse.statusCode).toBe(201);
  const afterComment = DraftMutationResultSchema.parse(commentResponse.json());
  if (afterComment.kind !== 'accepted') throw new Error('expected the comment mutation to be accepted');

  const finishResponse = await app.inject({
    method: 'POST',
    url: '/api/review-completion/finish',
    headers: browserHeaders,
    payload: { expectedRevision: afterComment.draft.revision },
  });
  expect(finishResponse.statusCode).toBe(201);
  expect(FinishReviewResultSchema.parse(finishResponse.json()).kind).toBe('completed');

  expect(delivered).toHaveLength(1);
  const document = parseCanonicalReviewExport(delivered[0]!);
  expect(document.schemaVersion).toBe(expectedVersion);
  expect(document).not.toHaveProperty('conversation');
  for (const file of document.files) {
    for (const docComment of file.comments) {
      expect(docComment).not.toHaveProperty('replies');
      expect(docComment).not.toHaveProperty('agent');
    }
  }
}

afterEach(async () => {
  await Promise.all([...apps].map(async (app) => app.close()));
  apps.clear();
  await Promise.all(roots.splice(0).map(async (p) => rm(p, { recursive: true, force: true })));
  await Promise.all(fixtures.splice(0).map(async (fixture) => fixture.cleanup()));
});

describe('attached range Finish (D-01, D-02, D-03)', () => {
  test('opted-in session delivers a canonical V7 document with per-message receipt and answered state', async () => {
    const delivered: Uint8Array[] = [];
    const app = buildApp(await root(), delivered);

    const commentResponse = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'addComment', expectedRevision: 0, fileId, side: 'head', line: 1, body: 'Please look at this.' },
    });
    expect(commentResponse.statusCode).toBe(201);
    const afterComment = DraftMutationResultSchema.parse(commentResponse.json());
    if (afterComment.kind !== 'accepted') throw new Error('expected the comment mutation to be accepted');
    const liveCommentId = afterComment.draft.comments.at(-1)!.id;

    const firstReplyResponse = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: {
        type: 'addReply',
        expectedRevision: afterComment.draft.revision,
        commentId: liveCommentId,
        replyId: CONVERSATION_FIXTURE_REPLY_IDS.developerFirst,
        body: 'Can you take a look at this?',
      },
    });
    expect(firstReplyResponse.statusCode).toBe(200);

    const agentReplyResponse = await app.inject({
      method: 'POST',
      url: '/api/agent/reply',
      headers: agentHeaders,
      payload: { commentId: liveCommentId, replyId: CONVERSATION_FIXTURE_REPLY_IDS.agent, body: 'Looking into it now.' },
    });
    expect(agentReplyResponse.statusCode).toBe(200);

    const draftAfterAgentReply = await app.inject({ method: 'GET', url: '/api/draft', headers: browserHeaders });
    const loadedAfterAgentReply = DraftLoadResponseSchema.parse(draftAfterAgentReply.json());
    if (loadedAfterAgentReply.kind !== 'current') throw new Error('expected a current draft after the agent reply');
    const revisionAfterAgentReply = loadedAfterAgentReply.draft.revision;

    // Acknowledge everything up to (and including) the agent's own reply: the comment and the
    // first developer reply are both logged at or before this revision, so both become
    // `received: true`. The agent's own reply advances the revision but is never itself a
    // logged message (D-05), so acknowledging past it is safe.
    const waitResponse = await app.inject({
      method: 'GET',
      url: `/api/agent/wait?after=${revisionAfterAgentReply}&timeout=1`,
      headers: agentHeaders,
    });
    expect(waitResponse.statusCode).toBe(200);

    const trailingReplyResponse = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: {
        type: 'addReply',
        expectedRevision: revisionAfterAgentReply,
        commentId: liveCommentId,
        replyId: CONVERSATION_FIXTURE_REPLY_IDS.developerTrailing,
        body: 'Any update?',
      },
    });
    expect(trailingReplyResponse.statusCode).toBe(200);
    const afterTrailingReply = DraftMutationResultSchema.parse(trailingReplyResponse.json());
    if (afterTrailingReply.kind !== 'accepted') throw new Error('expected the trailing reply mutation to be accepted');

    const finishResponse = await app.inject({
      method: 'POST',
      url: '/api/review-completion/finish',
      headers: browserHeaders,
      payload: { expectedRevision: afterTrailingReply.draft.revision },
    });
    expect(finishResponse.statusCode).toBe(201);
    expect(FinishReviewResultSchema.parse(finishResponse.json()).kind).toBe('completed');

    expect(delivered).toHaveLength(1);
    const document = parseCanonicalReviewExport(delivered[0]!);
    expect(document.schemaVersion).toBe(7);
    if (document.schemaVersion !== 7) throw new Error('unreachable');
    expect(document.conversation.sessionId).toBe('session_http_fixture');
    expect(document.conversation.lastCheckedAt).not.toBeNull();

    const exportedComment = document.files[0]!.comments[0]!;
    expect(exportedComment.id).toBe(liveCommentId);
    expect(exportedComment.agent).toEqual({ received: true, answered: true });
    expect(exportedComment.replies.map((reply) => reply.id)).toEqual([
      CONVERSATION_FIXTURE_REPLY_IDS.developerFirst,
      CONVERSATION_FIXTURE_REPLY_IDS.agent,
      CONVERSATION_FIXTURE_REPLY_IDS.developerTrailing,
    ]);
    expect(exportedComment.replies[0]!.agent).toEqual({ received: true, answered: true });
    expect(exportedComment.replies[1]!.agent).toBeUndefined();
    expect(exportedComment.replies[2]!.agent).toEqual({ received: false, answered: false });
  });

  test('a session that did not opt in still delivers V2, byte-identically shaped, with no conversation or reply field', async () => {
    const delivered: Uint8Array[] = [];
    const app = buildNotOptedInApp(await root(), delivered);

    const commentResponse = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'addComment', expectedRevision: 0, fileId, side: 'head', line: 1, body: 'Please look at this.' },
    });
    expect(commentResponse.statusCode).toBe(201);
    const afterComment = DraftMutationResultSchema.parse(commentResponse.json());
    if (afterComment.kind !== 'accepted') throw new Error('expected the comment mutation to be accepted');

    const finishResponse = await app.inject({
      method: 'POST',
      url: '/api/review-completion/finish',
      headers: browserHeaders,
      payload: { expectedRevision: afterComment.draft.revision },
    });
    expect(finishResponse.statusCode).toBe(201);

    expect(delivered).toHaveLength(1);
    const document = parseCanonicalReviewExport(delivered[0]!);
    expect(document.schemaVersion).toBe(2);
    expect(document).not.toHaveProperty('conversation');
    for (const file of document.files) {
      for (const docComment of file.comments) {
        expect(docComment).not.toHaveProperty('replies');
        expect(docComment).not.toHaveProperty('agent');
      }
    }
  });
});

describe('attached exact-patch Finish (D-01, D-02, D-03)', () => {
  test('opted-in session delivers a canonical V7 document with per-message receipt and answered state', async () => {
    const delivered: Uint8Array[] = [];
    const app = await buildPatchApp(delivered);
    await runOptedInConversationFinish(app, patchFileId, delivered);
  });

  test('a session that did not opt in still delivers V3, byte-identically shaped, with no conversation or reply field', async () => {
    const delivered: Uint8Array[] = [];
    const app = await buildNotOptedInPatchApp(delivered);
    await runNotOptedInConversationFinish(app, patchFileId, delivered, 3);
  });
});

describe('attached uncommitted Finish (D-01, D-02, D-03)', () => {
  test('opted-in session delivers a canonical V7 document with per-message receipt and answered state', async () => {
    const fixture = await makeFixture();
    await fixture.write('tracked.txt', 'unstaged edit\n');
    const delivered: Uint8Array[] = [];
    const app = await buildUncommittedApp(uncommittedScopeFor(fixture), delivered);
    const discoveredFileId = await discoverFileId(app);
    await runOptedInConversationFinish(app, discoveredFileId, delivered);
  });

  test('a session that did not opt in still delivers V5, byte-identically shaped, with no conversation or reply field', async () => {
    const fixture = await makeFixture();
    await fixture.write('tracked.txt', 'unstaged edit\n');
    const delivered: Uint8Array[] = [];
    const app = await buildNotOptedInUncommittedApp(uncommittedScopeFor(fixture), delivered);
    const discoveredFileId = await discoverFileId(app);
    await runNotOptedInConversationFinish(app, discoveredFileId, delivered, 5);
  });
});

describe('attached standalone Finish (D-01, D-02, D-03)', () => {
  test('opted-in session delivers a canonical V7 document with per-message receipt and answered state', async () => {
    const fixture = await makeFixture();
    await fixture.write('a.txt', 'alpha\n');
    const delivered: Uint8Array[] = [];
    const app = await buildStandaloneApp(standaloneScopeFor(fixture, ['a.txt']), delivered);
    const discoveredFileId = await discoverFileId(app);
    await runOptedInConversationFinish(app, discoveredFileId, delivered);
  });

  test('a session that did not opt in still delivers V6, byte-identically shaped, with no conversation or reply field', async () => {
    const fixture = await makeFixture();
    await fixture.write('a.txt', 'alpha\n');
    const delivered: Uint8Array[] = [];
    const app = await buildNotOptedInStandaloneApp(standaloneScopeFor(fixture, ['a.txt']), delivered);
    const discoveredFileId = await discoverFileId(app);
    await runNotOptedInConversationFinish(app, discoveredFileId, delivered, 6);
  });
});
