// D-05: the Export tab's waiting-threads note is purely informational — it
// names how many threads the agent has not answered yet, and never gates the
// completion control. Harness trimmed from tests/integration/export-receipt-ui.spec.ts's
// Vite dev-server stub (same session/draft shape), with a conversation-capable
// session and the /api/conversation/revision + /api/conversation/liveness routes
// plan 29-05 added a client for. A single reviewable file is included (unlike
// export-receipt-ui.spec.ts's empty file list) because App.vue only creates its
// `workspace` controller — and therefore only runs the conversation poll tick
// that fetches liveness — once at least one file exists.
import { resolve } from 'node:path';
import type { ServerResponse } from 'node:http';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

const repositoryRoot = resolve(import.meta.dirname, '../..');
const token = 'w'.repeat(43);
const baseOid = 'a'.repeat(40);
const headOid = 'b'.repeat(40);
const fileId = `file_${'c'.repeat(43)}`;
const filePath = 'src/example.ts';

let server: ViteDevServer | undefined;
let origin = '';

// Toggled per test: omitted entirely for the no-capability case (D-11: the
// key is absent, never `false`), present for every conversation-capable case.
let conversationCapable = true;
// The liveness payload's `threads[].awaitingAnswer` count this spec drives
// the note from — never re-derived, just varied per test.
let awaitingAnswerCount = 0;

function path(display: string) {
  return { bytesBase64url: Buffer.from(display).toString('base64url'), display, utf8: display };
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
      name: 'export-waiting-note-api',
      configureServer(viteServer) {
        viteServer.middlewares.use('/api/session', (_request, response) => json(response, {
          base: { label: 'base', oid: baseOid },
          head: { label: 'head', oid: headOid },
          mergeBaseOid: 'c'.repeat(40),
          ...(conversationCapable ? { conversation: { enabled: true as const } } : {}),
          files: [{
            fileId,
            status: { kind: 'modified' as const },
            oldMode: '100644',
            oldPath: path(filePath),
            newPath: path(filePath),
            additions: 1,
            deletions: 0,
            availability: { kind: 'text' as const },
          }],
        }));
        viteServer.middlewares.use('/api/draft', (_request, response) => json(response, {
          kind: 'current',
          path: '.loopnote/drafts/export-waiting-note.json',
          draft: {
            schemaVersion: 1,
            comparison: { baseCommitOid: baseOid, headCommitOid: headOid, mergeBaseOid: 'c'.repeat(40) },
            revision: 3,
            summary: '',
            comments: [],
          },
        }));
        viteServer.middlewares.use('/api/files', (request, response) => {
          if (request.url?.endsWith('/content') === true) {
            json(response, {
              fileId,
              base: { exists: true, path: path(filePath), language: 'typescript', blobOid: baseOid, text: 'const value = 1;\n' },
              head: { exists: true, path: path(filePath), language: 'typescript', blobOid: headOid, text: 'export const value = 1;\n' },
            });
            return;
          }
          json(response, {
            fileId,
            status: { kind: 'modified' as const },
            oldMode: '100644',
            newMode: '100644',
            oldPath: path(filePath),
            newPath: path(filePath),
            additions: 1,
            deletions: 0,
            availability: { kind: 'text' as const },
          });
        });
        viteServer.middlewares.use('/api/conversation/revision', (_request, response) => json(response, { kind: 'current', revision: 3 }));
        viteServer.middlewares.use('/api/conversation/liveness', (_request, response) => json(response, {
          inFlight: 0,
          threads: Array.from({ length: awaitingAnswerCount }, (_, index) => ({
            commentId: `comment_00000000-e89b-12d3-a456-42661417${(9000 + index).toString().padStart(4, '0')}`,
            received: true,
            awaitingAnswer: true,
          })),
        }));
        viteServer.middlewares.use('/api/export/gitignore', (_request, response) => json(response, { kind: 'ignored' }));
      },
    }],
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  return server.resolvedUrls?.local[0] ?? '';
}

// Reused by every test (and by the shared open helper below) so the "Export
// review" control is always located the same way — the control this spec's
// never-gates assertion reads the disabled state of.
function exportButton(page: Page) {
  return page.getByRole('region', { name: 'Review', exact: true }).getByRole('button', { name: /^Export review/ });
}

// Reused by every test: the waiting-threads note's own heading, located by
// its id rather than role so the no-capability/zero-waiting cases can assert
// its absence from the DOM (toHaveCount(0)), not merely hidden visibility.
function waitingNote(page: Page) {
  return page.locator('#export-waiting-heading');
}

async function openReview(page: Page): Promise<void> {
  await page.goto(`${origin}#token=${token}`);
}

async function openExportTab(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Toggle panel (⌘J)', exact: true }).click();
  await page.getByRole('region', { name: 'Review', exact: true }).getByRole('tab', { name: 'Export', exact: true }).click();
  await expect(exportButton(page)).toBeVisible();
}

test.beforeAll(async () => {
  origin = await startAppServer();
});

test.afterAll(async () => {
  await server?.close();
});

test.beforeEach(() => {
  conversationCapable = true;
  awaitingAnswerCount = 0;
});

test('names how many threads are still waiting for the agent', async ({ page }) => {
  awaitingAnswerCount = 2;
  await openReview(page);
  await openExportTab(page);

  await expect(waitingNote(page)).toBeVisible({ timeout: 10_000 });
  await expect(waitingNote(page)).toHaveText('2 threads still waiting for the agent');
});

test('renders no note when no thread is awaiting an agent answer', async ({ page }) => {
  awaitingAnswerCount = 0;
  await openReview(page);
  await openExportTab(page);

  // Give the 2s poll tick a chance to have landed a (zero-thread) payload
  // before asserting absence, so this is not just "too early to render".
  await page.waitForTimeout(2_500);
  await expect(waitingNote(page)).toHaveCount(0);
});

test('omits the note entirely, not merely hidden, when the session has no conversation capability', async ({ page }) => {
  conversationCapable = false;
  awaitingAnswerCount = 2;
  await openReview(page);
  await openExportTab(page);

  await page.waitForTimeout(2_500);
  await expect(waitingNote(page)).toHaveCount(0);
});

test('never gates the export/finish control: its disabled state is identical with and without waiting threads', async ({ page, context }) => {
  awaitingAnswerCount = 0;
  await openReview(page);
  await openExportTab(page);
  await page.waitForTimeout(2_500);
  const disabledWithoutWaiting = await exportButton(page).isDisabled();

  awaitingAnswerCount = 2;
  const secondPage = await context.newPage();
  await openReview(secondPage);
  await openExportTab(secondPage);
  await expect(waitingNote(secondPage)).toBeVisible({ timeout: 10_000 });
  const disabledWithWaiting = await exportButton(secondPage).isDisabled();
  await secondPage.close();

  expect(disabledWithWaiting).toBe(disabledWithoutWaiting);
});
