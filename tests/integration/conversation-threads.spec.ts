import { resolve } from 'node:path';
import type { ServerResponse } from 'node:http';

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

const fileText = Array.from({ length: 12 }, (_, index) => `const line${index + 1} = ${index + 1};`).join('\n');
const changedFileText = fileText.replace('const line5 = 5;', 'export const line5 = 5;');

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
        oldPath: path('src/thread.ts'),
        newPath: path('src/thread.ts'),
        additions: 1,
        deletions: 0,
        availability: { kind: 'text' as const },
      },
    ],
  };
}

function content() {
  return {
    fileId,
    base: { exists: true, path: path('src/thread.ts'), language: 'typescript', blobOid: 'd'.repeat(40), text: fileText },
    head: { exists: true, path: path('src/thread.ts'), language: 'typescript', blobOid: 'e'.repeat(40), text: changedFileText },
  };
}

function metadata() {
  return {
    fileId,
    status: { kind: 'modified' as const },
    oldMode: '100644',
    newMode: '100644',
    oldPath: path('src/thread.ts'),
    newPath: path('src/thread.ts'),
    additions: 1,
    deletions: 0,
    availability: { kind: 'text' as const },
  };
}

const commentCreatedAt = '2026-07-21T00:00:00.000Z';
const replyCreatedAt = '2026-07-21T00:02:00.000Z';

function draftView() {
  return {
    schemaVersion: 1,
    comparison: { baseCommitOid: 'a'.repeat(40), headCommitOid: 'b'.repeat(40), mergeBaseOid: 'c'.repeat(40) },
    revision: 1,
    summary: '',
    comments: [
      {
        id: 'comment_123e4567-e89b-12d3-a456-426614174000',
        state: 'open' as const,
        body: 'What does this change do?',
        anchor: {
          version: 'durable-anchor-v1' as const,
          path: path('src/thread.ts'),
          safeDisplayPath: 'src/thread.ts',
          side: 'head' as const,
          line: 5,
          blobOid: 'e'.repeat(40),
          selectedText: 'export const line5 = 5;',
          context: {
            before: [{ line: 4, text: 'const line4 = 4;' }],
            target: { line: 5, text: 'export const line5 = 5;' },
            after: [{ line: 6, text: 'const line6 = 6;' }],
          },
          contextHash: { algorithm: 'sha256-v1' as const, value: 'f'.repeat(64) },
          uniqueKey: 'e'.repeat(64),
        },
        createdAt: commentCreatedAt,
        updatedAt: replyCreatedAt,
        replies: [
          {
            id: 'reply_11111111-1111-4111-8111-111111111111',
            author: 'agent' as const,
            body: 'It renames the exported constant.',
            createdAt: replyCreatedAt,
          },
        ],
        verification: { state: 'verified' as const, reason: 'exact-match' as const },
      },
    ],
  };
}

function draftLoad() {
  return DraftLoadResponseSchema.parse({
    kind: 'current',
    path: `${RENAME_MAP.repoStateDir}drafts/conversation-threads.json`,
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
      name: 'conversation-threads-api',
      configureServer(viteServer) {
        viteServer.middlewares.use('/api/session', (_request, response) => json(response, session()));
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

test.beforeAll(async () => {
  origin = await startAppServer();
});

test.afterAll(async () => {
  await server?.close();
});

test.afterEach(() => {
  conversationCapable = true;
});

test('a conversation session renders the original comment and its reply as ordered message rows', async ({ page }) => {
  const entries = await openReview(page);

  const card = page.locator('.comment-thread[data-comment-id]');
  await expect(card).toHaveCount(1);
  const messages = card.locator('.thread-message');
  await expect(messages).toHaveCount(2);

  await expect(messages.nth(0).locator('.thread-message__author')).toHaveText('You');
  await expect(messages.nth(0).locator('.thread-message__body')).toContainText('What does this change do?');
  await expect(messages.nth(0).locator('time')).toHaveAttribute('datetime', commentCreatedAt);

  await expect(messages.nth(1).locator('.thread-message__author')).toHaveText('Agent');
  await expect(messages.nth(1).locator('.thread-message__body')).toContainText('It renames the exported constant.');
  await expect(messages.nth(1).locator('time')).toHaveAttribute('datetime', replyCreatedAt);

  expect(entries).toEqual([]);
});

test('a non-conversation session renders the shipped single-body card, unchanged', async ({ page }) => {
  conversationCapable = false;
  const entries = await openReview(page);

  const card = page.locator('.comment-thread[data-comment-id]');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.thread-message')).toHaveCount(0);
  await expect(card.locator('.thread-messages')).toHaveCount(0);
  await expect(card).toContainText('What does this change do?');

  expect(entries).toEqual([]);
});
