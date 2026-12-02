import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, test } from 'vitest';

import type { PinnedComparison } from '../../src/contracts/comparison.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';
import { createSessionApp } from '../../src/server/app.js';

const token = 't'.repeat(43);
const agentToken = 'a'.repeat(43);
const host = '127.0.0.1:43133';
const origin = `http://${host}`;
const fileId = `file_${'f'.repeat(43)}`;
const browserHeaders = { host, origin, authorization: `Bearer ${token}` };
const agentHeaders = { host, authorization: `Bearer ${agentToken}` };
const securityMessage =
  `This request is not available in the current session. Relaunch ${RENAME_MAP.displayName} from the terminal.`;

const apps = new Set<FastifyInstance>();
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
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-agent-wait-`));
  roots.push(value);
  return value;
}

function buildApp(repositoryRoot: string): FastifyInstance {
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

async function postComment(app: FastifyInstance, expectedRevision: number, body: string, line = 1) {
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
