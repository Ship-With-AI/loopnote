import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AgentConversationClient } from '../../src/cli/agent-conversation-client.js';

import type { SessionApp } from '../../src/server/app.js';
import { createSessionApp } from '../../src/server/app.js';
import type { ResolveConversationSessionResult } from '../../src/cli/session-discovery.js';
import {
  runReplyCommand,
  runWaitCommand,
  type RunReplyCommandDependencies,
  type RunWaitCommandDependencies,
} from '../../src/cli/agent-commands.js';
import type { AgentReplyResult, AgentWaitResponse } from '../../src/contracts/api.js';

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

async function addCommentReturningId(app: SessionApp, host: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: { host, origin: `http://${host}`, authorization: `Bearer ${browserToken}` },
    payload: { type: 'addComment', expectedRevision: 0, fileId, side: 'head', line: 1, body: 'A developer comment.' },
  });
  expect(response.statusCode).toBe(201);
  const parsed = response.json() as { draft: { comments: Array<{ id: string }> } };
  return parsed.draft.comments.at(-1)!.id;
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
  return { wait, reply: async () => { throw new Error('reply not stubbed'); }, close: () => undefined };
}

function replyDependenciesFor(captured: Captured, extra: RunReplyCommandDependencies = {}): RunReplyCommandDependencies {
  return {
    output: (message) => captured.diagnostics.push(message),
    stdout: async (bytes) => {
      captured.chunks.push(bytes);
    },
    setExitStatus: (status) => captured.exitStatuses.push(status),
    ...extra,
  };
}

function stubReplyClient(reply: AgentConversationClient['reply']): AgentConversationClient {
  return {
    wait: async () => { throw new Error('wait not stubbed'); },
    reply,
    close: () => undefined,
  };
}

function sampleThreadState(commentId: string) {
  return {
    commentId,
    state: 'open' as const,
    body: 'Original comment.',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    path: 'src/file.ts',
    side: 'head' as const,
    line: 1,
    replies: [],
  };
}

async function* asyncBody(text: string): AsyncIterable<Uint8Array> {
  yield new TextEncoder().encode(text);
}

async function* asyncBytes(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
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
      expect(captured.exitStatuses).toEqual([2]);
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

  test('a session that has ended writes one JSON object and exits 3', async () => {
    const captured = capture();
    const client = stubClient(async () => ({ status: 'ended', cursor: 0 }) satisfies AgentWaitResponse);

    await runWaitCommand(
      { cwd: '/tmp' },
      dependenciesFor(captured, { resolveSession: async () => resolvedFor(1, agentToken), client }),
    );

    expect(captured.exitStatuses).toEqual([3]);
    expect(captured.chunks).toHaveLength(1);
  });

  test('no live session found exits 2 with empty stdout, distinct from the ended case\'s exit 3', async () => {
    const captured = capture();
    const client = stubClient(vi.fn());

    await runWaitCommand(
      { cwd: '/tmp' },
      dependenciesFor(captured, { resolveSession: async () => ({ kind: 'none' }), client }),
    );

    expect(client.wait).not.toHaveBeenCalled();
    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
  });

  test('an ambiguous session (more than one live, no selector) exits 2 with empty stdout and a stderr listing naming each session\'s id, mode, start time and pid, with no token', async () => {
    const captured = capture();
    const client = stubClient(vi.fn());
    const startedAt = new Date().toISOString();

    await runWaitCommand(
      { cwd: '/tmp' },
      dependenciesFor(captured, {
        resolveSession: async () => ({
          kind: 'ambiguous',
          sessions: [
            { sessionId: 'session_aaa', mode: 'uncommitted', startedAt, pid: 111 },
            { sessionId: 'session_bbb', mode: 'revisions', startedAt, pid: 222 },
          ],
        }),
        client,
      }),
    );

    expect(client.wait).not.toHaveBeenCalled();
    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
    expect(captured.diagnostics).toHaveLength(1);
    const [message] = captured.diagnostics;
    expect(message).toContain('session_aaa');
    expect(message).toContain('session_bbb');
    expect(message).toContain('uncommitted');
    expect(message).toContain('revisions');
    expect(message).toContain(startedAt);
    expect(message).toContain('111');
    expect(message).toContain('222');
    expect(message!.includes(agentToken)).toBe(false);
  });
});

