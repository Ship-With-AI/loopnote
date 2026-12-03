import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import type { AgentReplyResult, AgentWaitResponse } from '../../src/contracts/api.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';
import { readSessionDescriptor } from '../../src/server/session-descriptor.js';
import { createGitFixture, type GitFixture } from '../helpers/git-fixture.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const executablePath = join(repositoryRoot, 'dist', 'bin', `${RENAME_MAP.binCommand}.mjs`);
const reviewRequestKind = `${RENAME_MAP.kindPrefix}.review-request` as const;

// A fake `open` ahead of PATH so the attached session's real browser-opener call (the `open`
// npm package shells out to an OS command named `open` on darwin) never tries to launch a GUI
// browser in CI — the same device pinned-session.spec.ts already uses.
const fakeBinRoot = mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-agent-wait-reply-fakebin-`));
const scratchRoot = mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-agent-wait-reply-scratch-`));

test.beforeAll(() => {
  writeFileSync(join(fakeBinRoot, 'open'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
});

test.afterAll(() => {
  rmSync(fakeBinRoot, { force: true, recursive: true });
  rmSync(scratchRoot, { force: true, recursive: true });
});

interface AttachedConversationRequest {
  readonly kind: typeof reviewRequestKind;
  readonly schemaVersion: 1;
  readonly mode: 'revisions';
  readonly conversation: true;
  readonly revisions: Readonly<{ readonly base: string; readonly head: string }>;
}

function conversationRequest(repository: GitFixture): AttachedConversationRequest {
  return {
    kind: reviewRequestKind,
    schemaVersion: 1,
    mode: 'revisions',
    conversation: true,
    revisions: { base: repository.baseRef, head: repository.headRef },
  };
}

interface SpawnedChild {
  readonly child: ChildProcess;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly stdoutDescriptor: number;
  readonly stderrDescriptor: number;
}

// `waitForExit` is awaited separately from, and strictly before, any read of a child's capture
// file (Pitfall 10) — this function never attaches a `'data'` listener to a child pipe; stdout
// and stderr are real files opened with `openSync` and read back from disk after exit.
async function waitForExit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  const { promise, resolve: resolveExit, reject } = Promise.withResolvers<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>();
  child.once('error', reject);
  child.once('exit', (code, signal) => resolveExit({ code, signal }));
  return await promise;
}

async function waitForText(path: string, predicate: (content: string) => boolean): Promise<string> {
  const { promise, resolve: resolveWait, reject } = Promise.withResolvers<string>();
  const deadline = Date.now() + 10_000;
  const interval = setInterval(() => {
    const content = existsSync(path) ? readFileSync(path, 'utf8') : '';
    if (predicate(content)) {
      clearInterval(interval);
      resolveWait(content);
      return;
    }
    if (Date.now() >= deadline) {
      clearInterval(interval);
      reject(new Error(`[behavioral] timed out waiting for CLI output:\n${content}`));
    }
  }, 25);
  return await promise;
}

async function pollUntil(predicate: () => Promise<boolean>, description: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    const { promise, resolve: resolveWait } = Promise.withResolvers<void>();
    setTimeout(resolveWait, 25);
    await promise;
  }
  throw new Error(`[behavioral] timed out waiting for: ${description}`);
}

function sessionsDirectoryFor(root: string): string {
  return join(root, RENAME_MAP.repoStateDir.replace(/\/$/, ''), 'sessions');
}

async function waitForSessionDescriptor(sessionsDirectory: string): Promise<string> {
  await pollUntil(async () => {
    if (!existsSync(sessionsDirectory)) return false;
    return readdirSync(sessionsDirectory).some((name) => name.endsWith('.json'));
  }, `a session descriptor in ${sessionsDirectory}`);
  const [name] = readdirSync(sessionsDirectory).filter((entry) => entry.endsWith('.json'));
  return join(sessionsDirectory, name!);
}

