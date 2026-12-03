import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, afterEach } from 'vitest';

import type { ConversationThread } from '../../src/contracts/api.js';
import type { PinnedComparison } from '../../src/contracts/comparison.js';
import { ReviewDraftV1Schema, type ReviewDraftV1, type DraftReply } from '../../src/contracts/draft.js';
import { comparisonKey } from '../../src/domain/comparison-key.js';
import { buildDurableAnchor } from '../../src/domain/anchor.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';
import { createSessionApp, type SessionApp } from '../../src/server/app.js';
import { createConversationCoordinator } from '../../src/server/conversation.js';

const token = 't'.repeat(43);
const agentToken = 'a'.repeat(43);
const host = '127.0.0.1:43140';
const origin = `http://${host}`;
const fileId = `file_${'f'.repeat(43)}`;
const browserHeaders = { host, origin, authorization: `Bearer ${token}` };
const agentHeaders = { host, authorization: `Bearer ${agentToken}` };
const securityMessage =
  `This request is not available in the current session. Relaunch ${RENAME_MAP.displayName} from the terminal.`;
const livenessUrl = '/api/conversation/liveness';

const apps = new Set<SessionApp>();
const roots: string[] = [];

function exactPath(value: string) {
  return {
    utf8: value,
    display: value,
    bytesBase64url: Buffer.from(value, 'utf8').toString('base64url'),
  };
}

