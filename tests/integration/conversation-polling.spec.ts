// Lineage: harness adapted from tests/integration/conversation-threads.spec.ts
// (plan 29-01's stub server), extended with the /api/conversation/revision
// probe route and per-route request counters so polling cadence/cost can be
// asserted by count rather than by timing (29-RESEARCH.md Pitfall 2).
//
// Every test builds its own small `comments` fixture (1-2 threads, anchored
// at the file's earliest lines) rather than sharing one large layout: a
// virtualized Monaco view-zone widget below the fold cannot be reached by
// Playwright's normal scrollIntoView-based click heuristics (the same
// constraint 29-02-SUMMARY.md records for its own reopen fixture).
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
let probeFails = false;
let holdNextMutation = false;
let pendingMutationRelease: (() => void) | undefined;
let holdNextDraft = false;
let pendingDraftRelease: (() => void) | undefined;
let probeRequestCount = 0;
let draftRequestCount = 0;
let mutationRequestCount = 0;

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
        newPath: path('src/thread.ts'),
        oldPath: path('src/thread.ts'),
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

const ARRIVAL_ID = 'comment_00000000-e89b-12d3-a456-426614175001';
const COMPOSER_ID = 'comment_00000000-e89b-12d3-a456-426614175002';
const EDIT_ID = 'comment_00000000-e89b-12d3-a456-426614175003';
const SCROLL_ID = 'comment_00000000-e89b-12d3-a456-426614175004';
const COLLAPSE_ID = 'comment_00000000-e89b-12d3-a456-426614175005';
const PENDING_ID = 'comment_00000000-e89b-12d3-a456-426614175006';
const SILENT_ID = 'comment_00000000-e89b-12d3-a456-426614175007';
const BADGE_ID = 'comment_00000000-e89b-12d3-a456-426614175008';
const RESOLVED_BADGE_ID = 'comment_00000000-e89b-12d3-a456-426614175009';
const CLEAR_ID = 'comment_00000000-e89b-12d3-a456-426614175010';
const ANNOUNCE_A_ID = 'comment_00000000-e89b-12d3-a456-426614175011';
const ANNOUNCE_B_ID = 'comment_00000000-e89b-12d3-a456-426614175012';
const NOTOAST_ID = 'comment_00000000-e89b-12d3-a456-426614175013';
const NONCONV_BADGE_ID = 'comment_00000000-e89b-12d3-a456-426614175014';
const STALE_DRAFT_ID = 'comment_00000000-e89b-12d3-a456-426614175015';

