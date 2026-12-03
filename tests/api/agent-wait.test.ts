import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { ConversationLivenessSchema } from '../../src/contracts/api.js';
import type { GroundedExactPatch, PinnedComparison, UncommittedScope } from '../../src/contracts/comparison.js';
import { comparisonKey } from '../../src/domain/comparison-key.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';
import {
  createSessionApp,
  createExactPatchSessionApp,
  createUncommittedSessionApp,
  createStandaloneSessionApp,
  type SessionApp,
} from '../../src/server/app.js';
import { AttachedCompletionCoordinator } from '../../src/server/attached-completion.js';
import { MAX_CONCURRENT_WAITERS } from '../../src/server/conversation.js';
import { createGitFixture, type GitFixture } from '../helpers/git-fixture.js';

const token = 't'.repeat(43);
const agentToken = 'a'.repeat(43);
const host = '127.0.0.1:43133';
const origin = `http://${host}`;
const fileId = `file_${'f'.repeat(43)}`;
const browserHeaders = { host, origin, authorization: `Bearer ${token}` };
const agentHeaders = { host, authorization: `Bearer ${agentToken}` };
const securityMessage =
  `This request is not available in the current session. Relaunch ${RENAME_MAP.displayName} from the terminal.`;

const apps = new Set<SessionApp>();
const roots: string[] = [];
const fixtures: GitFixture[] = [];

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
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-agent-wait-`));
  roots.push(value);
  return value;
}

async function makeFixture(): Promise<GitFixture> {
  const fixture = await createGitFixture();
  fixtures.push(fixture);
  return fixture;
}

function buildApp(repositoryRoot: string): SessionApp {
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
  await Promise.all(fixtures.splice(0).map(async (fixture) => fixture.cleanup()));
  await Promise.all(roots.splice(0).map(async (path) => rm(path, { recursive: true, force: true })));
});

function waitUrl(params: Readonly<{ after?: number; timeout?: number }> = {}): string {
  const query = new URLSearchParams();
  if (params.after !== undefined) query.set('after', String(params.after));
  if (params.timeout !== undefined) query.set('timeout', String(params.timeout));
  const qs = query.toString();
  return qs.length === 0 ? '/api/agent/wait' : `/api/agent/wait?${qs}`;
}

async function postComment(app: FastifyInstance, expectedRevision: number, body: string, line = 1) {
  return app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: { type: 'addComment', expectedRevision, fileId, side: 'head', line, body },
  });
}

// light-my-request's null socket schedules every response-body write through a real
// `setImmediate`, and `readEverythingElse` pushes a POST body the same way; under fake
// timers neither fires on its own. Advancing the fake clock by zero repeatedly drains each
// hop of that chain without ever advancing virtual time far enough to trip an unrelated
// real timeout (e.g. the survivor's own 30 s wait).
async function flushUntilSettled<T>(promise: Promise<T>): Promise<T> {
  let settled: { value: T } | undefined;
  void promise.then((value) => { settled = { value }; });
  while (settled === undefined) {
    await vi.advanceTimersByTimeAsync(0);
  }
  return settled.value;
}

function addedCommentId(response: { json(): unknown }): string {
  const parsed = response.json() as { draft: { comments: Array<{ id: string }> } };
  return parsed.draft.comments.at(-1)!.id;
}

describe('GET /api/agent/wait', () => {
  test('a held-open wait receives a developer comment posted through the browser mutation route', async () => {
    const app = buildApp(await root());
    const heldWait = app.inject({ method: 'GET', url: waitUrl({ timeout: 5 }), headers: agentHeaders });
    // The GET handler registers its waiter synchronously before its first await (no I/O on
    // that path); kicking both requests off together — rather than after an arbitrary real
    // delay — still proves the comment was observed while the wait was held open, because
    // the POST's own file-system-backed mutate() cannot resolve before that registration.
    const [response, posted] = await Promise.all([heldWait, postComment(app, 0, 'A developer comment.')]);
    expect(posted.statusCode).toBe(201);

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      cursor: number;
      events: Array<{ kind: string; threadId: string }>;
      threads: Record<string, { body: string; state: string }>;
    };
    expect(body.status).toBe('events');
    expect(body.cursor).toBe(1);
    expect(body.events).toHaveLength(1);
    expect(body.events[0]!.kind).toBe('comment');
    const threadId = body.events[0]!.threadId;
    expect(body.threads[threadId]).toMatchObject({ body: 'A developer comment.', state: 'open' });
  });

  test('a wait issued after the comment already landed answers immediately via the fast path', async () => {
    const app = buildApp(await root());
    const posted = await postComment(app, 0, 'Already here.');
    expect(posted.statusCode).toBe(201);

    const started = Date.now();
    const response = await app.inject({ method: 'GET', url: waitUrl({ timeout: 30 }), headers: agentHeaders });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(response.statusCode).toBe(200);
    const body = response.json() as { status: string; events: readonly unknown[] };
    expect(body.status).toBe('events');
    expect(body.events).toHaveLength(1);
  });

  test('a wait with no cursor delivers every comment made so far, not only the newest', async () => {
    const app = buildApp(await root());
    const first = await postComment(app, 0, 'First.');
    expect(first.statusCode).toBe(201);
    const second = await postComment(app, 1, 'Second.', 2);
    expect(second.statusCode).toBe(201);

    const response = await app.inject({ method: 'GET', url: waitUrl({ timeout: 5 }), headers: agentHeaders });
    const body = response.json() as { events: readonly unknown[] };
    expect(body.events).toHaveLength(2);
  });

  test('the observed revision tracks the draft even when a mutation produces no event', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Will be edited.');
    const commentId = addedCommentId(added);
    const edited = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'editComment', expectedRevision: 1, commentId, body: 'Edited body.' },
    });
    expect(edited.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: waitUrl({ timeout: 5 }), headers: agentHeaders });
    const body = response.json() as { status: string; cursor: number; events: readonly unknown[] };
    expect(body.status).toBe('events');
    expect(body.cursor).toBe(2);
    expect(body.events).toHaveLength(1);
  });

  test('an idempotent addReply retry appends nothing and delivers nothing new', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Needs a reply.');
    const commentId = addedCommentId(added);
    const replyPayload = {
      type: 'addReply' as const,
      commentId,
      replyId: 'reply_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      body: 'Developer reply.',
    };
    const first = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { ...replyPayload, expectedRevision: 1 },
    });
    expect(first.statusCode).toBe(200);
    const retry = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { ...replyPayload, expectedRevision: 2 },
    });
    expect(retry.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: waitUrl({ timeout: 5 }), headers: agentHeaders });
    const body = response.json() as { cursor: number; events: readonly unknown[] };
    expect(body.events).toHaveLength(2);
    expect(body.cursor).toBe(2);
  });

  test('the browser session token is rejected on the agent wait route', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: waitUrl(), headers: browserHeaders });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: 'request-unavailable', message: securityMessage });
  });
});

describe('cursor semantics over HTTP (D-02, D-03)', () => {
  test('a wait that times out with nothing new answers idle with the caller\'s cursor unchanged', async () => {
    vi.useFakeTimers();
    try {
      const app = buildApp(await root());
      const pending = app.inject({ method: 'GET', url: waitUrl({ after: 0, timeout: 5 }), headers: agentHeaders });
      await vi.advanceTimersByTimeAsync(5_000);
      const response = await pending;
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'idle', cursor: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  test('resending an already-used cursor re-delivers the identical event array', async () => {
    const app = buildApp(await root());
    const posted = await postComment(app, 0, 'Replay me.');
    expect(posted.statusCode).toBe(201);

    const first = await app.inject({ method: 'GET', url: waitUrl({ after: 0, timeout: 5 }), headers: agentHeaders });
    const second = await app.inject({ method: 'GET', url: waitUrl({ after: 0, timeout: 5 }), headers: agentHeaders });
    expect(second.json()).toEqual(first.json());
  });
});

describe('revision reset via draft recovery (D-03)', () => {
  test('a wait carrying a pre-recovery cursor receives the events recorded after the revision counter restarts, instead of idling forever', async () => {
    const repositoryRoot = await root();
    const bytes = Buffer.from('{"schemaVersion": 1, "invalid": true}', 'utf8');
    const fingerprint = createHash('sha256').update(bytes).digest('hex');
    const directory = join(repositoryRoot, RENAME_MAP.repoStateDir.replace(/\/$/, ''), 'drafts');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${comparisonKey('1'.repeat(40), '2'.repeat(40))}.json`), bytes);

    const app = buildApp(repositoryRoot);
    const recovered = await app.inject({
      method: 'POST',
      url: '/api/draft/recovery',
      headers: browserHeaders,
      payload: { expectedFingerprint: fingerprint },
    });
    expect(recovered.statusCode).toBe(201);

    const posted = await postComment(app, 0, 'After recovery.');
    expect(posted.statusCode).toBe(201);

    // A cursor from before the reset (the recovered draft's revision starts at 0, so any
    // cursor an agent held pre-corruption is now ahead of the observed revision) must still
    // deliver the post-recovery comment rather than idle for the rest of the session (D-03).
    const response = await app.inject({ method: 'GET', url: waitUrl({ after: 5, timeout: 5 }), headers: agentHeaders });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { status: string; events: readonly unknown[] };
    expect(body.status).toBe('events');
    expect(body.events).toHaveLength(1);
  });
});

