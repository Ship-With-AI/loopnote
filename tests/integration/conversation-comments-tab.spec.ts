// Harness adapted from tests/integration/conversation-threads.spec.ts (plan 29-01's
// stub server) and tests/integration/conversation-polling.spec.ts (the
// /api/conversation/revision probe route and addAgentReply helper, needed here only
// for the unread-arrival case) — per 29-01-SUMMARY.md's "extend this file's harness
// rather than re-deriving it" guidance, applied to a sibling spec file rather than
// growing an already-large one.
import { resolve } from 'node:path';
import type { ServerResponse, IncomingMessage } from 'node:http';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

import { DraftLoadResponseSchema, type SessionResponse } from '../../src/contracts/api.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';

const repositoryRoot = resolve(import.meta.dirname, '../..');
const fileId = `file_${'a'.repeat(43)}`;
const token = 'c'.repeat(43);
let server: ViteDevServer | undefined;
let origin = '';
let conversationCapable = true;

const path = (display: string) => ({
  bytesBase64url: Buffer.from(display).toString('base64url'),
  display,
  utf8: display,
});

const fileLines = Array.from({ length: 12 }, (_, index) => `const line${index + 1} = ${index + 1};`);
const fileText = fileLines.join('\n');
const changedFileLines = [...fileLines];
changedFileLines[4] = 'export const line5 = 5;';
const changedFileText = changedFileLines.join('\n');

function content() {
  return {
    fileId,
    base: { exists: true, path: path('src/tab.ts'), language: 'typescript', blobOid: 'd'.repeat(40), text: fileText },
    head: { exists: true, path: path('src/tab.ts'), language: 'typescript', blobOid: 'd'.repeat(40), text: changedFileText },
  };
}

function metadata() {
  return {
    fileId,
    status: { kind: 'modified' as const },
    oldMode: '100644',
    newMode: '100644',
    oldPath: path('src/tab.ts'),
    newPath: path('src/tab.ts'),
    additions: 1,
    deletions: 0,
    availability: { kind: 'text' as const },
  };
}

function session(): SessionResponse {
  return {
    base: { label: 'base', oid: 'a'.repeat(40) },
    head: { label: 'head', oid: 'b'.repeat(40) },
    mergeBaseOid: 'c'.repeat(40),
    ...(conversationCapable ? { conversation: { enabled: true as const } } : {}),
    files: [
      {
        fileId,
        status: { kind: 'modified' as const },
        oldMode: '100644',
        oldPath: path('src/tab.ts'),
        newPath: path('src/tab.ts'),
        additions: 1,
        deletions: 0,
        availability: { kind: 'text' as const },
      },
    ],
  };
}

type FixtureReply = Readonly<{ id: string; author: 'developer' | 'agent'; body: string; createdAt: string }>;
type FixtureComment = {
  id: string;
  state: 'open' | 'resolved';
  body: string;
  line: number;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string;
  replies?: FixtureReply[];
};

const commentCreatedAt = '2026-07-21T00:00:00.000Z';
const replyCreatedAt = '2026-07-21T00:02:00.000Z';

const REPLIES_ID = 'comment_00000000-e89b-12d3-a456-426614176001';
const WAITING_ID = 'comment_00000000-e89b-12d3-a456-426614176002';
const NEW_REPLY_ID = 'comment_00000000-e89b-12d3-a456-426614176003';
const UNREAD_ID = 'comment_00000000-e89b-12d3-a456-426614176004';
const NONCONV_ID = 'comment_00000000-e89b-12d3-a456-426614176005';
const FILTER_WAITING_A_ID = 'comment_00000000-e89b-12d3-a456-426614176006';
const FILTER_WAITING_B_ID = 'comment_00000000-e89b-12d3-a456-426614176007';
const FILTER_NOT_WAITING_ID = 'comment_00000000-e89b-12d3-a456-426614176008';
const FILTER_EMPTY_ID = 'comment_00000000-e89b-12d3-a456-426614176009';