// Separate stdout/stderr file descriptors (never a merged capture, D-11): the attached
// process's own stdout must stay provably empty until Finish, while the URL/fallback/
// session-id hint lines land on stderr.
function startAttachedSession(repository: GitFixture): SpawnedChild {
  const stdoutPath = join(scratchRoot, `attached-stdout-${randomUUID()}.log`);
  const stderrPath = join(scratchRoot, `attached-stderr-${randomUUID()}.log`);
  const stdoutDescriptor = openSync(stdoutPath, 'w');
  const stderrDescriptor = openSync(stderrPath, 'w');
  const environment = { ...process.env };
  delete environment.CMUX_WORKSPACE_ID;
  delete environment.FORCE_COLOR;
  delete environment.NO_COLOR;
  const child = spawn(process.execPath, [executablePath], {
    cwd: repository.nestedCwd,
    env: { ...environment, PATH: `${fakeBinRoot}:${process.env.PATH ?? ''}` },
    stdio: ['pipe', stdoutDescriptor, stderrDescriptor],
  });
  child.stdin!.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
  child.stdin!.end(JSON.stringify(conversationRequest(repository)));
  return { child, stdoutPath, stderrPath, stdoutDescriptor, stderrDescriptor };
}

async function waitForSessionLoopbackUrl(session: SpawnedChild): Promise<string> {
  const output = await waitForText(
    session.stderrPath,
    (content) =>
      /http:\/\/127\.0\.0\.1:\d+\/#token=[A-Za-z0-9_-]{43,}/.test(content) ||
      session.child.exitCode !== null ||
      session.child.signalCode !== null,
  );
  const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#token=[A-Za-z0-9_-]{43,}/);
  expect(match?.[0], `[behavioral] attached session exited before publishing a loopback URL. stderr:\n${output}`).toBeDefined();
  return match![0];
}

// A `wait`/`reply` child, resolving the session itself from the fixture's nested subdirectory
// (never passed a port) — its stdout/stderr are real files, read only after its own exit.
function spawnAgentChild(args: readonly string[], cwd: string, stdinBody?: string): SpawnedChild {
  const stdoutPath = join(scratchRoot, `child-stdout-${randomUUID()}.log`);
  const stderrPath = join(scratchRoot, `child-stderr-${randomUUID()}.log`);
  const stdoutDescriptor = openSync(stdoutPath, 'w');
  const stderrDescriptor = openSync(stderrPath, 'w');
  const child = spawn(process.execPath, [executablePath, ...args], {
    cwd,
    stdio: [stdinBody === undefined ? 'ignore' : 'pipe', stdoutDescriptor, stderrDescriptor],
  });
  if (stdinBody !== undefined) child.stdin!.end(stdinBody);
  return { child, stdoutPath, stderrPath, stdoutDescriptor, stderrDescriptor };
}

async function finishChild(spawned: SpawnedChild): Promise<Readonly<{ code: number | null; stdout: string; stderr: string }>> {
  const { code } = await waitForExit(spawned.child);
  closeSync(spawned.stdoutDescriptor);
  closeSync(spawned.stderrDescriptor);
  return { code, stdout: readFileSync(spawned.stdoutPath, 'utf8'), stderr: readFileSync(spawned.stderrPath, 'utf8') };
}

function authHeaders(host: string, token: string, json = false): Record<string, string> {
  return {
    host,
    origin: `http://${host}`,
    authorization: `Bearer ${token}`,
    ...(json ? { 'content-type': 'application/json' } : {}),
  };
}

async function currentDraftRevision(host: string, browserToken: string): Promise<number> {
  const response = await fetch(`http://${host}/api/draft`, { headers: authHeaders(host, browserToken) });
  const body = (await response.json()) as { kind: string; draft?: { revision: number } };
  if (body.kind === 'missing') return 0;
  if (body.kind !== 'current' || body.draft === undefined) {
    throw new Error(`[behavioral] expected a current or missing draft, got: ${JSON.stringify(body)}`);
  }
  return body.draft.revision;
}

async function firstChangedFileId(host: string, browserToken: string): Promise<string> {
  const response = await fetch(`http://${host}/api/session`, { headers: authHeaders(host, browserToken) });
  const body = (await response.json()) as { files: ReadonlyArray<{ fileId: string }> };
  const [first] = body.files;
  if (first === undefined) throw new Error('[behavioral] fixture produced no changed files');
  return first.fileId;
}

