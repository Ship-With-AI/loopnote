// Harness lineage: the conversation-session launch plumbing (conversationRangeRequest,
// startSessionCli/stopSessionCli, waitForSessionDescriptor, waitForSessionLoopbackUrl, the
// browser-token-from-fragment extraction) is copied from tests/e2e/pinned-session.spec.ts's
// conversation test; the cross-process output discipline (await the child's exit event
// before ever reading its captured stdout/stderr — never a `'data'` listener) is copied from
// tests/e2e/agent-wait-reply.spec.ts (28-04-SUMMARY.md's harness shape). hoverMonacoLine and
// the add-comment UI sequence are copied from tests/integration/anchored-workspace.spec.ts.
// No test-only injection route is added (29-RESEARCH.md § Driving agent replies in tests):
// the agent's answer goes through the real `POST /api/agent/reply` with the descriptor's own
// agent token, exactly as a real agent process would send it.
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

import { expect, test, type Page } from '@playwright/test';

import { RENAME_MAP } from '../../src/domain/product-identity.js';
import { readSessionDescriptor } from '../../src/server/session-descriptor.js';
import { createGitFixture, type GitFixture } from '../helpers/git-fixture.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const executablePath = join(repositoryRoot, 'dist', 'bin', `${RENAME_MAP.binCommand}.mjs`);
const reviewRequestKind = `${RENAME_MAP.kindPrefix}.review-request` as const;

