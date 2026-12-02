import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AgentConversationClient } from '../../src/cli/agent-conversation-client.js';

import type { SessionApp } from '../../src/server/app.js';
import { createSessionApp } from '../../src/server/app.js';
import type { ResolveConversationSessionResult } from '../../src/cli/session-discovery.js';
import { runWaitCommand, type RunWaitCommandDependencies } from '../../src/cli/agent-commands.js';
import type { AgentWaitResponse } from '../../src/contracts/api.js';

const browserToken = 'b'.repeat(43);
const agentToken = 'a'.repeat(43);
const fileId = `file_${'f'.repeat(43)}`;
const roots: string[] = [];

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), 'loopnote-agent-commands-'));
  roots.push(value);
  return value;
}

const apps = new Set<SessionApp>();

function exactPath(value: string) {
  return { utf8: value, display: value, bytesBase64url: Buffer.from(value, 'utf8').toString('base64url') };
}

function comparison(repositoryRoot: string) {
  return {
    repositoryRoot,
    objectFormat: 'sha1' as const,
    base: { label: 'main', oid: '1'.repeat(40) },
    head: { label: 'feature', oid: '2'.repeat(40) },
    mergeBaseOid: '3'.repeat(40),
    changedFiles: [
      {
        id: fileId,
        status: { code: 'M' as const, kind: 'modified' as const, similarity: null },
        oldMode: '100644',
        newMode: '100644',
        oldBlobOid: '4'.repeat(40),
        newBlobOid: '5'.repeat(40),
        oldPath: exactPath('src/file.ts'),
        newPath: exactPath('src/file.ts'),
        additions: 1,
        deletions: 1,
        availability: { kind: 'text' as const },
      },
    ],
    hasCommittedChanges: true,
  };
}

async function listeningApp(): Promise<Readonly<{ app: SessionApp; port: number }>> {
  const app = createSessionApp(comparison(await root()), {
    sessionToken: browserToken,
    agentToken,
    conversationCapable: true,
    objectReader: {
      inspect: async () => ({ kind: 'available' as const, objectType: 'blob', size: 12 }),
      read: async () => ({ kind: 'available' as const, bytes: Buffer.from('before\n') }),
    },
  });
  apps.add(app);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('expected a bound address');
  app.bindSessionSecurity({
    expectedHost: `127.0.0.1:${address.port}`,
    expectedOrigin: `http://127.0.0.1:${address.port}`,
  });
  return { app, port: address.port };
}

function resolvedFor(port: number, token: string): ResolveConversationSessionResult {
  return {
    kind: 'resolved',
    path: '/tmp/agent-commands-fixture/.loopnote/sessions/session_test.json',
    descriptor: {
      schemaVersion: 1,
      sessionId: 'session_test',
      port,
      agentToken: token,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      mode: 'uncommitted',
    },
  };
}

async function addComment(app: SessionApp, port: number, host: string): Promise<void> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: { host, origin: `http://${host}`, authorization: `Bearer ${browserToken}` },
    payload: { type: 'addComment', expectedRevision: 0, fileId, side: 'head', line: 1, body: 'A developer comment.' },
  });
  expect(response.statusCode).toBe(201);
  void port;
}

type Captured = {
  readonly chunks: Uint8Array[];
  readonly diagnostics: string[];
  readonly exitStatuses: number[];
};

function capture(): Captured {
  return { chunks: [], diagnostics: [], exitStatuses: [] };
}

function dependenciesFor(captured: Captured, extra: RunWaitCommandDependencies = {}): RunWaitCommandDependencies {
  return {
    output: (message) => captured.diagnostics.push(message),
    stdout: async (bytes) => {
      captured.chunks.push(bytes);
    },
    setExitStatus: (status) => captured.exitStatuses.push(status),
    ...extra,
  };
}

function stubClient(wait: AgentConversationClient['wait']): AgentConversationClient {
  return { wait, close: () => undefined };
}

afterEach(async () => {
  await Promise.all([...apps].map(async (app) => app.close()));
  apps.clear();
  await Promise.all(roots.splice(0).map(async (path) => rm(path, { recursive: true, force: true })));
});