function comparison(repositoryRoot: string): PinnedComparison {
  return {
    repositoryRoot,
    objectFormat: 'sha1',
    base: { label: 'main', oid: '1'.repeat(40) },
    head: { label: 'feature', oid: '2'.repeat(40) },
    mergeBaseOid: '3'.repeat(40),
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
  };
}

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-conversation-liveness-`));
  roots.push(value);
  return value;
}

function buildApp(repositoryRoot: string, conversationCapable = true): SessionApp {
  const app = createSessionApp(comparison(repositoryRoot), {
    sessionToken: token,
    agentToken,
    ...(conversationCapable ? { conversationCapable: true as const } : {}),
    objectReader: {
      inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
      read: async (oid: string) => ({
        kind: 'available' as const,
        bytes: Buffer.from(oid === '4'.repeat(40) ? 'before\n' : 'line one\nline two\nline three\n'),
      }),
    },
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

afterEach(async () => {
  await Promise.all([...apps].map(async (app) => app.close()));
  apps.clear();
  await Promise.all(roots.splice(0).map(async (path) => rm(path, { recursive: true, force: true })));
});

function waitUrl(params: Readonly<{ after?: number; timeout?: number }> = {}): string {
  const query = new URLSearchParams();
  if (params.after !== undefined) query.set('after', String(params.after));
  if (params.timeout !== undefined) query.set('timeout', String(params.timeout));
  const qs = query.toString();
  return qs.length === 0 ? '/api/agent/wait' : `/api/agent/wait?${qs}`;
}

async function postComment(app: SessionApp, expectedRevision: number, body: string, line = 1) {
  return app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: { type: 'addComment', expectedRevision, fileId, side: 'head', line, body },
  });
}

function addedCommentId(response: { json(): unknown }): string {
  const parsed = response.json() as { draft: { comments: Array<{ id: string }> } };
  return parsed.draft.comments.at(-1)!.id;
}

function draftRevision(response: { json(): unknown }): number {
  const parsed = response.json() as { draft: { revision: number } };
  return parsed.draft.revision;
}

function tick(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setImmediate(resolve);
  return promise;
}

type LivenessBody = Readonly<{
  lastCheckedAt?: string;
  inFlight: number;
  threads: ReadonlyArray<Readonly<{ commentId: string; received: boolean; awaitingAnswer: boolean }>>;
}>;

function livenessBody(response: { json(): unknown }): LivenessBody {
  return response.json() as LivenessBody;
}

// --- coordinator-level fixtures (direct createConversationCoordinator, no HTTP) ---

const baseOid = 'a'.repeat(40);
const headOid = 'b'.repeat(40);
const mergeBaseOid = 'c'.repeat(40);

function unitCommentId(index: number): string {
  return `comment_${String(index).padStart(4, '0')}${'a'.repeat(32)}`;
}

function unitAnchor(line = 1) {
  return buildDurableAnchor({
    path: exactPath('src/unit-file.ts'),
    safeDisplayPath: 'src/unit-file.ts',
    side: 'head',
    blobOid: '5'.repeat(40),
    line,
    text: 'line one\nline two\nline three\n',
  });
}

function unitComment(
  id: string,
  state: 'open' | 'resolved',
  replies: readonly DraftReply[] = [],
): ReviewDraftV1['comments'][number] {
  const base = {
    id,
    body: 'A comment.',
    anchor: unitAnchor(),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...(replies.length > 0 ? { replies } : {}),
  };
  return state === 'open'
    ? { ...base, state: 'open' as const }
    : { ...base, state: 'resolved' as const, resolvedAt: '2026-01-01T00:00:00.000Z' };
}

function unitDraft(revision: number, comments: ReviewDraftV1['comments'] = []): ReviewDraftV1 {
  return ReviewDraftV1Schema.parse({
    schemaVersion: 1,
    comparison: { baseCommitOid: baseOid, headCommitOid: headOid, mergeBaseOid },
    revision,
    summary: '',
    comments,
  });
}

function unitThread(id: string, overrides: Partial<ConversationThread> = {}): ConversationThread {
  return {
    commentId: id,
    state: 'open',
    body: 'A comment.',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    path: 'src/unit-file.ts',
    side: 'head',
    line: 1,
    replies: [],
    ...overrides,
  };
}

function unitCoordinator(threadsById: ReadonlyMap<string, ConversationThread>) {
  let current: ReviewDraftV1 = unitDraft(0, []);
  const coordinator = createConversationCoordinator({
    draftStore: {
      canonicalPath: '/dev/null',
      load: async () => current,
      loadState: async () => ({ kind: 'current' as const, path: '/dev/null', raw: Buffer.alloc(0), draft: current }),
      mutate: async () => { throw new Error('draftStore.mutate is not exercised by this test file'); },
      settle: async () => { throw new Error('draftStore.settle is not exercised by this test file'); },
      recover: async () => { throw new Error('draftStore.recover is not exercised by this test file'); },
    },
    hydrateThreads: async (ids) =>
      new Map(ids.flatMap((id) => (threadsById.has(id) ? [[id, threadsById.get(id)!] as const] : []))),
    isTerminal: () => false,
  });
  return {
    coordinator,
    setDraft: (next: ReviewDraftV1) => { current = next; },
  };
}

describe('coordinator-level acknowledgement cursor (D-09)', () => {
  test('[trigger 1] an out-of-range --after acknowledges nothing: a thread created afterwards is NOT received until a later wait carries its revision', async () => {
    const id = unitCommentId(1);
    const { coordinator, setDraft } = unitCoordinator(new Map([[id, unitThread(id)]]));

    // wait --after 9007199254740991 — acknowledges nothing beyond the then-current (zero) revision.
    void coordinator.wait({ after: Number.MAX_SAFE_INTEGER, timeoutMs: 1_000 });

    const nextDraft = unitDraft(1, [unitComment(id, 'open')]);
    setDraft(nextDraft);
    coordinator.recordAccepted({
      mutationType: 'addComment',
      replyAuthor: undefined,
      appliedAgainstRevision: 0,
      draft: nextDraft,
      commentId: id,
    });

    const before = await coordinator.liveness();
    expect(before.threads.find((entry) => entry.commentId === id)?.received).toBe(false);

    // A later wait that actually carries the new revision acknowledges it.
    void coordinator.wait({ after: 1, timeoutMs: 1_000 });
    const after = await coordinator.liveness();
    expect(after.threads.find((entry) => entry.commentId === id)?.received).toBe(true);
  });

  test('[trigger 2] recordReset re-seeds the acknowledged cursor: a thread created after the reset is NOT received until a wait after the reset acknowledges it', async () => {
    const idBefore = unitCommentId(1);
    const idAfter = unitCommentId(2);
    const { coordinator, setDraft } = unitCoordinator(
      new Map([[idBefore, unitThread(idBefore)], [idAfter, unitThread(idAfter)]]),
    );

    const preResetDraft = unitDraft(1, [unitComment(idBefore, 'open')]);
    setDraft(preResetDraft);
    coordinator.recordAccepted({
      mutationType: 'addComment',
      replyAuthor: undefined,
      appliedAgainstRevision: 0,
      draft: preResetDraft,
      commentId: idBefore,
    });
    // Acknowledge the pre-reset event, raising the acknowledged cursor well above zero.
    void coordinator.wait({ after: 1, timeoutMs: 1_000 });

    // Recovery restarts the revision counter and must re-seed the acknowledged cursor too —
    // otherwise a post-reset thread at the same low revision would wrongly read "received".
    const recoveredDraft = unitDraft(0, []);
    setDraft(recoveredDraft);
    coordinator.recordReset(recoveredDraft);

    const postResetDraft = unitDraft(1, [unitComment(idAfter, 'open')]);
    setDraft(postResetDraft);
    coordinator.recordAccepted({
      mutationType: 'addComment',
      replyAuthor: undefined,
      appliedAgainstRevision: 0,
      draft: postResetDraft,
      commentId: idAfter,
    });

    const before = await coordinator.liveness();
    expect(before.threads.find((entry) => entry.commentId === idAfter)?.received).toBe(false);

    void coordinator.wait({ after: 1, timeoutMs: 1_000 });
    const after = await coordinator.liveness();
    expect(after.threads.find((entry) => entry.commentId === idAfter)?.received).toBe(true);
  });
});

describe('GET /api/conversation/liveness', () => {
  test('lastCheckedAt is stamped when a wait request arrives, before the wait resolves', async () => {
    const app = buildApp(await root());
    const held = app.inject({ method: 'GET', url: waitUrl({ timeout: 90 }), headers: agentHeaders });
    await tick();

    const probe = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(probe.statusCode).toBe(200);
    const body = livenessBody(probe);
    expect(body.lastCheckedAt).toBeDefined();
    expect(Number.isNaN(Date.parse(body.lastCheckedAt!))).toBe(false);

    // `held` is still open (90 s timeout, nothing new); afterEach's app.close() drains it via
    // endAllWaiters, so this test never needs to wait for it.
    void held;
  });

  test('[trigger 1, HTTP level] a wait carrying an out-of-range cursor acknowledges nothing: a new thread is NOT received until a later wait carries its revision', async () => {
    const app = buildApp(await root());
    const openWait = app.inject({
      method: 'GET',
      url: waitUrl({ after: Number.MAX_SAFE_INTEGER, timeout: 90 }),
      headers: agentHeaders,
    });
    await tick();

    const posted = await postComment(app, 0, 'New thread.');
    expect(posted.statusCode).toBe(201);
    const commentId = addedCommentId(posted);
    const revision = draftRevision(posted);

    const before = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(before).threads.find((entry) => entry.commentId === commentId)?.received).toBe(false);

    const ackWait = app.inject({ method: 'GET', url: waitUrl({ after: revision, timeout: 90 }), headers: agentHeaders });
    await tick();

    const after = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(after).threads.find((entry) => entry.commentId === commentId)?.received).toBe(true);

    void openWait;
    void ackWait;
  });

  test('[trigger 2, HTTP level] a draft recovery re-seeds the acknowledged cursor: a thread created after recovery is NOT received until a wait after recovery acknowledges it', async () => {
    const repositoryRoot = await root();
    const app = buildApp(repositoryRoot);

    const posted = await postComment(app, 0, 'Pre-recovery thread.');
    expect(posted.statusCode).toBe(201);
    const preRevision = draftRevision(posted);
    const ackBeforeReset = app.inject({
      method: 'GET',
      url: waitUrl({ after: preRevision, timeout: 90 }),
      headers: agentHeaders,
    });
    await tick();
    void ackBeforeReset;

    const bytes = Buffer.from('{"schemaVersion": 1, "invalid": true}', 'utf8');
    const fingerprint = createHash('sha256').update(bytes).digest('hex');
    const directory = join(repositoryRoot, RENAME_MAP.repoStateDir.replace(/\/$/, ''), 'drafts');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${comparisonKey('1'.repeat(40), '2'.repeat(40))}.json`), bytes);

    const recovered = await app.inject({
      method: 'POST',
      url: '/api/draft/recovery',
      headers: browserHeaders,
      payload: { expectedFingerprint: fingerprint },
    });
    expect(recovered.statusCode).toBe(201);

    const postRecovery = await postComment(app, 0, 'Post-recovery thread.');
    expect(postRecovery.statusCode).toBe(201);
    const commentId = addedCommentId(postRecovery);
    const postRecoveryRevision = draftRevision(postRecovery);

    const before = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(before).threads.find((entry) => entry.commentId === commentId)?.received).toBe(false);

    const ackAfterRecovery = app.inject({
      method: 'GET',
      url: waitUrl({ after: postRecoveryRevision, timeout: 90 }),
      headers: agentHeaders,
    });
    await tick();

    const after = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(after).threads.find((entry) => entry.commentId === commentId)?.received).toBe(true);

    void ackAfterRecovery;
  });
});