describe('event kinds over HTTP (D-05, D-15)', () => {
  test('an accepted resolveComment appends one resolved event', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'To resolve.');
    const commentId = addedCommentId(added);
    const resolved = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'resolveComment', expectedRevision: 1, commentId },
    });
    expect(resolved.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: waitUrl({ after: 1, timeout: 5 }), headers: agentHeaders });
    const body = response.json() as { events: Array<{ kind: string; threadId: string }> };
    expect(body.events).toEqual([{ kind: 'resolved', cursor: 2, threadId: commentId }]);
  });

  test('an accepted reopenComment appends one reopened event', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'To resolve then reopen.');
    const commentId = addedCommentId(added);
    const resolved = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'resolveComment', expectedRevision: 1, commentId },
    });
    expect(resolved.statusCode).toBe(200);
    const reopened = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'reopenComment', expectedRevision: 2, commentId },
    });
    expect(reopened.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: waitUrl({ after: 2, timeout: 5 }), headers: agentHeaders });
    const body = response.json() as { events: Array<{ kind: string; threadId: string }> };
    expect(body.events).toEqual([{ kind: 'reopened', cursor: 3, threadId: commentId }]);
  });

  test('a developer reply to a resolved thread appends exactly one reply event, and the thread it carries shows the open state', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'Will be resolved then replied.');
    const commentId = addedCommentId(added);
    const resolved = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: { type: 'resolveComment', expectedRevision: 1, commentId },
    });
    expect(resolved.statusCode).toBe(200);
    const replied = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders,
      payload: {
        type: 'addReply',
        expectedRevision: 2,
        commentId,
        replyId: 'reply_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        body: 'Reopening reply.',
      },
    });
    expect(replied.statusCode).toBe(200);

    const response = await app.inject({ method: 'GET', url: waitUrl({ after: 2, timeout: 5 }), headers: agentHeaders });
    const body = response.json() as {
      events: Array<{ kind: string; threadId: string }>;
      threads: Record<string, { state: string }>;
    };
    expect(body.events).toHaveLength(1);
    expect(body.events[0]!.kind).toBe('reply');
    expect(body.threads[body.events[0]!.threadId]?.state).toBe('open');
  });
});

