import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';

import type { PinnedComparison } from '../../src/contracts/comparison.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';
import {
  createSessionApp,
  type CreateSessionAppOptions,
  type SessionApp,
} from '../../src/server/app.js';
import { AttachedCompletionCoordinator } from '../../src/server/attached-completion.js';
import { createDraftStore, type DraftStore, type DraftMutationResult } from '../../src/server/draft-store.js';

const token = 't'.repeat(43);
const agentToken = 'a'.repeat(43);
const host = '127.0.0.1:43134';
const origin = `http://${host}`;
const fileId = `file_${'f'.repeat(43)}`;
const browserHeaders = { host, origin, authorization: `Bearer ${token}` };
const agentHeaders = { host, authorization: `Bearer ${agentToken}` };
const securityMessage =
  `This request is not available in the current session. Relaunch ${RENAME_MAP.displayName} from the terminal.`;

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
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-agent-reply-`));
  roots.push(value);
  return value;
}

function buildApp(repositoryRoot: string, overrides: Partial<CreateSessionAppOptions> = {}): SessionApp {
  const app = createSessionApp(comparison(repositoryRoot), {
    sessionToken: token,
    agentToken,
    conversationCapable: true,
    objectReader: {
      inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
      read: async (oid: string) => ({
        kind: 'available' as const,
        bytes: Buffer.from(oid === '4'.repeat(40) ? 'before\n' : 'line one\nline two\nline three\n'),
      }),
    },
    ...overrides,
  });
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

function track(app: SessionApp): SessionApp {
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

afterEach(async () => {
  await Promise.all([...apps].map(async (app) => app.close()));
  apps.clear();
  await Promise.all(roots.splice(0).map(async (path) => rm(path, { recursive: true, force: true })));
});

async function postComment(app: FastifyInstance, expectedRevision: number, body: string, line = 1) {
  return app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: { type: 'addComment', expectedRevision, fileId, side: 'head', line, body },
  });
}

async function postAgentReply(app: FastifyInstance, commentId: string, replyId: string, body: string) {
  return app.inject({
    method: 'POST',
    url: '/api/agent/reply',
    headers: agentHeaders,
    payload: { commentId, replyId, body },
  });
}

function addedCommentId(response: { json(): unknown }): string {
  const parsed = response.json() as { draft: { comments: Array<{ id: string }> } };
  return parsed.draft.comments.at(-1)!.id;
}

async function waitAll(app: FastifyInstance, after = 0) {
  return app.inject({ method: 'GET', url: `/api/agent/wait?after=${after}&timeout=5`, headers: agentHeaders });
}

// Wraps a real draft store so its `mutate` returns a synthetic `revisionConflict` for a
// bounded number of calls (after skipping the setup calls the test itself makes through the
// browser route), then delegates to the real store. The synthetic conflict's `actualRevision`
// always comes from the real store's own `load()`, so the coordinator's retry converges the
// instant the synthetic conflicts run out (28-RESEARCH.md Pattern 5).
function wrapWithConflicts(
  store: DraftStore,
  options: Readonly<{ skip: number; conflicts: number }>,
): Readonly<{ store: DraftStore; attempts: () => number }> {
  let calls = 0;
  let conflictsLeft = options.conflicts;
  const wrapped: DraftStore = {
    ...store,
    async mutate(input): Promise<DraftMutationResult> {
      calls += 1;
      if (calls <= options.skip || conflictsLeft <= 0) {
        return store.mutate(input);
      }
      conflictsLeft -= 1;
      const current = await store.load();
      return Object.freeze({
        kind: 'revisionConflict' as const,
        expectedRevision: input.expectedRevision,
        actualRevision: current.revision,
        latest: current,
      });
    },
  };
  return { store: wrapped, attempts: () => calls - options.skip };
}

const PINNED_COMPARISON = {
  baseCommitOid: '1'.repeat(40),
  headCommitOid: '2'.repeat(40),
  mergeBaseOid: '3'.repeat(40),
};

describe('POST /api/agent/reply — author fixing (D-08, T-28-12)', () => {
  test('a well-formed reply is stored with author agent and the route answers with the reply id and the thread state', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Thread needing an answer.');
    const commentId = addedCommentId(added);
    const replyId = `reply_${'1'.repeat(36)}`;

    const response = await postAgentReply(app, commentId, replyId, 'The agent answers.');
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      replyId: string;
      threadState: { replies: Array<{ author: string; body: string; id: string }> };
    };
    expect(body.status).toBe('accepted');
    expect(body.replyId).toBe(replyId);
    expect(body.threadState.replies).toEqual([{ id: replyId, author: 'agent', body: 'The agent answers.', createdAt: expect.any(String) }]);
  });

  test('a strict request schema rejects an author-shaped field outright', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Thread.');
    const commentId = addedCommentId(added);

    const response = await app.inject({
      method: 'POST',
      url: '/api/agent/reply',
      headers: agentHeaders,
      payload: { commentId, replyId: `reply_${'2'.repeat(36)}`, body: 'Trying to spoof.', author: 'developer' },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe('POST /api/agent/reply — bounded CAS retry (D-08, D-17, T-28-13, T-28-14)', () => {
  test('a conflict that resolves on the second attempt produces a normal acceptance with no caller-visible retry', async () => {
    const repositoryRoot = await root();
    const draftStore = createDraftStore({ repositoryRoot, comparison: PINNED_COMPARISON });
    const wrapped = wrapWithConflicts(draftStore, { skip: 1, conflicts: 1 });
    const app = buildApp(repositoryRoot, { draftStore: wrapped.store });
    const added = await postComment(app, 0, 'Needs an agent answer.');
    const commentId = addedCommentId(added);

    const response = await postAgentReply(app, commentId, `reply_${'3'.repeat(36)}`, 'Converges on retry.');
    expect(response.statusCode).toBe(200);
    expect((response.json() as { status: string }).status).toBe('accepted');
    expect(wrapped.attempts()).toBe(2);
  });

  test('a store that conflicts forever stops after a bounded number of attempts and returns a distinct exhaustion result', async () => {
    const repositoryRoot = await root();
    const draftStore = createDraftStore({ repositoryRoot, comparison: PINNED_COMPARISON });
    const wrapped = wrapWithConflicts(draftStore, { skip: 1, conflicts: 100 });
    const app = buildApp(repositoryRoot, { draftStore: wrapped.store });
    const added = await postComment(app, 0, 'Needs an agent answer.');
    const commentId = addedCommentId(added);

    const response = await postAgentReply(app, commentId, `reply_${'4'.repeat(36)}`, 'Never converges.');
    expect((response.json() as { status: string }).status).toBe('conflictExhausted');
    expect(wrapped.attempts()).toBe(5);
  });
});

describe('POST /api/agent/reply — idempotency, resolved threads, missing threads (D-07, D-08)', () => {
  test('re-sending the same reply id is accepted both times and leaves exactly one reply on the thread', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Needs an answer.');
    const commentId = addedCommentId(added);
    const replyId = `reply_${'5'.repeat(36)}`;

    const first = await postAgentReply(app, commentId, replyId, 'The agent answers.');
    expect((first.json() as { status: string }).status).toBe('accepted');
    const retry = await postAgentReply(app, commentId, replyId, 'The agent answers.');
    expect((retry.json() as { status: string }).status).toBe('accepted');

    const waited = await waitAll(app);
    const body = waited.json() as { threads: Record<string, { replies: readonly unknown[] }> };
    expect(body.threads[commentId]!.replies).toHaveLength(1);
  });

  test('a reply to a resolved thread is stored and the thread stays resolved', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Will be resolved.');
    const commentId = addedCommentId(added);
    const resolved = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'resolveComment', expectedRevision: 1, commentId },
    });
    expect(resolved.statusCode).toBe(200);

    const response = await postAgentReply(app, commentId, `reply_${'6'.repeat(36)}`, 'Answering anyway.');
    const body = response.json() as { status: string; threadState: { state: string; replies: readonly unknown[] } };
    expect(body.status).toBe('accepted');
    expect(body.threadState.state).toBe('resolved');
    expect(body.threadState.replies).toHaveLength(1);
  });

  test('a reply naming a comment that does not exist answers with the invalid-target failure', async () => {
    const app = buildApp(await root());
    const response = await postAgentReply(app, `comment_${'7'.repeat(36)}`, `reply_${'7'.repeat(36)}`, 'No such thread.');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ status: 'invalidTarget' });
  });
});

describe('POST /api/agent/reply — terminal gate and token denial (D-11, D-03)', () => {
  test('a reply against a session whose attached coordinator is already terminal answers ended, without touching the draft', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    coordinator.cancel();
    const app = createSessionApp(comparison(await root()), {
      sessionToken: token,
      agentToken,
      conversationCapable: true,
      objectReader: {
        inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
        read: async () => ({ kind: 'available' as const, bytes: Buffer.from('before\n') }),
      },
      attachedCompletion: {
        coordinator,
        storageScope: `agent-${'a'.repeat(32)}`,
        deliver: async () => true,
      },
    });
    track(app);

    const response = await postAgentReply(app, `comment_${'8'.repeat(36)}`, `reply_${'8'.repeat(36)}`, 'Too late.');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ended' });
  });

  test('the browser session token is rejected on the agent reply route', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Thread.');
    const commentId = addedCommentId(added);
    const response = await app.inject({
      method: 'POST',
      url: '/api/agent/reply',
      headers: browserHeaders,
      payload: { commentId, replyId: `reply_${'9'.repeat(36)}`, body: 'Spoofed sender.' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: 'request-unavailable', message: securityMessage });
  });
});

describe('agent replies never echo back to wait (D-05, D-03)', () => {
  test('an accepted agent reply appends no event, while the revision still advances to the draft\'s true current value', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Thread.');
    const commentId = addedCommentId(added);
    const replyId = `reply_${'a'.repeat(1)}0${'a'.repeat(34)}`;

    const agentReply = await postAgentReply(app, commentId, replyId, 'The agent answers.');
    expect((agentReply.json() as { status: string }).status).toBe('accepted');

    const waited = await waitAll(app, 0);
    const body = waited.json() as { status: string; events: Array<{ kind: string }>; cursor: number };
    expect(body.status).toBe('events');
    expect(body.events).toEqual([{ kind: 'comment', cursor: 1, threadId: commentId }]);
    expect(body.cursor).toBe(2);
  });

  test('comment, developer reply, agent reply, then a same-revision retry of the developer reply delivers exactly two events, with the cursor at the draft\'s true revision', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Thread.');
    const commentId = addedCommentId(added);
    const devReplyId = `reply_${'1'.repeat(36)}`;

    const devReply = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'addReply', expectedRevision: 1, commentId, replyId: devReplyId, body: 'Dev reply.' },
    });
    expect(devReply.statusCode).toBe(200);

    const agentReply = await postAgentReply(app, commentId, `reply_${'2'.repeat(36)}`, 'Agent reply.');
    expect((agentReply.json() as { status: string }).status).toBe('accepted');

    const retry = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'addReply', expectedRevision: 3, commentId, replyId: devReplyId, body: 'Dev reply.' },
    });
    expect(retry.statusCode).toBe(200);

    const waited = await waitAll(app, 0);
    const body = waited.json() as { events: readonly unknown[]; cursor: number };
    expect(body.events).toHaveLength(2);
    expect(body.cursor).toBe(3);
  });
});

describe('the listen-answer-listen loop (D-05, D-15)', () => {
  test('comment, agent reply, developer follow-up — wait never names the agent\'s own reply, and the follow-up carries both messages in order with their authors', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Thread for the loop.');
    const commentId = addedCommentId(added);

    const firstWait = await waitAll(app, 0);
    const firstBody = firstWait.json() as { status: string; cursor: number; events: Array<{ kind: string }> };
    expect(firstBody.status).toBe('events');
    expect(firstBody.events).toEqual([{ kind: 'comment', cursor: 1, threadId: commentId }]);

    const agentReply = await postAgentReply(app, commentId, `reply_${'3'.repeat(36)}`, 'The agent answers.');
    expect((agentReply.json() as { status: string }).status).toBe('accepted');

    const held = app.inject({
      method: 'GET',
      url: `/api/agent/wait?after=${firstBody.cursor}&timeout=10`,
      headers: agentHeaders,
    });

    const devFollowUp = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: {
        type: 'addReply',
        expectedRevision: 2,
        commentId,
        replyId: `reply_${'4'.repeat(36)}`,
        body: 'Developer follow-up.',
      },
    });
    expect(devFollowUp.statusCode).toBe(200);

    const response = await held;
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      events: Array<{ kind: string; threadId: string }>;
      threads: Record<string, { replies: Array<{ author: string; body: string }> }>;
    };
    expect(body.events).toEqual([{ kind: 'reply', cursor: 3, threadId: commentId }]);
    expect(body.threads[commentId]!.replies.map((r) => ({ author: r.author, body: r.body }))).toEqual([
      { author: 'agent', body: 'The agent answers.' },
      { author: 'developer', body: 'Developer follow-up.' },
    ]);
  });

  test('after the drain has run, a reply against the same terminal coordinator answers ended — distinct from no-session', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    coordinator.cancel();
    const app = createSessionApp(comparison(await root()), {
      sessionToken: token,
      agentToken,
      conversationCapable: true,
      objectReader: {
        inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
        read: async () => ({ kind: 'available' as const, bytes: Buffer.from('before\n') }),
      },
      attachedCompletion: {
        coordinator,
        storageScope: `agent-${'b'.repeat(32)}`,
        deliver: async () => true,
      },
    });
    track(app);

    const waited = await waitAll(app, 0);
    expect(waited.json()).toEqual({ status: 'ended', cursor: 0 });
    const replied = await postAgentReply(app, `comment_${'9'.repeat(36)}`, `reply_${'5'.repeat(36)}`, 'Too late.');
    expect(replied.json()).toEqual({ status: 'ended' });
  });

  test('a reply accepted in the one-microtask window around the drain still answers ended to the caller, and the draft write is not lost', async () => {
    const repositoryRoot = await root();
    const coordinator = new AttachedCompletionCoordinator();
    const draftStore = createDraftStore({ repositoryRoot, comparison: PINNED_COMPARISON });
    let armed = false;
    // Simulates Finish's `settle` landing in the exact microtask window the reply's own
    // `mutate` is still resolving in: the underlying write succeeds first, then — before
    // `reply()`'s post-mutate terminal recheck runs — the coordinator flips terminal.
    const racingStore: DraftStore = {
      ...draftStore,
      async mutate(mutateInput) {
        const result = await draftStore.mutate(mutateInput);
        if (armed) coordinator.cancel();
        return result;
      },
    };
    const app = createSessionApp(comparison(repositoryRoot), {
      sessionToken: token,
      agentToken,
      conversationCapable: true,
      objectReader: {
        inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
        read: async () => ({ kind: 'available' as const, bytes: Buffer.from('before\n') }),
      },
      draftStore: racingStore,
      attachedCompletion: {
        coordinator,
        storageScope: `agent-${'d'.repeat(32)}`,
        deliver: async () => true,
      },
    });
    track(app);
    const added = await postComment(app, 0, 'Thread.');
    const commentId = addedCommentId(added);

    armed = true;
    const replyId = `reply_${'6'.repeat(36)}`;
    const response = await postAgentReply(app, commentId, replyId, 'Racing the drain.');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ended' });

    // The underlying write is not lost even though the caller saw `ended` — it is simply
    // unreported, exactly as 28-RESEARCH.md Pattern 8 describes.
    const persisted = await draftStore.load();
    expect(persisted.comments.find((comment) => comment.id === commentId)?.replies).toEqual([
      { id: replyId, author: 'agent', body: 'Racing the drain.', createdAt: expect.any(String) },
    ]);
  });
});