describe('awaiting-agent-answer flag (D-10)', () => {
  test('an open thread with no replies at all is awaiting an agent answer', async () => {
    const app = buildApp(await root());
    const posted = await postComment(app, 0, 'Needs an answer.');
    const commentId = addedCommentId(posted);

    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(response).threads.find((entry) => entry.commentId === commentId)?.awaitingAnswer).toBe(true);
  });

  test('an agent reply clears the awaiting-answer flag', async () => {
    const app = buildApp(await root());
    const posted = await postComment(app, 0, 'Needs an answer.');
    const commentId = addedCommentId(posted);
    const replied = await app.inject({
      method: 'POST',
      url: '/api/agent/reply',
      headers: agentHeaders,
      payload: { commentId, replyId: 'reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', body: 'Here is the answer.' },
    });
    expect(replied.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(response).threads.find((entry) => entry.commentId === commentId)?.awaitingAnswer).toBe(false);
  });

  test('a developer follow-up after an agent reply sets the awaiting-answer flag again', async () => {
    const app = buildApp(await root());
    const posted = await postComment(app, 0, 'Needs an answer.');
    const commentId = addedCommentId(posted);
    const replied = await app.inject({
      method: 'POST',
      url: '/api/agent/reply',
      headers: agentHeaders,
      payload: { commentId, replyId: 'reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', body: 'Here is the answer.' },
    });
    expect(replied.statusCode).toBe(200);
    const followUp = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: {
        type: 'addReply',
        expectedRevision: 2,
        commentId,
        replyId: 'reply_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        body: 'Follow-up question.',
      },
    });
    expect(followUp.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(response).threads.find((entry) => entry.commentId === commentId)?.awaitingAnswer).toBe(true);
  });

  test('resolving a thread clears the awaiting-answer flag even though the latest message is still developer-authored', async () => {
    const app = buildApp(await root());
    const posted = await postComment(app, 0, 'Needs an answer.');
    const commentId = addedCommentId(posted);
    const resolved = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'resolveComment', expectedRevision: 1, commentId },
    });
    expect(resolved.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(response).threads.find((entry) => entry.commentId === commentId)?.awaitingAnswer).toBe(false);
  });
});

