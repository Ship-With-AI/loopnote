// Harness trimmed from tests/integration/conversation-threads.spec.ts (plan 29-01's
// stub server) down to a single no-reply comment — this spec's only job is D-11: prove,
// in one place, that a session without the conversation capability renders exactly what
// a 2.2-era session rendered. Positive-case coverage (replies, liveness, the waiting
// filter) belongs to the sibling specs that already exercise it; this file only ever
// sets `conversationCapable = false`.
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

const path = (display: string) => ({
  bytesBase64url: Buffer.from(display).toString('base64url'),
  display,
  utf8: display,
});

const fileLines = Array.from({ length: 6 }, (_, index) => `const line${index + 1} = ${index + 1};`);
const fileText = fileLines.join('\n');
const changedFileLines = [...fileLines];
changedFileLines[2] = 'export const line3 = 3;';
const changedFileText = changedFileLines.join('\n');

const THREAD_ID = 'comment_00000000-e89b-12d3-a456-426614179001';
const commentCreatedAt = '2026-07-21T00:00:00.000Z';

function content() {
  return {
    fileId,
    base: { exists: true, path: path('src/invariance.ts'), language: 'typescript', blobOid: 'd'.repeat(40), text: fileText },
    head: { exists: true, path: path('src/invariance.ts'), language: 'typescript', blobOid: 'e'.repeat(40), text: changedFileText },
  };
}

function metadata() {
  return {
    fileId,
    status: { kind: 'modified' as const },
    oldMode: '100644',
    newMode: '100644',
    oldPath: path('src/invariance.ts'),
    newPath: path('src/invariance.ts'),
    additions: 1,
    deletions: 0,
    availability: { kind: 'text' as const },
  };
}

// No `conversation` key at all — D-11/Gap 1: the key is omitted, never `false`, so a
// non-conversation `/api/session` payload stays byte-identical to a pre-Phase-29 one.
function session(): SessionResponse {
  return {
    base: { label: 'base', oid: 'a'.repeat(40) },
    head: { label: 'head', oid: 'b'.repeat(40) },
    mergeBaseOid: 'c'.repeat(40),
    files: [
      {
        fileId,
        status: { kind: 'modified' as const },
        oldMode: '100644',
        oldPath: path('src/invariance.ts'),
        newPath: path('src/invariance.ts'),
        additions: 1,
        deletions: 0,
        availability: { kind: 'text' as const },
      },
    ],
  };
}

function anchorFor() {
  return {
    version: 'durable-anchor-v1' as const,
    path: path('src/invariance.ts'),
    safeDisplayPath: 'src/invariance.ts',
    side: 'head' as const,
    line: 3,
    blobOid: 'e'.repeat(40),
    selectedText: changedFileLines[2],
    context: {
      before: [{ line: 2, text: changedFileLines[1] ?? '' }],
      target: { line: 3, text: changedFileLines[2] ?? '' },
      after: [{ line: 4, text: changedFileLines[3] ?? '' }],
    },
    contextHash: { algorithm: 'sha256-v1' as const, value: 'f'.repeat(64) },
    uniqueKey: `${'e'.repeat(62)}03`,
  };
}