async function postDeveloperComment(host: string, browserToken: string, fileId: string): Promise<string> {
  const expectedRevision = await currentDraftRevision(host, browserToken);
  const response = await fetch(`http://${host}/api/draft/mutations`, {
    method: 'POST',
    headers: authHeaders(host, browserToken, true),
    body: JSON.stringify({
      type: 'addComment',
      expectedRevision,
      fileId,
      side: 'head',
      line: 1,
      body: 'A developer comment for the agent.',
    }),
  });
  const result = (await response.json()) as { kind: string; draft?: { comments: ReadonlyArray<{ id: string }> } };
  if (result.kind !== 'accepted' || result.draft === undefined) {
    throw new Error(`[behavioral] comment was not accepted: ${JSON.stringify(result)}`);
  }
  return result.draft.comments.at(-1)!.id;
}

async function lastReplyAuthor(host: string, browserToken: string, commentId: string): Promise<string | undefined> {
  const response = await fetch(`http://${host}/api/draft`, { headers: authHeaders(host, browserToken) });
  const body = (await response.json()) as {
    draft: { comments: ReadonlyArray<{ id: string; replies?: ReadonlyArray<{ author: string }> }> };
  };
  const thread = body.draft.comments.find((comment) => comment.id === commentId);
  return thread?.replies?.at(-1)?.author;
}

async function callFinish(host: string, browserToken: string): Promise<void> {
  const expectedRevision = await currentDraftRevision(host, browserToken);
  const response = await fetch(`http://${host}/api/review-completion/finish`, {
    method: 'POST',
    headers: authHeaders(host, browserToken, true),
    body: JSON.stringify({ expectedRevision }),
  });
  if (response.status !== 201) {
    throw new Error(`[behavioral] Finish did not complete: ${response.status} ${JSON.stringify(await response.json())}`);
  }
}

async function livenessInFlight(host: string, browserToken: string): Promise<number> {
  const response = await fetch(`http://${host}/api/conversation/liveness`, { headers: authHeaders(host, browserToken) });
  const body = (await response.json()) as { inFlight: number };
  return body.inFlight;
}