describe('runWaitCommand', () => {
  test('against a real listening session, writes exactly one JSON object carrying the comment to stdout and exits 0, with the token in neither stream', async () => {
    const { app, port } = await listeningApp();
    await addComment(app, port, `127.0.0.1:${port}`);
    const captured = capture();

    await runWaitCommand(
      { cwd: '/tmp' },
      dependenciesFor(captured, { resolveSession: async () => resolvedFor(port, agentToken) }),
    );

    expect(captured.exitStatuses).toEqual([0]);
    expect(captured.chunks).toHaveLength(1);
    const text = Buffer.from(captured.chunks[0]!).toString('utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(() => JSON.parse(text)).not.toThrow();
    const body = JSON.parse(text) as AgentWaitResponse;
    expect(body.status).toBe('events');
    if (body.status === 'events') {
      expect(body.events).toHaveLength(1);
      expect(Object.values(body.threads)[0]?.body).toBe('A developer comment.');
    }
    expect(text.includes(agentToken)).toBe(false);
    expect(captured.diagnostics.some((line) => line.includes(agentToken))).toBe(false);
  });

  test('with no --timeout, the request asks for 90 seconds', async () => {
    const captured = capture();
    let seenTimeout: number | undefined;
    const client = stubClient(async (input) => {
      seenTimeout = input.timeoutSeconds;
      return { status: 'idle', cursor: 0 } satisfies AgentWaitResponse;
    });

    await runWaitCommand(
      { cwd: '/tmp' },
      dependenciesFor(captured, { resolveSession: async () => resolvedFor(1, agentToken), client }),
    );

    expect(seenTimeout).toBe(90);
    expect(captured.exitStatuses).toEqual([0]);
  });

  test.each([1, 600])('--timeout %d is accepted at the range boundary', async (timeout) => {
    const captured = capture();
    let seenTimeout: number | undefined;
    const client = stubClient(async (input) => {
      seenTimeout = input.timeoutSeconds;
      return { status: 'idle', cursor: 0 } satisfies AgentWaitResponse;
    });

    await runWaitCommand(
      { cwd: '/tmp', timeout: String(timeout) },
      dependenciesFor(captured, { resolveSession: async () => resolvedFor(1, agentToken), client }),
    );

    expect(seenTimeout).toBe(timeout);
    expect(captured.exitStatuses).toEqual([0]);
  });

  test.each(['0', '601', 'not-a-number'])(
    '--timeout %s is rejected before any request or session resolution',
    async (timeout) => {
      const captured = capture();
      const client = stubClient(vi.fn());
      const resolveSession = vi.fn();

      await runWaitCommand(
        { cwd: '/tmp', timeout },
        dependenciesFor(captured, { resolveSession, client }),
      );

      expect(client.wait).not.toHaveBeenCalled();
      expect(resolveSession).not.toHaveBeenCalled();
      expect(captured.exitStatuses).toHaveLength(1);
      expect(captured.exitStatuses[0]).not.toBe(0);
      expect(captured.diagnostics).toHaveLength(1);
    },
  );

  test('--after is passed through to the client unchanged, never interpreted', async () => {
    const captured = capture();
    let seenAfter: string | undefined;
    const client = stubClient(async (input) => {
      seenAfter = input.after;
      return { status: 'idle', cursor: 0 } satisfies AgentWaitResponse;
    });

    await runWaitCommand(
      { cwd: '/tmp', after: 'not-a-number-opaque-cursor' },
      dependenciesFor(captured, { resolveSession: async () => resolvedFor(1, agentToken), client }),
    );

    expect(seenAfter).toBe('not-a-number-opaque-cursor');
    expect(captured.exitStatuses).toEqual([0]);
  });

  test('omitting --after passes no after value through to the client', async () => {
    const captured = capture();
    let sawAfterKey = true;
    const client = stubClient(async (input) => {
      sawAfterKey = 'after' in input && input.after !== undefined;
      return { status: 'idle', cursor: 0 } satisfies AgentWaitResponse;
    });

    await runWaitCommand(
      { cwd: '/tmp' },
      dependenciesFor(captured, { resolveSession: async () => resolvedFor(1, agentToken), client }),
    );

    expect(sawAfterKey).toBe(false);
    expect(captured.exitStatuses).toEqual([0]);
  });
});
