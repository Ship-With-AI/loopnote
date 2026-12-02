import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

import type { PinnedComparison } from '../../src/contracts/comparison.js';
import { AgentSessionResponseSchema } from '../../src/contracts/api.js';
import { createSessionApp } from '../../src/server/app.js';
import { AttachedCompletionCoordinator } from '../../src/server/attached-completion.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';

const token = 't'.repeat(43);
const agentToken = 'a'.repeat(43);
const expectedHost = '127.0.0.1:43131';
const expectedOrigin = `http://${expectedHost}`;
const fileId = `file_${'f'.repeat(43)}`;
const securityMessage =
  `This request is not available in the current session. Relaunch ${RENAME_MAP.displayName} from the terminal.`;
const storageScope = `agent-${'0'.repeat(32)}`;

interface SecurityAwareApp extends FastifyInstance {
  bindSessionSecurity(target: { readonly expectedHost: string; readonly expectedOrigin: string }): void;
}

const apps = new Set<FastifyInstance>();
const roots: string[] = [];

afterEach(async () => {
  await Promise.all([...apps].map(async (app) => await app.close()));
  apps.clear();
  await Promise.all(roots.splice(0).map(async (path) => await rm(path, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-agent-auth-`));
  roots.push(value);
  return value;
}

function comparisonFor(repositoryRoot: string): PinnedComparison {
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
        oldPath: {
          bytesBase64url: Buffer.from('src/review.ts').toString('base64url'),
          display: 'src/review.ts',
          utf8: 'src/review.ts',
        },
        newPath: {
          bytesBase64url: Buffer.from('src/review.ts').toString('base64url'),
          display: 'src/review.ts',
          utf8: 'src/review.ts',
        },
        additions: 1,
        deletions: 1,
        availability: { kind: 'text' },
      },
    ],
    hasCommittedChanges: true,
  };
}

function statusFor(coordinator: AttachedCompletionCoordinator): 'active' | 'finishing' | 'ended' {
  if (coordinator.isTerminal()) return 'ended';
  const status = coordinator.status();
  switch (status.kind) {
    case 'waiting':
      return 'active';
    case 'finishing':
      return 'finishing';
    case 'completed':
      return 'ended';
    default: {
      const exhaustive: never = status;
      throw new Error(`Unhandled coordinator status: ${JSON.stringify(exhaustive)}`);
    }
  }
}

function buildApp(repositoryRoot: string, coordinator: AttachedCompletionCoordinator): SecurityAwareApp {
  const app = createSessionApp(comparisonFor(repositoryRoot), {
    sessionToken: token,
    agentToken,
    objectReader: {
      inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
      read: async (oid: string) => ({
        kind: 'available' as const,
        bytes: Buffer.from(oid === '4'.repeat(40) ? 'before\n' : 'after\n'),
      }),
    },
    attachedCompletion: {
      coordinator,
      storageScope,
      deliver: async () => true,
    },
    agentSession: () =>
      AgentSessionResponseSchema.parse({
        sessionId: 'session_test',
        mode: 'revisions' as const,
        status: statusFor(coordinator),
      }),
  } as never) as SecurityAwareApp;
  apps.add(app);
  app.bindSessionSecurity({ expectedHost, expectedOrigin });
  return app;
}

function browserHeaders(): Record<string, string> {
  return { host: expectedHost, authorization: `Bearer ${token}` };
}

function agentHeaders(): Record<string, string> {
  return { host: expectedHost, authorization: `Bearer ${agentToken}` };
}

function expectGenericDenial(response: { readonly statusCode: number; json(): unknown }): void {
  expect(response.statusCode).toBe(401);
  expect(response.json()).toEqual({ code: 'request-unavailable', message: securityMessage });
}

const BROWSER_ROUTES: ReadonlyArray<readonly [method: string, url: string]> = [
  ['GET', '/api/session'],
  ['GET', '/api/support/status'],
  ['POST', '/api/support/start'],
  ['POST', '/api/support/refresh'],
  ['GET', '/api/review-completion'],
  ['POST', '/api/review-completion/finish'],
  ['GET', '/api/patch-status'],
  ['GET', '/api/selector-drift'],
  ['POST', '/api/refresh'],
  ['GET', '/api/worktree-status'],
  ['POST', '/api/uncommitted/recover-draft'],
  ['GET', `/api/files/${fileId}`],
  ['GET', `/api/files/${fileId}/content`],
  ['GET', `/api/files/${fileId}/image`],
  ['GET', '/api/draft'],
  ['POST', '/api/draft/mutations'],
  ['POST', '/api/export'],
  ['GET', '/api/export/gitignore'],
  ['POST', '/api/export/gitignore'],
  ['POST', '/api/export/reveal'],
  ['POST', '/api/draft/recovery'],
  ['POST', '/api/draft/reveal'],
];

describe('agent token rejected on every browser route (AGENT-11, D-03)', () => {
  test.each(BROWSER_ROUTES)('%s %s denies the agent token with the generic body', async (method, url) => {
    const app = buildApp(await root(), new AttachedCompletionCoordinator());

    const response = await app.inject({ method: method as 'GET' | 'POST', url, headers: agentHeaders() });

    expectGenericDenial(response);
  });
});

describe('GET /api/agent/session — no query-string exception on the agent route', () => {
  test('?token=<agentToken> with no Authorization header is denied', async () => {
    const app = buildApp(await root(), new AttachedCompletionCoordinator());

    const response = await app.inject({
      method: 'GET',
      url: `/api/agent/session?token=${agentToken}`,
      headers: { host: expectedHost },
    });

    expectGenericDenial(response);
  });

  test('?token=<sessionToken> with no Authorization header is denied', async () => {
    const app = buildApp(await root(), new AttachedCompletionCoordinator());

    const response = await app.inject({
      method: 'GET',
      url: `/api/agent/session?token=${token}`,
      headers: { host: expectedHost },
    });

    expectGenericDenial(response);
  });

  test('browser token is denied, agent token is accepted', async () => {
    const app = buildApp(await root(), new AttachedCompletionCoordinator());

    const denied = await app.inject({ method: 'GET', url: '/api/agent/session', headers: browserHeaders() });
    expectGenericDenial(denied);

    const allowed = await app.inject({ method: 'GET', url: '/api/agent/session', headers: agentHeaders() });
    expect(allowed.statusCode).toBe(200);
  });
});

describe('POST /api/draft/mutations — agent token cannot create, edit, delete, resolve, reopen, or change the summary', () => {
  test('every mutation type is rejected and the draft store is never reached', async () => {
    const repositoryRoot = await root();
    const app = buildApp(repositoryRoot, new AttachedCompletionCoordinator());

    const added = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: browserHeaders(),
      payload: { type: 'addComment', expectedRevision: 0, fileId, side: 'head', line: 1, body: 'Keep this exact line.' },
    });
    expect(added.statusCode).toBe(201);
    const addedBody = added.json() as { draft: { comments: Array<{ id: string }> } };
    const commentId = addedBody.draft.comments[0]!.id;

    const before = await app.inject({ method: 'GET', url: '/api/draft', headers: browserHeaders() });
    const beforeBody = before.json();

    const agentMutations = [
      { type: 'addComment', expectedRevision: 1, fileId, side: 'head', line: 2, body: 'Should never land.' },
      { type: 'editComment', expectedRevision: 1, commentId, body: 'Should never land.' },
      { type: 'resolveComment', expectedRevision: 1, commentId },
      { type: 'reopenComment', expectedRevision: 1, commentId },
      { type: 'setSummary', expectedRevision: 1, markdown: 'Should never land.' },
      { type: 'deleteComment', expectedRevision: 1, commentId },
    ];

    for (const payload of agentMutations) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/draft/mutations',
        headers: agentHeaders(),
        payload,
      });
      expectGenericDenial(response);
    }

    const after = await app.inject({ method: 'GET', url: '/api/draft', headers: browserHeaders() });
    expect(after.json()).toEqual(beforeBody);
  });
});

describe('POST /api/review-completion/finish — agent token denied, coordinator unaffected', () => {
  test('the agent token cannot Finish the review', async () => {
    const coordinator = new AttachedCompletionCoordinator();
    const app = buildApp(await root(), coordinator);

    const response = await app.inject({
      method: 'POST',
      url: '/api/review-completion/finish',
      headers: { ...agentHeaders(), 'content-type': 'application/json' },
      payload: JSON.stringify({ expectedRevision: 0 }),
    });

    expectGenericDenial(response);
    expect(coordinator.status().kind).toBe('waiting');
  });
});

describe('no oracle distinguishes which token class a path expects (D-04)', () => {
  test('agent-token-on-browser-route and browser-token-on-agent-route rejections are byte-identical', async () => {
    const app = buildApp(await root(), new AttachedCompletionCoordinator());

    const agentOnBrowserRoute = await app.inject({
      method: 'POST',
      url: '/api/draft/mutations',
      headers: agentHeaders(),
    });
    const browserOnAgentRoute = await app.inject({
      method: 'GET',
      url: '/api/agent/session',
      headers: browserHeaders(),
    });

    expect(agentOnBrowserRoute.statusCode).toBe(browserOnAgentRoute.statusCode);
    expect(agentOnBrowserRoute.json()).toEqual(browserOnAgentRoute.json());
  });
});