// Same device pinned-session.spec.ts/agent-wait-reply.spec.ts use: a fake `open` ahead of
// PATH so the session's real browser-opener call never tries to launch a GUI browser in CI.
const fakeBinRoot = mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-conversation-reply-fakebin-`));
const scratchRoot = mkdtempSync(join(tmpdir(), `${RENAME_MAP.slug}-conversation-reply-scratch-`));

test.beforeAll(() => {
  writeFileSync(join(fakeBinRoot, 'open'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
});

test.afterAll(() => {
  rmSync(fakeBinRoot, { recursive: true, force: true });
  rmSync(scratchRoot, { recursive: true, force: true });
});

interface GeneratedRangeRequest {
  readonly kind: typeof reviewRequestKind;
  readonly schemaVersion: 1;
  readonly mode: 'revisions';
  readonly conversation: true;
  readonly revisions: Readonly<{ readonly base: string; readonly head: string }>;
}

function conversationRangeRequest(repository: GitFixture): GeneratedRangeRequest {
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

// Awaited separately from, and strictly before, any read of the child's capture files —
// the output-versus-exit race 28-04-SUMMARY.md and 29-RESEARCH.md's Known Flake Patterns
// both name. Never a `'data'` listener on a child pipe.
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

function startSessionCli(repository: GitFixture): SpawnedChild {
  const stdoutPath = join(scratchRoot, `session-stdout-${randomUUID()}.log`);
  const stderrPath = join(scratchRoot, `session-stderr-${randomUUID()}.log`);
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
  child.stdin!.end(JSON.stringify(conversationRangeRequest(repository)));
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
  expect(match?.[0], `[behavioral] session exited before publishing a loopback URL. stderr:\n${output}`).toBeDefined();
  return match![0];
}

async function stopSessionCli(session: SpawnedChild): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (session.child.exitCode === null && session.child.signalCode === null) {
    session.child.kill('SIGINT');
  }
  const result = await waitForExit(session.child);
  closeSync(session.stdoutDescriptor);
  closeSync(session.stderrDescriptor);
  return result;
}

// Copied from tests/integration/anchored-workspace.spec.ts: re-issues the hover rather than a
// single move, guarding against hovering while in-flight zone-layout work is still settling.
async function hoverMonacoLine(page: Page, side: 'base' | 'head', text: string): Promise<void> {
  const editor = side === 'base' ? 'original' : 'modified';
  const line = page.locator(`.monaco-diff-editor .${editor} .view-line`).filter({ hasText: text });
  let bounds: { height: number; width: number; x: number; y: number } | undefined;
  await expect.poll(async () => {
    bounds = await line.evaluateAll((elements) => elements
      .map((element) => {
        const { height, width, x, y } = element.getBoundingClientRect();
        return { height, width, x, y };
      })
      .find(({ height, width }) => height > 0 && width > 0));
    return bounds !== undefined;
  }).toBe(true);
  await expect.poll(async () => {
    await page.mouse.move(bounds!.x + 20, bounds!.y + 9);
    return await page.locator('.diff-workspace__gutter-action').count();
  }).toBeGreaterThan(0);
}

async function postAgentReply(
  authority: string,
  agentToken: string,
  commentId: string,
  replyId: string,
  body: string,
): Promise<Readonly<{ status: number; json: unknown }>> {
  const response = await fetch(`http://${authority}/api/agent/reply`, {
    method: 'POST',
    headers: {
      host: authority,
      origin: `http://${authority}`,
      authorization: `Bearer ${agentToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ commentId, replyId, body }),
  });
  return { status: response.status, json: await response.json() };
}

test('a real agent process answers a browser-created comment through the real reply route: liveness visible, arrival within 5s, composer intact, XSS payload inert under the production CSP (THREAD-12, THREAD-13, AGENT-10)', async ({ page }) => {
  // `anchoredReview: true` for a real two-pane modified file (`src/changed.ts`) — the
  // default fixture's lone file is newly added and renders a single-pane editor, which
  // has no `.monaco-diff-editor` / `.modified` side to hover a comment affordance onto.
  const repository = await createGitFixture({ anchoredReview: true });
  const sessionsDirectory = sessionsDirectoryFor(repository.root);
  const session = startSessionCli(repository);
  let agentToken = '';
  try {
    const descriptorPath = await waitForSessionDescriptor(sessionsDirectory);
    const descriptor = await readSessionDescriptor(descriptorPath);
    expect(descriptor, `[behavioral] descriptor at ${descriptorPath} failed to parse`).toBeDefined();
    if (descriptor === undefined) throw new Error('Expected a readable session descriptor');
    agentToken = descriptor.agentToken;
    const authority = `127.0.0.1:${descriptor.port}`;

    const urlLine = await waitForSessionLoopbackUrl(session);

    const entries: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'warning' || message.type() === 'error') entries.push(message.text());
    });
    page.on('pageerror', (error) => entries.push(error.message));

    await page.goto(urlLine);
    await page.locator('.file-row').filter({ hasText: 'changed.ts' }).click();
    await expect(page.locator('.monaco-diff-editor')).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => {
      // test-only marker, not part of the app's real window shape
      const testWindow = window as unknown as { __reloaded?: boolean };
      testWindow.__reloaded = false;
    });

    // AGENT-10: the status-bar liveness item renders once the real, browser-token-gated
    // liveness route (Phase 28) has answered at least once — well inside the first poll tick.
    await expect(page.locator('.statusbar__agent')).toBeVisible({ timeout: 5_000 });

    // A comment created by driving the UI, exactly as a developer would — never a raw
    // mutation POST standing in for the browser.
    await hoverMonacoLine(page, 'head', 'export const changed = "head value";');
    await page.getByRole('button', { name: 'Add comment to head line 9' }).click();
    const newCommentTextarea = page.locator('.monaco-anchor-zone--composer textarea');
    await newCommentTextarea.fill('Can you take a look at this?');
    const accepted = page.waitForResponse((candidate) => candidate.url().includes('/api/draft/mutations'));
    await page.locator('.monaco-anchor-zone--composer button').filter({ hasText: 'Add comment' }).click();
    expect((await accepted).status()).toBe(201);

    const card = page.locator('.comment-thread[data-comment-id]');
    await expect(card).toHaveCount(1);
    const commentId = await card.getAttribute('data-comment-id');
    expect(commentId).not.toBeNull();

    // An in-progress reply composer must survive the merge the agent's answer triggers
    // (THREAD-12, locked): capture its text/focus/selection before the reply lands.
    const replyTextarea = card.locator('textarea[aria-label="Reply to thread"]');
    await replyTextarea.click();
    await replyTextarea.fill('Still drafting my own follow-up…');
    await replyTextarea.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(3, 8));
    const composerBefore = await replyTextarea.evaluate((element: HTMLTextAreaElement) => ({
      value: element.value,
      focused: document.activeElement === element,
      selectionStart: element.selectionStart,
      selectionEnd: element.selectionEnd,
    }));

    const normalReplyId = `reply_${randomUUID()}`;
    const normalReply = await postAgentReply(authority, agentToken, commentId!, normalReplyId, 'Looks fine to me.');
    expect(normalReply.status).toBe(200);

    // Bounded, polling expectation — never a fixed sleep — proving the 5s arrival budget.
    await expect(card.locator('.thread-message', { hasText: 'Looks fine to me.' })).toBeVisible({ timeout: 5_000 });

    const composerAfter = await replyTextarea.evaluate((element: HTMLTextAreaElement) => ({
      value: element.value,
      focused: document.activeElement === element,
      selectionStart: element.selectionStart,
      selectionEnd: element.selectionEnd,
    }));
    expect(composerAfter).toEqual(composerBefore);
    const reloadedAfterMerge = await page.evaluate(() => {
      const testWindow = window as unknown as { __reloaded?: boolean };
      return testWindow.__reloaded;
    });
    expect(reloadedAfterMerge).toBe(false);

    // THREAD-13: a script payload inside an agent-authored reply renders inert in the
    // packed, production-CSP build, and a link in the body keeps the hardening attributes.
    const maliciousReplyId = `reply_${randomUUID()}`;
    const maliciousBody = [
      '<script>window.__xssFired = true;</script>',
      '<img src="x" onerror="window.__xssFired = true;">',
      '',
      '[bad link](javascript:window.__xssFired = true)',
      '[good link](https://example.com/safe)',
    ].join('\n');
    const maliciousReply = await postAgentReply(authority, agentToken, commentId!, maliciousReplyId, maliciousBody);
    expect(maliciousReply.status).toBe(200);

    const maliciousMessage = card.locator('.thread-message--agent').last();
    await expect(maliciousMessage.locator('a', { hasText: 'good link' })).toBeVisible({ timeout: 5_000 });
    await expect(maliciousMessage.locator('script')).toHaveCount(0);
    await expect(maliciousMessage.locator('img[onerror]')).toHaveCount(0);
    await expect(maliciousMessage.locator('a', { hasText: 'bad link' })).toHaveCount(0);
    const goodLink = maliciousMessage.locator('a', { hasText: 'good link' });
    await expect(goodLink).toHaveAttribute('target', '_blank');
    await expect(goodLink).toHaveAttribute('rel', /noopener/);
    await expect(goodLink).toHaveAttribute('rel', /noreferrer/);

    expect(await page.evaluate(() => '__xssFired' in window)).toBe(false);
    expect(entries).toEqual([]);

    // T-29-14: the browser is never handed the agent token, so it can never leak into a
    // console message or a thrown error the way it could if the browser ever called an
    // agent route with it.
    expect(entries.join('\n')).not.toContain(agentToken);
  } finally {
    const { code, signal } = await stopSessionCli(session);
    void code;
    void signal;
    const stdout = readFileSync(session.stdoutPath, 'utf8');
    const stderr = readFileSync(session.stderrPath, 'utf8');
    if (agentToken !== '') {
      expect(stdout).not.toContain(agentToken);
      expect(stderr).not.toContain(agentToken);
    }
    await repository.cleanup();
  }
});

test('rendered Markdown keeps one live conversation per paragraph and table row across view switches', async ({ page }) => {
  const repository = await createGitFixture({ markdownPreview: true });
  const session = startSessionCli(repository);
  try {
    const descriptor = await readSessionDescriptor(await waitForSessionDescriptor(sessionsDirectoryFor(repository.root)));
    if (descriptor === undefined) throw new Error('Expected a readable session descriptor');
    await page.goto(await waitForSessionLoopbackUrl(session));
    await page.getByRole('treeitem', { name: /preview\.md/ }).click();
    await expect(page.locator('.monaco-diff-editor')).toBeVisible();
    const rendered = page.getByRole('button', { name: 'Markdown rendered preview' });
    await rendered.click();

    for (const [kind, line] of [['paragraph', 7], ['table row', 16]] as const) {
      const block = page.locator(`.rendered-markdown .rendered-block[data-start="${line - 1}"]`).last();
      await block.hover();
      await block.getByRole('button', { name: `Add comment · Head · ${kind}` }).click();
      const composer = page.locator('.rendered-markdown .inline-comment-composer').filter({
        has: page.getByRole('textbox', { name: 'Comment', exact: true }),
      });
      await composer.getByRole('textbox').fill(`Question on ${kind}`);
      await composer.getByRole('button', { name: 'Add comment', exact: true }).click();
      const thread = page.locator('.comment-thread').filter({ hasText: `Question on ${kind}` });
      await expect(thread).toHaveCount(1);
      await expect(page.locator(`.rendered-block[data-start="${line - 1}"] + .rendered-markdown__annotation .comment-thread`)).toContainText(`Question on ${kind}`);
      const reply = thread.getByRole('textbox', { name: 'Reply to thread' });
      const draft = `Follow-up on ${kind}`;
      await reply.fill(draft);
      await reply.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 6));
      const result = await postAgentReply(
        `127.0.0.1:${descriptor.port}`, descriptor.agentToken, (await thread.getAttribute('data-comment-id'))!,
        `reply_${randomUUID()}`, `Answer on ${kind}`,
      );
      expect(result.status).toBe(200);
      await expect(thread.locator('.thread-message--agent')).toContainText(`Answer on ${kind}`);
      await expect(reply).toBeFocused();
      await expect(reply).toHaveValue(draft);
      expect(await reply.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([2, 6]);

      await page.getByRole('button', { name: 'Markdown source' }).click();
      await expect(thread).toHaveCount(1);
      await expect(reply).toHaveValue(draft);
      await rendered.click();
      await expect(thread).toHaveCount(1);
      await expect(reply).toHaveValue(draft);
      await thread.getByRole('button', { name: 'Send reply' }).click();
      await expect(thread.locator('.thread-message').filter({ hasText: draft })).toBeVisible();
      await expect(reply).toHaveValue('');
    }
  } finally {
    await stopSessionCli(session);
    await repository.cleanup();
  }
});