test('wait delivers a comment, reply answers it, Finish ends the in-flight wait, and the attached process writes exactly one export (D-11, PROTO-06)', async () => {
  const repository = await createGitFixture();
  const sessionsDirectory = sessionsDirectoryFor(repository.root);
  const session = startAttachedSession(repository);
  try {
    const url = await waitForSessionLoopbackUrl(session);
    const descriptorPath = await waitForSessionDescriptor(sessionsDirectory);
    const descriptor = await readSessionDescriptor(descriptorPath);
    if (descriptor === undefined) throw new Error('[behavioral] expected a readable session descriptor');

    const stderr = readFileSync(session.stderrPath, 'utf8');
    expect(stderr).toContain(`${RENAME_MAP.binCommand} wait --session ${descriptor.sessionId}`);

    const host = new URL(url).host;
    const browserToken = new URL(url).hash.slice('#token='.length);

    // Stdout is provably empty before Finish (D-11) — checked via a direct file read, never a
    // child pipe listener.
    expect(readFileSync(session.stdoutPath, 'utf8')).toBe('');

    // Start the first wait before any comment exists, so delivery is proven rather than the
    // fast path. Confirm it is actually held open server-side (via the liveness route Phase 28
    // plan 01 ships) before posting anything.
    const firstWait = spawnAgentChild(['wait', '--timeout', '20'], repository.nestedCwd);
    await pollUntil(
      async () => (await livenessInFlight(host, browserToken)) >= 1,
      'the first wait to register as held open',
    );

    const fileId = await firstChangedFileId(host, browserToken);
    const commentId = await postDeveloperComment(host, browserToken, fileId);

    const firstWaitResult = await finishChild(firstWait);
    expect(firstWaitResult.code).toBe(0);
    const firstWaitLines = firstWaitResult.stdout.trim().split('\n');
    expect(firstWaitLines).toHaveLength(1);
    const firstWaitBody = JSON.parse(firstWaitLines[0]!) as AgentWaitResponse;
    expect(firstWaitBody.status).toBe('events');
    if (firstWaitBody.status === 'events') {
      expect(firstWaitBody.events.map((event) => event.threadId)).toContain(commentId);
    }

    // A separate `reply` process answers that thread from standard input.
    const replyChild = spawnAgentChild(['reply', commentId], repository.nestedCwd, 'An agent answer.');
    const replyResult = await finishChild(replyChild);
    expect(replyResult.code, `[behavioral] reply stderr: ${replyResult.stderr}`).toBe(0);
    const replyLines = replyResult.stdout.trim().split('\n');
    expect(replyLines).toHaveLength(1);
    const replyBody = JSON.parse(replyLines[0]!) as AgentReplyResult;
    expect(replyBody.status).toBe('accepted');
    expect(await lastReplyAuthor(host, browserToken, commentId)).toBe('agent');

    // A throwaway immediate wait captures the cursor after the reply: the agent's own reply
    // advances the coordinator's revision without logging an event for it (D-10, D-16), so a
    // `--after` cursor taken before the reply no longer holds open. This call passes no
    // `--after`, so it starts from cursor 0 and comes back at once on the fast path with the
    // developer comment re-delivered (at-least-once, D-03) — only its post-reply `cursor` is
    // used below, never its events.
    const postReplyPeek = spawnAgentChild(['wait', '--timeout', '1'], repository.nestedCwd);
    const postReplyPeekResult = await finishChild(postReplyPeek);
    expect(postReplyPeekResult.code).toBe(0);
    const postReplyCursor = (JSON.parse(postReplyPeekResult.stdout.trim()) as AgentWaitResponse).cursor;

    // A second wait, held open across Finish, proves the drain rather than a terminal-gate
    // fast path — confirmed holding (its own capture file still empty) before Finish is called.
    const secondWait = spawnAgentChild(
      ['wait', '--after', String(postReplyCursor), '--timeout', '20'],
      repository.nestedCwd,
    );
    await pollUntil(
      async () => (await livenessInFlight(host, browserToken)) >= 1,
      'the second wait to register as held open',
    );
    expect(readFileSync(secondWait.stdoutPath, 'utf8')).toBe('');
    expect(readFileSync(session.stdoutPath, 'utf8')).toBe('');

    await callFinish(host, browserToken);

    const secondWaitResult = await finishChild(secondWait);
    expect(secondWaitResult.code).toBe(3);
    const secondWaitLines = secondWaitResult.stdout.trim().split('\n');
    expect(secondWaitLines).toHaveLength(1);
    expect(JSON.parse(secondWaitLines[0]!)).toMatchObject({ status: 'ended' });

    // The attached process itself exits only after Finish, writing exactly one export.
    const attachedExit = await waitForExit(session.child);
    expect(attachedExit.code).toBe(0);
    closeSync(session.stdoutDescriptor);
    closeSync(session.stderrDescriptor);
    const exportedStdout = readFileSync(session.stdoutPath, 'utf8').trim();
    const exportedLines = exportedStdout.split('\n');
    expect(exportedLines).toHaveLength(1);
    expect(() => JSON.parse(exportedLines[0]!)).not.toThrow();

    // A wait started after the session is gone (descriptor removed on shutdown, D-08) exits 2
    // with empty stdout.
    const lateWait = spawnAgentChild(['wait', '--timeout', '20'], repository.nestedCwd);
    const lateWaitResult = await finishChild(lateWait);
    expect(lateWaitResult.code).toBe(2);
    expect(lateWaitResult.stdout).toBe('');
  } finally {
    if (session.child.exitCode === null && session.child.signalCode === null) {
      session.child.kill('SIGKILL');
      await waitForExit(session.child);
    }
    try { closeSync(session.stdoutDescriptor); } catch { /* already closed on the success path */ }
    try { closeSync(session.stderrDescriptor); } catch { /* already closed on the success path */ }
    await repository.cleanup();
  }
});