describe('teardown (D-11, D-12, D-17)', () => {
  test('a disconnecting client detaches only its own waiter and leaves no timer behind, while a concurrent waiter still receives the next event', async () => {
    const app = buildApp(await root());
    await app.ready();
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const aborting = app.inject({
        method: 'GET',
        url: waitUrl({ timeout: 30 }),
        headers: agentHeaders,
        signal: controller.signal,
      });
      let survivorDelivered = false;
      const survivor = app
        .inject({ method: 'GET', url: waitUrl({ timeout: 30 }), headers: agentHeaders })
        .then((response) => {
          survivorDelivered = true;
          return response;
        });
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(2);

      controller.abort();
      await expect(aborting).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      expect(survivorDelivered).toBe(false);

      const postedPromise = postComment(app, 0, 'Reaches the survivor.');
      const posted = await flushUntilSettled(postedPromise);
      expect(posted.statusCode).toBe(201);
      const response = await flushUntilSettled(survivor);
      expect(response.statusCode).toBe(200);
      const body = response.json() as { events: readonly unknown[] };
      expect(body.events).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a wait against a session whose attached coordinator is already terminal answers ended immediately', async () => {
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

    const response = await app.inject({ method: 'GET', url: waitUrl({ timeout: 30 }), headers: agentHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ended', cursor: 0 });
  });

  test('the configured server reports a request timeout of zero, so a hold longer than the header timeout is legal', async () => {
    const app = buildApp(await root());
    expect(app.server.requestTimeout).toBe(0);
  });
});

describe('concurrent wait admission over HTTP (T-28-23)', () => {
  test('holding one more wait than the cap releases the oldest request, which answers idle with its own cursor while the session keeps serving the rest', async () => {
    const app = buildApp(await root());
    await app.ready();

    const held = Array.from({ length: MAX_CONCURRENT_WAITERS }, () =>
      app.inject({ method: 'GET', url: waitUrl({ after: 0, timeout: 600 }), headers: agentHeaders }));
    // Let every handler reach its synchronous waiter registration before the next request.
    const registered = Promise.withResolvers<void>();
    setImmediate(registered.resolve);
    await registered.promise;
    const atCap = await app.inject({ method: 'GET', url: '/api/conversation/liveness', headers: browserHeaders });
    expect(ConversationLivenessSchema.parse(atCap.json()).inFlight).toBe(MAX_CONCURRENT_WAITERS);

    const admitted = app.inject({ method: 'GET', url: waitUrl({ after: 0, timeout: 600 }), headers: agentHeaders });
    const oldest = await held[0]!;
    expect(oldest.statusCode).toBe(200);
    expect(oldest.json()).toEqual({ status: 'idle', cursor: 0 });

    const stillAtCap = await app.inject({ method: 'GET', url: '/api/conversation/liveness', headers: browserHeaders });
    expect(ConversationLivenessSchema.parse(stillAtCap.json()).inFlight).toBe(MAX_CONCURRENT_WAITERS);

    await app.close();
    for (const response of await Promise.all([...held.slice(1), admitted])) {
      expect(response.json()).toEqual({ status: 'ended', cursor: 0 });
    }
  });
});

async function assertDrainEndsHeldWait(app: SessionApp): Promise<void> {
  let delivered = false;
  const held = app
    .inject({ method: 'GET', url: waitUrl({ timeout: 30 }), headers: agentHeaders })
    .then((response) => {
      delivered = true;
      return response;
    });
  // Let the handler's synchronous waiter registration run before closing.
  const flushed = Promise.withResolvers<void>();
  setImmediate(flushed.resolve);
  await flushed.promise;
  await app.close();
  // The preClose drain awaits every waiter's response-flushed promise before returning
  // (D-17): by the time close() has settled, the held response must already be delivered.
  expect(delivered).toBe(true);
  const response = await held;
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: 'ended', cursor: 0 });
}

