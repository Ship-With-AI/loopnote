import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import type { PinnedComparison } from '../../src/contracts/comparison.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';
import { createSessionApp, type SessionApp } from '../../src/server/app.js';

const token = 'r'.repeat(43);
const agentToken = 'g'.repeat(43);
const host = '127.0.0.1:43151';
const origin = `http://${host}`;
const fileId = `file_${'f'.repeat(43)}`;
const browserHeaders = { host, origin, authorization: `Bearer ${token}` };
const agentHeaders = { host, authorization: `Bearer ${agentToken}` };
const securityMessage =
  `This request is not available in the current session. Relaunch ${RENAME_MAP.displayName} from the terminal.`;
const revisionUrl = '/api/conversation/revision';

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
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-conversation-revision-`));
  roots.push(value);
  return value;
}

function buildApp(
  repositoryRoot: string,
  options: Readonly<{ conversationCapable?: boolean; onRead?: () => void }> = {},
): SessionApp {
  const app = createSessionApp(comparison(repositoryRoot), {
    sessionToken: token,
    agentToken,
    ...(options.conversationCapable === false ? {} : { conversationCapable: true as const }),
    objectReader: {
      inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
      read: async (oid: string) => {
        options.onRead?.();
        return {
          kind: 'available' as const,
          bytes: Buffer.from(oid === '4'.repeat(40) ? 'before\n' : 'line one\nline two\nline three\n'),
        };
      },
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

async function postComment(app: SessionApp, expectedRevision: number, body: string, line = 1) {
  return app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload: { type: 'addComment', expectedRevision, fileId, side: 'head', line, body },
  });
}

describe('revision probe response shape (D-07)', () => {
  test('reports the current draft revision after a comment is added', async () => {
    const app = buildApp(await root());
    const added = await postComment(app, 0, 'first');
    expect(added.statusCode).toBe(201);

    const response = await app.inject({ method: 'GET', url: revisionUrl, headers: browserHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ kind: 'current', revision: 1 });
  });

  test('reports the no-draft-yet state rather than inventing a revision', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: revisionUrl, headers: browserHeaders });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ kind: 'missing' });
  });
});

describe('token class on the revision probe (D-16, T-28-17)', () => {
  test('accepts the browser token', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: revisionUrl, headers: browserHeaders });
    expect(response.statusCode).toBe(200);
  });

  test('rejects the agent token with the generic denial envelope', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: revisionUrl, headers: agentHeaders });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ code: 'request-unavailable', message: securityMessage });
  });
});

describe('query-key rejection on the revision probe', () => {
  test('rejects any query key with the same guard the other read routes use', async () => {
    const app = buildApp(await root());
    const response = await app.inject({ method: 'GET', url: `${revisionUrl}?after=1`, headers: browserHeaders });
    expect(response.statusCode).toBe(400);
  });
});

describe('absent route for a non-conversation-capable session', () => {
  test('the probe route does not exist outside a conversation-capable session', async () => {
    const app = buildApp(await root(), { conversationCapable: false });
    const response = await app.inject({ method: 'GET', url: revisionUrl, headers: browserHeaders });
    expect(response.statusCode).toBe(404);
  });
});

describe('zero-object-read proof (T-29-19)', () => {
  test('the probe spawns no object read while a draft read on the same fixture does', async () => {
    let readCount = 0;
    const app = buildApp(await root(), {
      onRead: () => {
        readCount += 1;
      },
    });
    const added = await postComment(app, 0, 'first');
    expect(added.statusCode).toBe(201);
    readCount = 0;

    const probeResponse = await app.inject({ method: 'GET', url: revisionUrl, headers: browserHeaders });
    expect(probeResponse.statusCode).toBe(200);
    expect(readCount).toBe(0);

    const draftResponse = await app.inject({ method: 'GET', url: '/api/draft', headers: browserHeaders });
    expect(draftResponse.statusCode).toBe(200);
    expect(readCount).toBeGreaterThan(0);
  });
});