function replyId(n: number): string {
  return `reply_00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function freshComments(): FixtureComment[] {
  return [
    {
      id: REPLIES_ID,
      state: 'open',
      body: 'A growing conversation.',
      line: 1,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
      replies: Array.from({ length: 4 }, (_, index) => ({
        id: replyId(index + 1),
        author: (index % 2 === 0 ? 'developer' : 'agent') as 'developer' | 'agent',
        body: `Reply number ${index + 1}.`,
        createdAt: new Date(Date.parse(commentCreatedAt) + (index + 1) * 60_000).toISOString(),
      })),
    },
    {
      id: WAITING_ID,
      state: 'open',
      body: 'Any update on this?',
      line: 2,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
      replies: [{ id: replyId(101), author: 'developer', body: 'Still waiting.', createdAt: replyCreatedAt }],
    },
    {
      id: NEW_REPLY_ID,
      state: 'resolved',
      body: 'Looks resolved.',
      line: 3,
      createdAt: commentCreatedAt,
      updatedAt: replyCreatedAt,
      resolvedAt: '2026-07-21T00:01:00.000Z',
      replies: [{ id: replyId(102), author: 'agent', body: 'One more thing.', createdAt: replyCreatedAt }],
    },
    {
      id: UNREAD_ID,
      state: 'open',
      body: 'Waiting for an agent reply to arrive.',
      line: 4,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
    },
  ];
}

let comments: FixtureComment[] = freshComments();
let revision = 1;

function addAgentReply(id: string): void {
  const comment = comments.find((candidate) => candidate.id === id);
  if (comment === undefined) throw new Error(`fixture comment not found: ${id}`);
  const createdAt = new Date().toISOString();
  comment.replies = [...(comment.replies ?? []), { id: replyId(900), author: 'agent', body: 'Agent reply arrived.', createdAt }];
  comment.updatedAt = createdAt;
  revision += 1;
}

function anchorFor(comment: FixtureComment) {
  const lineHex = comment.line.toString(16).padStart(2, '0');
  const headLine = changedFileLines[comment.line - 1] ?? '';
  return {
    version: 'durable-anchor-v1' as const,
    path: path('src/tab.ts'),
    safeDisplayPath: 'src/tab.ts',
    side: 'head' as const,
    line: comment.line,
    blobOid: 'e'.repeat(40),
    selectedText: headLine,
    context: {
      before: comment.line > 1 ? [{ line: comment.line - 1, text: changedFileLines[comment.line - 2] ?? '' }] : [],
      target: { line: comment.line, text: headLine },
      after: comment.line < changedFileLines.length ? [{ line: comment.line + 1, text: changedFileLines[comment.line] ?? '' }] : [],
    },
    contextHash: { algorithm: 'sha256-v1' as const, value: 'f'.repeat(64) },
    uniqueKey: `${'e'.repeat(62)}${lineHex}`,
  };
}

function toDraftViewComment(comment: FixtureComment) {
  const shared = {
    id: comment.id,
    body: comment.body,
    anchor: anchorFor(comment),
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    ...(comment.replies === undefined ? {} : { replies: comment.replies }),
    verification: { state: 'verified' as const, reason: 'exact-match' as const },
  };
  return comment.state === 'resolved'
    ? { ...shared, state: 'resolved' as const, resolvedAt: comment.resolvedAt ?? comment.updatedAt }
    : { ...shared, state: 'open' as const };
}

function draftView() {
  return {
    schemaVersion: 1,
    comparison: { baseCommitOid: 'a'.repeat(40), headCommitOid: 'b'.repeat(40), mergeBaseOid: 'c'.repeat(40) },
    revision,
    summary: '',
    comments: comments.map(toDraftViewComment),
  };
}

function draftLoad() {
  return DraftLoadResponseSchema.parse({
    kind: 'current',
    path: `${RENAME_MAP.repoStateDir}drafts/conversation-comments-tab.json`,
    draft: draftView(),
  });
}

function json(response: ServerResponse, body: unknown, statusCode = 200): void {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(body));
}

async function startAppServer(): Promise<string> {
  server = await createServer({
    configFile: resolve(repositoryRoot, 'vite.config.ts'),
    plugins: [{
      name: 'conversation-comments-tab-api',
      configureServer(viteServer) {
        viteServer.middlewares.use('/api/session', (_request, response) => json(response, session()));
        viteServer.middlewares.use('/api/conversation/revision', (_request, response) => {
          json(response, { kind: 'current', revision });
        });
        viteServer.middlewares.use('/api/draft', (_request, response) => json(response, draftLoad()));
        viteServer.middlewares.use('/api/files', (request, response) => {
          const matchedFileId = request.url?.match(/^\/(file_[A-Za-z0-9_-]{43})(?:\/content)?$/)?.[1];
          if (matchedFileId !== fileId) {
            response.statusCode = 404;
            response.end();
            return;
          }
          if (request.url?.endsWith('/content') === true) {
            json(response, content());
            return;
          }
          json(response, metadata());
        });
      },
    }],
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  return server.resolvedUrls?.local[0] ?? '';
}

async function openReview(page: Page): Promise<string[]> {
  const entries: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') entries.push(message.text());
  });
  page.on('pageerror', (error) => entries.push(error.message));
  await page.goto(`${origin}#token=${token}`);
  await expect(page.locator('.monaco-diff-editor')).toBeVisible();
  return entries;
}

function cardFor(page: Page, commentId: string) {
  return page.locator(`.comment-thread[data-comment-id="${commentId}"]`);
}