describe('in-flight wait count (D-09)', () => {
  test('the in-flight count matches the number of waits currently held open', async () => {
    const app = buildApp(await root());
    const baseline = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(baseline).inFlight).toBe(0);

    const first = app.inject({ method: 'GET', url: waitUrl({ timeout: 90 }), headers: agentHeaders });
    await tick();
    const afterFirst = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(afterFirst).inFlight).toBe(1);

    const second = app.inject({ method: 'GET', url: waitUrl({ after: 0, timeout: 90 }), headers: agentHeaders });
    await tick();
    const afterSecond = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(afterSecond).inFlight).toBe(2);

    const posted = await postComment(app, 0, 'Drain both.');
    expect(posted.statusCode).toBe(201);
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    expect(firstResponse.statusCode).toBe(200);
    expect(secondResponse.statusCode).toBe(200);

    const afterDrain = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(livenessBody(afterDrain).inFlight).toBe(0);
  });
});

describe('token class on the liveness route (D-16, T-28-17)', () => {
  test('the browser token is accepted', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(response.statusCode).toBe(200);
  });

  test('the agent token is rejected with the generic denial', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: agentHeaders });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: 'request-unavailable', message: securityMessage });
  });
});

describe('response shape (D-03, D-16)', () => {
  test('the response carries no cursor field and no token', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    const body = response.json() as Record<string, unknown>;
    expect(body).not.toHaveProperty('cursor');
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(agentToken);
    expect(serialized).not.toContain(token);
  });
});

describe('absent route for a non-conversation-capable session (D-16)', () => {
  test('the route does not exist', async () => {
    const app = buildApp(await root(), false);
    const response = await app.inject({ method: 'GET', url: livenessUrl, headers: browserHeaders });
    expect(response.statusCode).toBe(404);
  });
});