describe('Finish/close drain, one case per session kind (D-11, D-17)', () => {
  test('revisions session: closing the app ends the held wait with its body fully written', async () => {
    const app = buildApp(await root());
    await assertDrainEndsHeldWait(app);
  });

  test('exact-patch session: closing the app ends the held wait with its body fully written', async () => {
    const repositoryRoot = await root();
    const grounded: GroundedExactPatch = {
      repositoryRoot,
      objectFormat: 'sha1',
      scope: {
        kind: 'exact-patch',
        digest: 'a'.repeat(64),
        validationTarget: { kind: 'repository' },
        submittedByteLength: 42,
      },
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
      contents: new Map([
        [fileId, { preimage: Buffer.from('before\n'), postimage: Buffer.from('after\n') }],
      ]),
    };
    const app = track(await createExactPatchSessionApp(grounded, {
      sessionToken: token,
      agentToken,
      conversationCapable: true,
      snapshotParent: repositoryRoot,
    }));
    await assertDrainEndsHeldWait(app);
  });

  test('uncommitted session: closing the app ends the held wait with its body fully written', async () => {
    const fixture = await makeFixture();
    const scope: UncommittedScope = {
      kind: 'uncommitted',
      sourceKind: 'unstaged',
      repositoryRoot: fixture.root,
      objectFormat: 'sha1',
      changedFiles: [],
    };
    const app = track(await createUncommittedSessionApp(scope, {
      sessionToken: token,
      agentToken,
      conversationCapable: true,
      snapshotRoot: await root(),
    }));
    await assertDrainEndsHeldWait(app);
  });

  test('standalone (files) session: closing the app ends the held wait with its body fully written', async () => {
    const fixture = await makeFixture();
    const scope: UncommittedScope = {
      kind: 'uncommitted',
      sourceKind: 'standalone',
      repositoryRoot: fixture.root,
      objectFormat: 'sha1',
      standaloneArguments: [],
      changedFiles: [],
    };
    const app = track(await createStandaloneSessionApp(scope, {
      sessionToken: token,
      agentToken,
      conversationCapable: true,
      snapshotRoot: await root(),
    }));
    await assertDrainEndsHeldWait(app);
  });
});