function replyId(n: number): string {
  return `reply_00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function makeComment(id: string, overrides: Partial<FixtureComment> = {}): FixtureComment {
  return {
    id,
    state: 'open',
    body: 'Fixture thread.',
    line: 1,
    createdAt: commentCreatedAt,
    updatedAt: commentCreatedAt,
    ...overrides,
  };
}

function scrollSeedReplies(count: number): FixtureReply[] {
  return Array.from({ length: count }, (_, index) => ({
    id: replyId(index + 1),
    author: (index % 2 === 0 ? 'agent' : 'developer') as 'agent' | 'developer',
    body: `Message number ${index + 1} in a long back-and-forth.`,
    createdAt: new Date(Date.parse(commentCreatedAt) + (index + 1) * 60_000).toISOString(),
  }));
}

let comments: FixtureComment[] = [makeComment(ARRIVAL_ID)];
let revision = 1;

function addAgentReply(id: string): void {
  const comment = comments.find((candidate) => candidate.id === id);
  if (comment === undefined) throw new Error(`fixture comment not found: ${id}`);
  const createdAt = new Date().toISOString();
  comment.replies = [...(comment.replies ?? []), { id: replyId(revision), author: 'agent', body: `Agent reply at revision ${revision}.`, createdAt }];
  comment.updatedAt = createdAt;
  revision += 1;
}

function anchorFor(comment: FixtureComment) {
  const lineHex = comment.line.toString(16).padStart(2, '0');
  const headLine = changedFileLines[comment.line - 1] ?? '';
  return {
    version: 'durable-anchor-v1' as const,
    path: path('src/thread.ts'),
    safeDisplayPath: 'src/thread.ts',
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

function toReviewDraftV1Comment(comment: FixtureComment) {
  const shared = {
    id: comment.id,
    body: comment.body,
    anchor: anchorFor(comment),
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    ...(comment.replies === undefined ? {} : { replies: comment.replies }),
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

function reviewDraftV1() {
  return {
    schemaVersion: 1,
    comparison: { baseCommitOid: 'a'.repeat(40), headCommitOid: 'b'.repeat(40), mergeBaseOid: 'c'.repeat(40) },
    revision,
    summary: '',
    comments: comments.map(toReviewDraftV1Comment),
  };
}

function draftLoad() {
  return DraftLoadResponseSchema.parse({
    kind: 'current',
    path: `${RENAME_MAP.repoStateDir}drafts/conversation-polling.json`,
    draft: draftView(),
  });
}

function json(response: ServerResponse, body: unknown, statusCode = 200): void {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage): Promise<string> {
  const { promise, resolve: resolveBody } = Promise.withResolvers<string>();
  let body = '';
  request.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
  request.on('end', () => resolveBody(body));
  return promise;
}

async function startAppServer(): Promise<string> {
  server = await createServer({
    configFile: resolve(repositoryRoot, 'vite.config.ts'),
    plugins: [{
      name: 'conversation-polling-api',
      configureServer(viteServer) {
        viteServer.middlewares.use('/api/session', (_request, response) => json(response, session()));
        viteServer.middlewares.use('/api/conversation/revision', (_request, response) => {
          probeRequestCount += 1;
          if (probeFails) {
            response.statusCode = 500;
            response.end();
            return;
          }
          json(response, { kind: 'current', revision });
        });
        viteServer.middlewares.use('/api/draft/mutations', (request, response) => {
          void readBody(request).then((body) => {
            mutationRequestCount += 1;
            const parsed = JSON.parse(body) as { type: string; commentId: string; replyId: string; body: string };
            if (parsed.type !== 'addReply') {
              json(response, { kind: 'invalidTarget' }, 400);
              return;
            }
            const respond = (): void => {
              const comment = comments.find((candidate) => candidate.id === parsed.commentId);
              if (comment === undefined) {
                json(response, { kind: 'invalidTarget' }, 400);
                return;
              }
              const createdAt = new Date().toISOString();
              comment.replies = [...(comment.replies ?? []), { id: parsed.replyId, author: 'developer', body: parsed.body, createdAt }];
              comment.updatedAt = createdAt;
              revision += 1;
              json(response, { kind: 'accepted', draft: reviewDraftV1() });
            };
            if (holdNextMutation) {
              holdNextMutation = false;
              pendingMutationRelease = respond;
            } else {
              respond();
            }
          });
        });
        viteServer.middlewares.use('/api/draft', (_request, response) => {
          draftRequestCount += 1;
          // CR-01: the payload is serialized when the read arrives, so a held
          // response answers with the draft as it looked then — exactly what an
          // in-flight `GET /api/draft` carries when a reply lands behind it.
          const payload = draftLoad();
          const respond = (): void => json(response, payload);
          if (holdNextDraft) {
            holdNextDraft = false;
            pendingDraftRelease = respond;
            return;
          }
          respond();
        });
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

function settle(ms = 300): Promise<void> {
  const { promise, resolve: resolveSettle } = Promise.withResolvers<void>();
  setTimeout(resolveSettle, ms);
  return promise;
}

test.beforeAll(async () => {
  origin = await startAppServer();
});

test.afterAll(async () => {
  await server?.close();
});

test.afterEach(() => {
  conversationCapable = true;
  probeFails = false;
  holdNextMutation = false;
  pendingMutationRelease = undefined;
  holdNextDraft = false;
  pendingDraftRelease = undefined;
  probeRequestCount = 0;
  draftRequestCount = 0;
  mutationRequestCount = 0;
  comments = [makeComment(ARRIVAL_ID)];
  revision = 1;
});

test('an agent reply arrives within five seconds without a reload', async ({ page }) => {
  comments = [makeComment(ARRIVAL_ID, { line: 1 })];
  const entries = await openReview(page);
  addAgentReply(ARRIVAL_ID);

  const card = cardFor(page, ARRIVAL_ID);
  await expect(card.locator('.thread-message')).toHaveCount(2, { timeout: 6_000 });
  await expect(card.locator('.thread-message__body').nth(1)).toContainText('Agent reply at revision 1.');

  expect(entries).toEqual([]);
});

test('a session without the conversation capability creates no interval and makes no extra request', async ({ page }) => {
  conversationCapable = false;
  await openReview(page);

  await settle(4_500);

  expect(probeRequestCount).toBe(0);
});

test('the poll pauses on a hidden tab and refreshes immediately — once, regardless of the probe — on return', async ({ page }) => {
  await openReview(page);
  const draftBaseline = draftRequestCount;

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const probeAtHide = probeRequestCount;
  await settle(4_500);
  expect(probeRequestCount).toBe(probeAtHide);

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => draftRequestCount, { timeout: 3_000 }).toBeGreaterThan(draftBaseline);
});

test('a tick whose revision is unchanged costs zero draft requests while the probe count keeps growing', async ({ page }) => {
  await openReview(page);
  const draftBaseline = draftRequestCount;
  const probeBaseline = probeRequestCount;

  await expect.poll(() => probeRequestCount, { timeout: 10_000, intervals: [250] }).toBeGreaterThanOrEqual(probeBaseline + 3);

  expect(draftRequestCount).toBe(draftBaseline);
});

test('a tick that arrives while a mutation is pending performs no merge; the pending mutation completes normally and the next tick merges', async ({ page }) => {
  comments = [makeComment(PENDING_ID, { line: 1 }), makeComment(ARRIVAL_ID, { line: 2 })];
  await openReview(page);
  holdNextMutation = true;

  const pendingCard = cardFor(page, PENDING_ID);
  const textarea = pendingCard.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('In-flight developer reply.');
  await pendingCard.getByRole('button', { name: 'Send reply' }).click();
  await expect.poll(() => mutationRequestCount).toBe(1);

  // An agent reply lands on a different thread while the mutation above is
  // still held open — the tick that observes it must drop the merge.
  addAgentReply(ARRIVAL_ID);
  const probeBeforeMerge = probeRequestCount;
  await expect.poll(() => probeRequestCount, { timeout: 5_000 }).toBeGreaterThan(probeBeforeMerge);
  await settle();
  // Still only the original comment's own row — the agent's reply was dropped.
  await expect(cardFor(page, ARRIVAL_ID).locator('.thread-message')).toHaveCount(1);

  pendingMutationRelease?.();
  await expect(textarea).toHaveValue('', { timeout: 5_000 });

  // The mutation's own acceptance already carries the pending developer
  // reply; the next tick is free to merge the agent reply dropped above.
  await expect(cardFor(page, ARRIVAL_ID).locator('.thread-message')).toHaveCount(2, { timeout: 6_000 });
});

test("a tick that delivers a reply never disturbs an in-progress reply composer's text, focus or selection", async ({ page }) => {
  comments = [makeComment(COMPOSER_ID, { line: 1 }), makeComment(ARRIVAL_ID, { line: 2 })];
  await openReview(page);
  const card = cardFor(page, COMPOSER_ID);
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('Draft reply in progress.');
  await textarea.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 10));

  addAgentReply(ARRIVAL_ID);
  await expect(cardFor(page, ARRIVAL_ID).locator('.thread-message')).toHaveCount(2, { timeout: 6_000 });

  await expect(textarea).toHaveValue('Draft reply in progress.');
  const isActive = await textarea.evaluate((el: HTMLTextAreaElement) => document.activeElement === el);
  expect(isActive).toBe(true);
  const selection = await textarea.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);
  expect(selection).toEqual([5, 10]);
});

test('a tick that delivers a reply never disturbs an in-progress comment edit', async ({ page }) => {
  comments = [makeComment(EDIT_ID, { line: 1 }), makeComment(ARRIVAL_ID, { line: 2 })];
  await openReview(page);
  const card = cardFor(page, EDIT_ID);
  await card.locator('button[aria-label="Edit comment"]').click();
  const editTextarea = card.locator('textarea[aria-label="Edit comment"]');
  await editTextarea.fill('Buffered edit, not yet saved.');

  addAgentReply(ARRIVAL_ID);
  await expect(cardFor(page, ARRIVAL_ID).locator('.thread-message')).toHaveCount(2, { timeout: 6_000 });

  await expect(editTextarea).toHaveValue('Buffered edit, not yet saved.');
});

test('a tick that delivers a reply preserves the thread message list scroll offset', async ({ page }) => {
  comments = [makeComment(SCROLL_ID, { line: 1, replies: scrollSeedReplies(18) })];
  await openReview(page);
  const scroller = cardFor(page, SCROLL_ID).locator('.thread-messages');
  await expect(scroller.locator('.thread-message')).toHaveCount(19);
  await scroller.evaluate((el: HTMLElement) => { el.scrollTop = Math.round(el.scrollHeight * 0.4); });
  const before = await scroller.evaluate((el: HTMLElement) => el.scrollTop);

  addAgentReply(SCROLL_ID);
  await expect(scroller.locator('.thread-message')).toHaveCount(20, { timeout: 6_000 });

  const after = await scroller.evaluate((el: HTMLElement) => el.scrollTop);
  expect(after).toBe(before);
});

test('a tick that delivers a reply re-pins the thread message list to the bottom when it was already there', async ({ page }) => {
  comments = [makeComment(SCROLL_ID, { line: 1, replies: scrollSeedReplies(18) })];
  await openReview(page);
  const scroller = cardFor(page, SCROLL_ID).locator('.thread-messages');
  await expect(scroller.locator('.thread-message')).toHaveCount(19);
  await scroller.evaluate((el: HTMLElement) => { el.scrollTop = el.scrollHeight - el.clientHeight; });

  addAgentReply(SCROLL_ID);
  await expect(scroller.locator('.thread-message')).toHaveCount(20, { timeout: 6_000 });

  await expect.poll(() => scroller.evaluate((el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
});

test('a collapsed thread stays collapsed and does not auto-expand when it gains a reply', async ({ page }) => {
  comments = [makeComment(COLLAPSE_ID, { line: 1 })];
  await openReview(page);
  const card = cardFor(page, COLLAPSE_ID);
  await card.locator('.thread-header').click();
  await expect(card).toHaveClass(/comment-thread--collapsed/);
  const draftBaseline = draftRequestCount;

  addAgentReply(COLLAPSE_ID);
  await expect.poll(() => draftRequestCount, { timeout: 6_000 }).toBeGreaterThan(draftBaseline);
  await settle(500);

  await expect(card).toHaveClass(/comment-thread--collapsed/);
  await card.locator('.thread-header').click();
  await expect(card.locator('.thread-message')).toHaveCount(2);
});

test('a failed tick is silent — no banner, no toast, no console error — and the next tick retries', async ({ page }) => {
  comments = [makeComment(SILENT_ID, { line: 1 })];
  const entries = await openReview(page);
  probeFails = true;
  const probeBaseline = probeRequestCount;

  await expect.poll(() => probeRequestCount, { timeout: 5_000 }).toBeGreaterThan(probeBaseline);
  await settle(500);

  expect(entries.filter((entry) => !entry.includes('500 (Internal Server Error)'))).toEqual([]);
  await expect(page.locator('.undo-toast')).toHaveCount(0);

  probeFails = false;
  addAgentReply(SILENT_ID);
  await expect(cardFor(page, SILENT_ID).locator('.thread-message')).toHaveCount(2, { timeout: 6_000 });
});

test('closing the review page stops the poll — the server receives no further requests', async ({ page, context }) => {
  await openReview(page);
  const probeBaseline = probeRequestCount;
  await expect.poll(() => probeRequestCount, { timeout: 5_000 }).toBeGreaterThan(probeBaseline);

  await page.close();
  const probeAtClose = probeRequestCount;
  await settle(4_500);
  expect(probeRequestCount).toBe(probeAtClose);
  void context;
});

function fileRowBadge(page: Page) {
  return page.locator('#changed-files .cbadge');
}

function liveRegion(page: Page) {
  return page.locator('.visually-hidden[aria-live="polite"] span');
}

test('an unread badge appears on the file-tree row when an agent reply lands in a thread that is not being viewed', async ({ page }) => {
  comments = [makeComment(BADGE_ID, { line: 1 })];
  await openReview(page);
  await cardFor(page, BADGE_ID).locator('.thread-header').click();

  addAgentReply(BADGE_ID);
  await expect(fileRowBadge(page)).toHaveAttribute('aria-label', '1 unread reply', { timeout: 6_000 });
  await expect(fileRowBadge(page)).toHaveClass(/cbadge--unread/);
});

test('the unread badge appears even when the thread is resolved and has no open comments (Pitfall 8)', async ({ page }) => {
  comments = [makeComment(RESOLVED_BADGE_ID, { line: 1, state: 'resolved', resolvedAt: commentCreatedAt })];
  await openReview(page);

  addAgentReply(RESOLVED_BADGE_ID);
  await expect(fileRowBadge(page)).toHaveAttribute('aria-label', '1 unread reply', { timeout: 6_000 });
  await expect(fileRowBadge(page)).toHaveClass(/cbadge--unread/);
});

test('opening the thread clears its unread mark and reverts the badge in the same tick', async ({ page }) => {
  comments = [makeComment(CLEAR_ID, { line: 1 })];
  await openReview(page);
  const card = cardFor(page, CLEAR_ID);
  await card.locator('.thread-header').click();

  addAgentReply(CLEAR_ID);
  await expect(fileRowBadge(page)).toHaveAttribute('aria-label', '1 unread reply', { timeout: 6_000 });

  await card.locator('.thread-header').click();
  await expect(fileRowBadge(page)).toHaveAttribute('aria-label', '1 open comment');
  await expect(fileRowBadge(page)).not.toHaveClass(/cbadge--unread/);
});

test('exactly one polite announcement is spoken for a single newly-unread thread', async ({ page }) => {
  comments = [makeComment(ANNOUNCE_A_ID, { line: 1 })];
  await openReview(page);
  await cardFor(page, ANNOUNCE_A_ID).locator('.thread-header').click();

  addAgentReply(ANNOUNCE_A_ID);
  await expect(liveRegion(page)).toHaveText('Agent replied in Head L1.', { timeout: 6_000 });
});

test('the counted announcement form is spoken when two or more threads become unread in one tick', async ({ page }) => {
  comments = [makeComment(ANNOUNCE_A_ID, { line: 1 }), makeComment(ANNOUNCE_B_ID, { line: 2 })];
  await openReview(page);
  await cardFor(page, ANNOUNCE_A_ID).locator('.thread-header').click();
  await cardFor(page, ANNOUNCE_B_ID).locator('.thread-header').click();

  addAgentReply(ANNOUNCE_A_ID);
  addAgentReply(ANNOUNCE_B_ID);
  await expect(liveRegion(page)).toHaveText('Agent replied in 2 threads.', { timeout: 6_000 });
});

test('no toast appears when a reply arrives in a thread that is not being viewed', async ({ page }) => {
  comments = [makeComment(NOTOAST_ID, { line: 1 })];
  await openReview(page);
  await cardFor(page, NOTOAST_ID).locator('.thread-header').click();

  addAgentReply(NOTOAST_ID);
  await expect(fileRowBadge(page)).toHaveClass(/cbadge--unread/, { timeout: 6_000 });
  await expect(page.locator('.undo-toast')).toHaveCount(0);
});

test('a non-conversation session\'s badge markup is unchanged — no unread prop, class or glyph', async ({ page }) => {
  conversationCapable = false;
  comments = [makeComment(NONCONV_BADGE_ID, {
    line: 1,
    replies: [{ id: replyId(1), author: 'agent', body: 'Already here before load.', createdAt: commentCreatedAt }],
  })];
  await openReview(page);

  await expect(fileRowBadge(page)).toHaveAttribute('aria-label', '1 open comment');
  await expect(fileRowBadge(page)).not.toHaveClass(/cbadge--unread/);
  await expect(fileRowBadge(page).locator('span[aria-hidden="true"]')).toHaveCount(1);
});

test('a draft read that was already in flight when a reply was accepted never un-sends that reply', async ({ page }) => {
  comments = [makeComment(STALE_DRAFT_ID, { line: 1 })];
  await openReview(page);
  const card = cardFor(page, STALE_DRAFT_ID);
  await expect(card.locator('.thread-message')).toHaveCount(1);

  // Stage 2 of the next tick is held open, carrying the draft as it looks right
  // now: the agent's reply, and no developer reply.
  holdNextDraft = true;
  addAgentReply(STALE_DRAFT_ID);
  await expect.poll(() => pendingDraftRelease !== undefined, { timeout: 8_000 }).toBe(true);

  // The developer's own reply is accepted while that read is still open.
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('Developer reply that must survive.');
  await card.getByRole('button', { name: 'Send reply' }).click();
  await expect(card.locator('.thread-message')).toHaveCount(3, { timeout: 8_000 });

  // A merge that regresses the canonical draft would drop the reply for up to one
  // poll interval before the next tick restored it, so the smallest number of
  // rendered rows is recorded rather than sampled.
  await page.evaluate((selector) => {
    const tracked: Window & { __minThreadMessages?: number } = window;
    const count = (): number => document.querySelectorAll(selector).length;
    tracked.__minThreadMessages = count();
    new MutationObserver(() => {
      tracked.__minThreadMessages = Math.min(tracked.__minThreadMessages ?? count(), count());
    }).observe(document.body, { childList: true, subtree: true });
  }, `.comment-thread[data-comment-id="${STALE_DRAFT_ID}"] .thread-message`);

  pendingDraftRelease?.();
  pendingDraftRelease = undefined;

  // One more agent reply gives the assertion below a deterministic arrival to wait
  // for, well after the released stale response has been applied or refused.
  addAgentReply(STALE_DRAFT_ID);
  await expect(card.locator('.thread-message')).toHaveCount(4, { timeout: 8_000 });
  await expect(card.locator('.thread-message__body').nth(2)).toContainText('Developer reply that must survive.');

  const minimum = await page.evaluate(() => {
    const tracked: Window & { __minThreadMessages?: number } = window;
    return tracked.__minThreadMessages;
  });
  expect(minimum).toBe(3);
});