async function openCommentsTab(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Toggle panel (⌘J)', exact: true }).click();
  const region = page.getByRole('region', { name: 'Review', exact: true });
  await expect(region).toBeVisible();
  await region.getByRole('tab', { name: 'Comments', exact: true }).click();
}

function commentsTabRow(page: Page, body: string) {
  return page.locator('.comments-tab__row').filter({ hasText: body });
}

function commentsTabReply(page: Page, body: string) {
  return page.locator('.comments-tab__reply').filter({ hasText: body });
}

function liveRegion(page: Page) {
  return page.locator('.visually-hidden[aria-live="polite"] span');
}

function waitingFilterButton(page: Page) {
  return page.locator('.comments-tab__filter button');
}

async function expectRevealed(page: Page, commentId: string): Promise<void> {
  const thread = cardFor(page, commentId);
  await expect(thread).not.toHaveClass(/comment-thread--collapsed/);
  await expect(thread).toBeInViewport();
  await expect(thread.locator('.thread-header')).toBeFocused();
}

test.beforeAll(async () => {
  origin = await startAppServer();
});

test.afterAll(async () => {
  await server?.close();
});

test.afterEach(() => {
  conversationCapable = true;
  comments = freshComments();
  revision = 1;
});

test('every reply is listed under its thread row, in creation order, with none dropped', async ({ page }) => {
  const entries = await openReview(page);
  await openCommentsTab(page);

  const row = commentsTabRow(page, 'A growing conversation.');
  const replies = row.locator('xpath=following-sibling::li[1]').locator('.comments-tab__reply');
  await expect(replies).toHaveCount(4);

  for (let index = 0; index < 4; index += 1) {
    await expect(replies.nth(index)).toContainText(`Reply number ${index + 1}.`);
    await expect(replies.nth(index).locator('.comments-tab__reply-author')).toHaveText(index % 2 === 0 ? 'You' : 'Agent');
  }
  await expect(replies.nth(1)).toHaveClass(/comments-tab__reply--agent/);

  const expectedCreatedAt = new Date(Date.parse(commentCreatedAt) + 60_000).toISOString();
  await expect(replies.nth(0).locator('time')).toHaveAttribute('datetime', expectedCreatedAt);

  expect(entries).toEqual([]);
});

test('clicking a reply row reveals the thread exactly as activating the thread row does', async ({ page }) => {
  await openReview(page);
  await cardFor(page, REPLIES_ID).locator('.thread-header').click();
  await expect(cardFor(page, REPLIES_ID).locator('.conversation-card__body')).toHaveCount(0);

  await openCommentsTab(page);
  await commentsTabReply(page, 'Reply number 2.').click();
  await expectRevealed(page, REPLIES_ID);
});

test('Enter activates a reply row and reveals its thread', async ({ page }) => {
  await openReview(page);
  await cardFor(page, REPLIES_ID).locator('.thread-header').click();

  await openCommentsTab(page);
  await commentsTabReply(page, 'Reply number 1.').focus();
  await page.keyboard.press('Enter');
  await expectRevealed(page, REPLIES_ID);
});

test('Space activates a reply row and reveals its thread', async ({ page }) => {
  await openReview(page);
  await cardFor(page, REPLIES_ID).locator('.thread-header').click();

  await openCommentsTab(page);
  await commentsTabReply(page, 'Reply number 3.').focus();
  await page.keyboard.press(' ');
  await expectRevealed(page, REPLIES_ID);
});

test('an open thread whose newest message is developer-authored shows the waiting label in the tab', async ({ page }) => {
  await openReview(page);
  await openCommentsTab(page);

  const row = commentsTabRow(page, 'Any update on this?');
  await expect(row.locator('.comments-tab__row-waiting')).toHaveText('Waiting for agent');
});

test('a resolved thread with a reply newer than its resolve time shows the New reply marker in the tab', async ({ page }) => {
  await openReview(page);
  await openCommentsTab(page);

  const row = commentsTabRow(page, 'Looks resolved.');
  await expect(row).toContainText('New reply');
});

test('an agent reply that arrives while the thread is not viewed marks the tab row unread, and revealing it from the tab clears the mark', async ({ page }) => {
  comments = [{
    id: UNREAD_ID,
    state: 'open',
    body: 'Waiting for an agent reply to arrive.',
    line: 1,
    createdAt: commentCreatedAt,
    updatedAt: commentCreatedAt,
  }];
  await openReview(page);
  await cardFor(page, UNREAD_ID).locator('.thread-header').click();

  addAgentReply(UNREAD_ID);

  await openCommentsTab(page);
  const row = commentsTabRow(page, 'Waiting for an agent reply to arrive.');
  await expect(row.locator('.comments-tab__unread-glyph')).toHaveCount(1, { timeout: 6_000 });
  await expect(row).toHaveAttribute('aria-label', /^Unread\./);

  await row.click();
  await expect(row.locator('.comments-tab__unread-glyph')).toHaveCount(0);
  expect(await row.getAttribute('aria-label')).toBeNull();
});