describe('runReplyCommand', () => {
  test('against a real listening session, reads the body from stdin and writes exactly one JSON object carrying the accepted reply, exiting 0 with the token in neither stream', async () => {
    const { app, port } = await listeningApp();
    const host = `127.0.0.1:${port}`;
    const commentId = await addCommentReturningId(app, host);
    const captured = capture();

    await runReplyCommand(
      { cwd: '/tmp', thread: commentId },
      replyDependenciesFor(captured, {
        resolveSession: async () => resolvedFor(port, agentToken),
        stdin: asyncBody('An agent answer.'),
      }),
    );

    expect(captured.exitStatuses).toEqual([0]);
    expect(captured.chunks).toHaveLength(1);
    const text = Buffer.from(captured.chunks[0]!).toString('utf8');
    expect(text.endsWith('\n')).toBe(true);
    const body = JSON.parse(text) as AgentReplyResult;
    expect(body.status).toBe('accepted');
    if (body.status === 'accepted') {
      expect(body.threadState.replies.at(-1)?.author).toBe('agent');
    }
    expect(text.includes(agentToken)).toBe(false);
    expect(captured.diagnostics.some((line) => line.includes(agentToken))).toBe(false);
  });

  test('with --body-file, the body is read from the file and standard input is never touched', async () => {
    const captured = capture();
    const file = join(await root(), 'reply-body.txt');
    await writeFile(file, 'From a file.', 'utf8');
    let seenBody: string | undefined;
    const client = stubReplyClient(async (input) => {
      seenBody = input.body;
      return { status: 'accepted', replyId: input.replyId, threadState: sampleThreadState(input.commentId) };
    });

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}`, bodyFile: file },
      replyDependenciesFor(captured, {
        resolveSession: async () => resolvedFor(1, agentToken),
        client,
        stdin: asyncBody('This must never be read.'),
      }),
    );

    expect(seenBody).toBe('From a file.');
    expect(captured.exitStatuses).toEqual([0]);
  });

  test('a body exceeding the comment-body bound is rejected locally with exit 2 and nothing on stdout, before any session resolution', async () => {
    const captured = capture();
    const resolveSession = vi.fn();

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, { resolveSession, stdin: asyncBody('a'.repeat(100_001)) }),
    );

    expect(resolveSession).not.toHaveBeenCalled();
    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
  });

  test('invalid UTF-8 in the body is rejected with exit 2 and nothing on stdout, before any session resolution', async () => {
    const captured = capture();
    const resolveSession = vi.fn();

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, { resolveSession, stdin: asyncBytes(Uint8Array.from([0xc3, 0x28])) }),
    );

    expect(resolveSession).not.toHaveBeenCalled();
    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
  });

  test('a whitespace-only body is rejected locally with exit 2 and nothing on stdout', async () => {
    const captured = capture();
    const resolveSession = vi.fn();

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, { resolveSession, stdin: asyncBody('   \n\t  ') }),
    );

    expect(resolveSession).not.toHaveBeenCalled();
    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
  });

  test('a transport failure retries with the exact same minted reply id, and the retry succeeds', async () => {
    const captured = capture();
    const seenIds: string[] = [];
    let callCount = 0;
    const client = stubReplyClient(async (input) => {
      seenIds.push(input.replyId);
      callCount += 1;
      if (callCount === 1) throw new Error('transport failure');
      return { status: 'accepted', replyId: input.replyId, threadState: sampleThreadState(input.commentId) };
    });

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, {
        resolveSession: async () => resolvedFor(1, agentToken),
        client,
        stdin: asyncBody('An answer.'),
      }),
    );

    expect(seenIds).toHaveLength(2);
    expect(seenIds[0]).toBe(seenIds[1]);
    expect(captured.exitStatuses).toEqual([0]);
  });

  test('a reply naming an unknown thread exits 2 with empty stdout and a stderr diagnostic', async () => {
    const captured = capture();
    const client = stubReplyClient(async () => ({ status: 'invalidTarget' }));

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, {
        resolveSession: async () => resolvedFor(1, agentToken),
        client,
        stdin: asyncBody('An answer.'),
      }),
    );

    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
    expect(captured.diagnostics.length).toBeGreaterThan(0);
  });

  test('a reply after the session has ended writes one JSON object and exits 3', async () => {
    const captured = capture();
    const client = stubReplyClient(async () => ({ status: 'ended' }));

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, {
        resolveSession: async () => resolvedFor(1, agentToken),
        client,
        stdin: asyncBody('An answer.'),
      }),
    );

    expect(captured.exitStatuses).toEqual([3]);
    expect(captured.chunks).toHaveLength(1);
  });

  test('a conflict-exhausted failure exits 1', async () => {
    const captured = capture();
    const client = stubReplyClient(async () => ({ status: 'conflictExhausted' }));

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, {
        resolveSession: async () => resolvedFor(1, agentToken),
        client,
        stdin: asyncBody('An answer.'),
      }),
    );

    expect(captured.exitStatuses).toEqual([1]);
    expect(captured.chunks).toHaveLength(0);
  });

  test('no live session found exits 2 with empty stdout, after the body validates but before any client call', async () => {
    const captured = capture();
    const client = stubReplyClient(vi.fn());

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, {
        resolveSession: async () => ({ kind: 'none' }),
        client,
        stdin: asyncBody('An answer.'),
      }),
    );

    expect(client.reply).not.toHaveBeenCalled();
    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
  });

  test('an ambiguous session (more than one live, no selector) exits 2 with empty stdout and a stderr listing naming each session\'s id, mode, start time and pid, with no token', async () => {
    const captured = capture();
    const client = stubReplyClient(vi.fn());
    const startedAt = new Date().toISOString();

    await runReplyCommand(
      { cwd: '/tmp', thread: `comment_${'a'.repeat(36)}` },
      replyDependenciesFor(captured, {
        resolveSession: async () => ({
          kind: 'ambiguous',
          sessions: [
            { sessionId: 'session_aaa', mode: 'uncommitted', startedAt, pid: 111 },
            { sessionId: 'session_bbb', mode: 'revisions', startedAt, pid: 222 },
          ],
        }),
        client,
        stdin: asyncBody('An answer.'),
      }),
    );

    expect(client.reply).not.toHaveBeenCalled();
    expect(captured.exitStatuses).toEqual([2]);
    expect(captured.chunks).toHaveLength(0);
    expect(captured.diagnostics).toHaveLength(1);
    const [message] = captured.diagnostics;
    expect(message).toContain('session_aaa');
    expect(message).toContain('session_bbb');
    expect(message).toContain('uncommitted');
    expect(message).toContain('revisions');
    expect(message).toContain(startedAt);
    expect(message).toContain('111');
    expect(message).toContain('222');
    expect(message!.includes(agentToken)).toBe(false);
  });
});