function draftLoad() {
  return DraftLoadResponseSchema.parse({
    kind: 'current',
    path: `${RENAME_MAP.repoStateDir}drafts/non-conversation-invariance.json`,
    draft: {
      schemaVersion: 1,
      comparison: { baseCommitOid: 'a'.repeat(40), headCommitOid: 'b'.repeat(40), mergeBaseOid: 'c'.repeat(40) },
      revision: 1,
      summary: '',
      comments: [
        {
          id: THREAD_ID,
          state: 'open' as const,
          body: 'Plain single-line comment, no replies.',
          anchor: anchorFor(),
          createdAt: commentCreatedAt,
          updatedAt: commentCreatedAt,
          verification: { state: 'verified' as const, reason: 'exact-match' as const },
        },
      ],
    },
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
      name: 'non-conversation-invariance-api',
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

function cardFor(page: Page) {
  return page.locator(`.comment-thread[data-comment-id="${THREAD_ID}"]`);
}

function fileRowBadge(page: Page) {
  return page.locator('#changed-files .cbadge');
}

async function openCommentsTab(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Toggle panel (⌘J)', exact: true }).click();
  const region = page.getByRole('region', { name: 'Review', exact: true });
  await expect(region).toBeVisible();
  await region.getByRole('tab', { name: 'Comments', exact: true }).click();
}

test.beforeAll(async () => {
  origin = await startAppServer();
});

test.afterAll(async () => {
  await server?.close();
});

test('a non-conversation session adds no element, class or attribute to the status bar', async ({ page }) => {
  const entries = await openReview(page);

  await expect(page.locator('.statusbar__agent')).toHaveCount(0);
  await expect(page.locator('.statusbar__left > *')).toHaveCount(2); // the lock icon + the identifier span, unchanged

  expect(entries).toEqual([]);
});

test('a non-conversation thread card renders exactly the shipped single-body markup, geometry included', async ({ page }) => {
  const entries = await openReview(page);

  const card = cardFor(page);
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Plain single-line comment, no replies.');

  // No phase-29 element exists anywhere in the card — message list, individual
  // message rows, the waiting label, or the reply composer (identified by its
  // accessible name/text rather than its shared `.conversation-card__body`
  // class, which the pre-existing single-body wrapper also carries).
  await expect(card.locator('.thread-messages')).toHaveCount(0);
  await expect(card.locator('.thread-message')).toHaveCount(0);
  await expect(card.locator('.thread-message__waiting')).toHaveCount(0);
  await expect(card.locator('.thread-reply-cap')).toHaveCount(0);
  await expect(card.getByRole('textbox', { name: 'Reply to thread' })).toHaveCount(0);
  await expect(card.getByText('Send reply')).toHaveCount(0);

  // The body wrapper's only child is the shipped single `<p>` — no empty
  // message-list wrapper was introduced for the zero-reply case (Pitfall 11).
  await expect(card.locator('.conversation-card__body > *')).toHaveCount(1);
  await expect(card).not.toHaveAttribute('data-conversation');

  // Geometry, not just visibility (Pitfall 11): a card carrying the reply
  // composer's 76px-minimum textarea plus its support/button rows would be
  // well over 220px tall; the shipped single-body card is far short of that.
  const box = await card.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThan(40);
  expect(box!.height).toBeLessThan(220);

  expect(entries).toEqual([]);
});

test('a non-conversation session adds no filter row, reply rows or unread glyph to the Comments tab', async ({ page }) => {
  const entries = await openReview(page);
  await openCommentsTab(page);

  const row = page.locator('.comments-tab__row').filter({ hasText: 'Plain single-line comment, no replies.' });
  await expect(row).toHaveCount(1);
  await expect(page.locator('.comments-tab__filter')).toHaveCount(0);
  await expect(page.locator('.comments-tab__replies')).toHaveCount(0);
  await expect(page.locator('.comments-tab__reply')).toHaveCount(0);
  await expect(page.locator('.comments-tab__unread-glyph')).toHaveCount(0);
  await expect(page.locator('.comments-tab__row-waiting')).toHaveCount(0);
  await expect(row).not.toContainText('New reply');
  expect(await row.getAttribute('aria-label')).toBeNull();

  expect(entries).toEqual([]);
});

test('a non-conversation session adds no unread class or glyph to the file-tree badge', async ({ page }) => {
  const entries = await openReview(page);

  await expect(fileRowBadge(page)).toHaveAttribute('aria-label', '1 open comment');
  await expect(fileRowBadge(page)).not.toHaveClass(/cbadge--unread/);
  await expect(fileRowBadge(page).locator('span[aria-hidden="true"]')).toHaveCount(1); // only the existing icon, no leading bullet

  expect(entries).toEqual([]);
});

// D-11/WR-01: the shared relative-time ticker is a module-scoped
// `setInterval(…, 5000)` that only stops once every consumer releases it, so a
// root-level acquisition would run it for the whole lifetime of a plain review
// — a new interval where 2.2 had none. Markup assertions cannot see that, so
// the registration itself is counted.
type IntervalCountingWindow = Window & { __fiveSecondIntervals?: number };

test('a non-conversation session registers no five-second relative-time interval', async ({ page }) => {
  await page.addInitScript(() => {
    const counted: IntervalCountingWindow = window;
    counted.__fiveSecondIntervals = 0;
    // This spec typechecks against the Node lib, which models `setInterval` with
    // Node's own signature and handle type; the wrapper only forwards, so it is
    // installed through an argument-agnostic view of the real browser function.
    const nativeSetInterval = window.setInterval.bind(window) as (...args: unknown[]) => unknown;
    const countedSetInterval = (...args: unknown[]): unknown => {
      if (args[1] === 5000) counted.__fiveSecondIntervals = (counted.__fiveSecondIntervals ?? 0) + 1;
      return nativeSetInterval(...args);
    };
    window.setInterval = countedSetInterval as typeof window.setInterval;
  });

  const entries = await openReview(page);
  await expect(cardFor(page)).toHaveCount(1);

  const registered = await page.evaluate(() => {
    const counted: IntervalCountingWindow = window;
    return counted.__fiveSecondIntervals;
  });
  expect(registered).toBe(0);

  expect(entries).toEqual([]);
});