test('a non-conversation session renders the tab exactly as today — no replies, markers or waiting text', async ({ page }) => {
  conversationCapable = false;
  comments = [{
    id: NONCONV_ID,
    state: 'resolved',
    body: 'Already answered before load.',
    line: 1,
    createdAt: commentCreatedAt,
    updatedAt: replyCreatedAt,
    resolvedAt: '2026-07-21T00:01:00.000Z',
    replies: [{ id: replyId(1), author: 'agent', body: 'Already here.', createdAt: replyCreatedAt }],
  }];
  const entries = await openReview(page);
  await openCommentsTab(page);

  const row = commentsTabRow(page, 'Already answered before load.');
  await expect(row).toHaveCount(1);
  await expect(page.locator('.comments-tab__replies')).toHaveCount(0);
  await expect(page.locator('.comments-tab__unread-glyph')).toHaveCount(0);
  await expect(page.locator('.comments-tab__row-waiting')).toHaveCount(0);
  await expect(page.locator('.comments-tab__filter')).toHaveCount(0);
  await expect(row).not.toContainText('New reply');
  expect(await row.getAttribute('aria-label')).toBeNull();

  expect(entries).toEqual([]);
});

test('the waiting filter shows its count, filters to waiting threads, restores the full list, and announces each toggle', async ({ page }) => {
  comments = [
    { id: FILTER_WAITING_A_ID, state: 'open', body: 'Waiting A thread.', line: 1, createdAt: commentCreatedAt, updatedAt: commentCreatedAt },
    {
      id: FILTER_WAITING_B_ID,
      state: 'open',
      body: 'Waiting B thread.',
      line: 2,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
      replies: [{ id: replyId(201), author: 'developer', body: 'ping', createdAt: replyCreatedAt }],
    },
    { id: FILTER_NOT_WAITING_ID, state: 'resolved', body: 'Already resolved thread.', line: 3, createdAt: commentCreatedAt, updatedAt: replyCreatedAt, resolvedAt: commentCreatedAt },
  ];
  await openReview(page);
  await openCommentsTab(page);

  const button = waitingFilterButton(page);
  await expect(button).toHaveText('Waiting for agent (2)');
  await expect(button).toBeEnabled();

  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(button).toHaveClass(/ui-button--selected/);
  await expect(commentsTabRow(page, 'Waiting A thread.')).toHaveCount(1);
  await expect(commentsTabRow(page, 'Waiting B thread.')).toHaveCount(1);
  await expect(commentsTabRow(page, 'Already resolved thread.')).toHaveCount(0);
  await expect(liveRegion(page)).toHaveText('Showing threads waiting for an agent answer.');

  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(button).not.toHaveClass(/ui-button--selected/);
  await expect(commentsTabRow(page, 'Waiting A thread.')).toHaveCount(1);
  await expect(commentsTabRow(page, 'Waiting B thread.')).toHaveCount(1);
  await expect(commentsTabRow(page, 'Already resolved thread.')).toHaveCount(1);
  await expect(liveRegion(page)).toHaveText('Showing all comments.');
});

test('at a count of zero the waiting filter control is still rendered and disabled', async ({ page }) => {
  comments = [
    { id: FILTER_NOT_WAITING_ID, state: 'resolved', body: 'Only a resolved thread.', line: 1, createdAt: commentCreatedAt, updatedAt: replyCreatedAt, resolvedAt: commentCreatedAt },
  ];
  await openReview(page);
  await openCommentsTab(page);

  const button = waitingFilterButton(page);
  await expect(button).toHaveText('Waiting for agent (0)');
  await expect(button).toBeDisabled();
});

test('a thread that stops waiting while the filter is on shows the filtered empty-state copy', async ({ page }) => {
  comments = [{ id: FILTER_EMPTY_ID, state: 'open', body: 'Will stop waiting.', line: 1, createdAt: commentCreatedAt, updatedAt: commentCreatedAt }];
  await openReview(page);
  await openCommentsTab(page);

  const button = waitingFilterButton(page);
  await expect(button).toHaveText('Waiting for agent (1)');
  await button.click();
  await expect(commentsTabRow(page, 'Will stop waiting.')).toHaveCount(1);

  addAgentReply(FILTER_EMPTY_ID);
  await expect(page.locator('.comments-tab__empty')).toHaveText('No threads are waiting for an agent answer.', { timeout: 6_000 });
});
