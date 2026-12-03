import { resolve } from 'node:path';
import type { ServerResponse, IncomingMessage } from 'node:http';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

import { DraftLoadResponseSchema, type SessionResponse } from '../../src/contracts/api.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';

const repositoryRoot = resolve(import.meta.dirname, '../..');
const fileId = `file_${'a'.repeat(43)}`;
// WR-02 needs a second file to switch to and back from: leaving it comment-free
// means every thread node unmounts while it is selected.
const otherFileId = `file_${'b'.repeat(43)}`;
const filePath = 'src/thread.ts';
const otherFilePath = 'src/zz-other.ts';
const token = 'c'.repeat(43);
let server: ViteDevServer | undefined;
let origin = '';
let conversationCapable = true;
let mutationBehavior: 'accept' | 'conversationUnavailable' | 'persistenceFailure' = 'accept';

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

function content(requestedFileId: string) {
  const display = requestedFileId === fileId ? filePath : otherFilePath;
  return {
    fileId: requestedFileId,
    base: { exists: true, path: path(display), language: 'typescript', blobOid: 'd'.repeat(40), text: fileText },
    head: { exists: true, path: path(display), language: 'typescript', blobOid: 'e'.repeat(40), text: changedFileText },
  };
}

function metadata(requestedFileId: string) {
  const display = requestedFileId === fileId ? filePath : otherFilePath;
  return {
    fileId: requestedFileId,
    status: { kind: 'modified' as const },
    oldMode: '100644',
    newMode: '100644',
    oldPath: path(display),
    newPath: path(display),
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
        oldPath: path(filePath),
        newPath: path(filePath),
        additions: 1,
        deletions: 0,
        availability: { kind: 'text' as const },
      },
      {
        fileId: otherFileId,
        status: { kind: 'modified' as const },
        oldMode: '100644',
        oldPath: path(otherFilePath),
        newPath: path(otherFilePath),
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

const ORDERED_ID = 'comment_00000000-e89b-12d3-a456-426614174001';
const SCROLLER_ID = 'comment_00000000-e89b-12d3-a456-426614174002';
const MARKDOWN_ID = 'comment_00000000-e89b-12d3-a456-426614174003';
const NEW_REPLY_ID = 'comment_00000000-e89b-12d3-a456-426614174004';
const WAITING_ID = 'comment_00000000-e89b-12d3-a456-426614174005';
const FRESH_ID = 'comment_00000000-e89b-12d3-a456-426614174006';
const RESOLVED_FOR_REOPEN_ID = 'comment_00000000-e89b-12d3-a456-426614174007';

const MALICIOUS_REPLY_BODY = [
  '# Heading in a reply',
  '',
  '<script>window.__xssFired = true;</script>',
  '<img src="x" onerror="window.__xssFired = true;">',
  '',
  '[bad link](javascript:window.__xssFired = true)',
  '[good link](https://example.com/safe)',
].join('\n');

function freshComments(): FixtureComment[] {
  return [
    {
      id: ORDERED_ID,
      state: 'open',
      body: 'What does this change do?',
      line: 5,
      createdAt: commentCreatedAt,
      updatedAt: replyCreatedAt,
      replies: [
        { id: 'reply_11111111-1111-4111-8111-111111111111', author: 'agent', body: 'It renames the exported constant.', createdAt: replyCreatedAt },
      ],
    },
    {
      id: SCROLLER_ID,
      state: 'open',
      body: 'This thread keeps growing.',
      line: 7,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
      replies: Array.from({ length: 14 }, (_, index) => ({
        id: `reply_22222222-2222-4222-8222-${(222222222222 + index).toString().padStart(12, '0')}`,
        author: (index % 2 === 0 ? 'agent' : 'developer') as 'agent' | 'developer',
        body: `Message number ${index + 1} in a long back-and-forth.`,
        createdAt: new Date(Date.parse(commentCreatedAt) + (index + 1) * 60_000).toISOString(),
      })),
    },
    {
      id: MARKDOWN_ID,
      state: 'open',
      body: 'Can you check this for safety?',
      line: 9,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
      replies: [
        { id: 'reply_33333333-3333-4333-8333-333333333333', author: 'agent', body: MALICIOUS_REPLY_BODY, createdAt: replyCreatedAt },
      ],
    },
    {
      id: NEW_REPLY_ID,
      state: 'resolved',
      body: 'Looks resolved.',
      line: 11,
      createdAt: commentCreatedAt,
      updatedAt: replyCreatedAt,
      resolvedAt: '2026-07-21T00:01:00.000Z',
      replies: [
        { id: 'reply_44444444-4444-4444-8444-444444444444', author: 'agent', body: 'Actually, one more thing.', createdAt: replyCreatedAt },
      ],
    },
    {
      id: WAITING_ID,
      state: 'open',
      body: 'Any update?',
      line: 3,
      createdAt: commentCreatedAt,
      updatedAt: replyCreatedAt,
      replies: [
        { id: 'reply_55555555-5555-4555-8555-555555555555', author: 'developer', body: 'Still waiting on this.', createdAt: replyCreatedAt },
      ],
    },
    {
      id: FRESH_ID,
      state: 'open',
      body: 'A brand new thread with **no replies** yet.',
      line: 2,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
    },
    {
      id: RESOLVED_FOR_REOPEN_ID,
      state: 'resolved',
      body: 'This was resolved before any reply.',
      line: 1,
      createdAt: commentCreatedAt,
      updatedAt: commentCreatedAt,
      resolvedAt: commentCreatedAt,
    },
  ];
}

let comments: FixtureComment[] = freshComments();
let revision = 1;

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
    path: `${RENAME_MAP.repoStateDir}drafts/conversation-threads.json`,
    draft: draftView(),
  });
}

function json(response: ServerResponse, body: unknown, statusCode = 200): void {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  let body = '';
  request.on('data', (chunk: Buffer) => { body += chunk.toString('utf8'); });
  request.on('end', () => resolve(body));
  return promise;
}

async function startAppServer(): Promise<string> {
  server = await createServer({
    configFile: resolve(repositoryRoot, 'vite.config.ts'),
    plugins: [{
      name: 'conversation-threads-api',
      configureServer(viteServer) {
        viteServer.middlewares.use('/api/session', (_request, response) => json(response, session()));
        viteServer.middlewares.use('/api/draft/mutations', (request, response) => {
          void readBody(request).then((body) => {
            const parsed = JSON.parse(body) as { type: string; commentId: string; replyId: string; body: string };
            if (parsed.type !== 'addReply') {
              json(response, { kind: 'invalidTarget' }, 400);
              return;
            }
            if (mutationBehavior === 'conversationUnavailable') {
              json(response, { kind: 'conversationUnavailable' }, 403);
              return;
            }
            if (mutationBehavior === 'persistenceFailure') {
              json(response, { kind: 'persistenceFailure' }, 500);
              return;
            }
            const comment = comments.find((candidate) => candidate.id === parsed.commentId);
            if (comment === undefined) {
              json(response, { kind: 'invalidTarget' }, 400);
              return;
            }
            const createdAt = new Date(Date.now()).toISOString();
            comment.replies = [...(comment.replies ?? []), { id: parsed.replyId, author: 'developer', body: parsed.body, createdAt }];
            comment.updatedAt = createdAt;
            if (comment.state === 'resolved') {
              comment.state = 'open';
              delete comment.resolvedAt;
            }
            revision += 1;
            json(response, { kind: 'accepted', draft: reviewDraftV1() });
          });
        });
        viteServer.middlewares.use('/api/draft', (_request, response) => json(response, draftLoad()));
        viteServer.middlewares.use('/api/files', (request, response) => {
          const matchedFileId = request.url?.match(/^\/(file_[A-Za-z0-9_-]{43})(?:\/content)?$/)?.[1];
          if (matchedFileId !== fileId && matchedFileId !== otherFileId) {
            response.statusCode = 404;
            response.end();
            return;
          }
          if (request.url?.endsWith('/content') === true) {
            json(response, content(matchedFileId));
            return;
          }
          json(response, metadata(matchedFileId));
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
// Same shape as tests/integration/anchored-workspace.spec.ts's helper: the move is
// re-issued because a single mousemove can land while thread-zone layout is still
// settling, leaving the gutter "+" permanently unset.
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

// WR-02: an IntersectionObserver keeps every target it was handed reachable until
// that target is unobserved, which no DOM query can see — so the observed set is
// recorded by wrapping the two prototype methods before the app loads.
type ObservedThreadNodeWindow = Window & { __observedThreadNodes?: Set<Element> };

async function trackObservedThreadNodes(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const observed = new Set<Element>();
    // Test-only instrumentation handle: the page's own `window`, widened to carry it.
    const instrumented: ObservedThreadNodeWindow = window;
    instrumented.__observedThreadNodes = observed;
    const nativeObserve = IntersectionObserver.prototype.observe;
    const nativeUnobserve = IntersectionObserver.prototype.unobserve;
    IntersectionObserver.prototype.observe = function trackedObserve(this: IntersectionObserver, target: Element): void {
      if (target.matches('.comment-thread[data-comment-id]')) observed.add(target);
      nativeObserve.call(this, target);
    };
    IntersectionObserver.prototype.unobserve = function trackedUnobserve(this: IntersectionObserver, target: Element): void {
      observed.delete(target);
      nativeUnobserve.call(this, target);
    };
  });
}

function observedThreadNodeCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const instrumented: ObservedThreadNodeWindow = window;
    return instrumented.__observedThreadNodes?.size ?? 0;
  });
}

test.beforeAll(async () => {
  origin = await startAppServer();
});

test.afterAll(async () => {
  await server?.close();
});

test.afterEach(() => {
  conversationCapable = true;
  mutationBehavior = 'accept';
  comments = freshComments();
  revision = 1;
});

test('a conversation session renders the original comment and its reply as ordered message rows', async ({ page }) => {
  const entries = await openReview(page);

  const card = cardFor(page, ORDERED_ID);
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

  const card = cardFor(page, ORDERED_ID);
  await expect(card).toHaveCount(1);
  await expect(card.locator('.thread-message')).toHaveCount(0);
  await expect(card.locator('.thread-messages')).toHaveCount(0);
  await expect(card).toContainText('What does this change do?');

  expect(entries).toEqual([]);
});

test('a long conversation scrolls inside its card, isolated from the diff beneath it', async ({ page }) => {
  await openReview(page);

  const card = cardFor(page, SCROLLER_ID);
  const scroller = card.locator('.thread-messages');
  await expect(scroller).toHaveAttribute('role', 'group');
  await expect(scroller).toHaveAttribute('aria-label', 'Messages');
  await expect(scroller).toHaveAttribute('tabindex', '0');

  const scrollHeight = await scroller.evaluate((element) => element.scrollHeight);
  const clientHeight = await scroller.evaluate((element) => element.clientHeight);
  expect(scrollHeight).toBeGreaterThan(clientHeight);
  expect(clientHeight).toBeLessThanOrEqual(321);

  const bubbledToDocument = await scroller.evaluate((element) => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    let caught = false;
    const handler = () => { caught = true; };
    document.addEventListener('wheel', handler, { once: true });
    element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 }));
    setTimeout(() => {
      document.removeEventListener('wheel', handler);
      resolve(caught);
    }, 50);
    return promise;
  });
  expect(bubbledToDocument).toBe(false);
});

test('an agent reply payload renders inert, with headings clamped to body size and links hardened', async ({ page }) => {
  const entries = await openReview(page);

  const card = cardFor(page, MARKDOWN_ID);
  const body = card.locator('.thread-message--agent .thread-message__body');
  await expect(body.locator('script')).toHaveCount(0);
  await expect(body.locator('img[onerror]')).toHaveCount(0);

  const fired = await page.evaluate(() => '__xssFired' in window);
  expect(fired).toBe(false);

  const badLink = body.locator('a', { hasText: 'bad link' });
  await expect(badLink).toHaveCount(0);

  const goodLink = body.locator('a', { hasText: 'good link' });
  await expect(goodLink).toHaveAttribute('target', '_blank');
  await expect(goodLink).toHaveAttribute('rel', /noopener/);
  await expect(goodLink).toHaveAttribute('rel', /noreferrer/);

  const heading = body.locator('h1');
  const [headingSize, bodySize] = await Promise.all([
    heading.evaluate((element) => getComputedStyle(element).fontSize),
    body.evaluate((element) => getComputedStyle(element).fontSize),
  ]);
  expect(headingSize).toBe(bodySize);

  expect(entries).toEqual([]);
});

test('a resolved thread with a reply newer than its resolve time shows the New reply marker', async ({ page }) => {
  await openReview(page);

  const header = cardFor(page, NEW_REPLY_ID).locator('.thread-header');
  await expect(header.locator('.review-state-badge--resolved')).toHaveText('Resolved');
  await expect(header.locator('.review-state-badge--information')).toHaveText('New reply');
});

test('an open thread whose newest message is developer-authored shows the static Waiting for agent label', async ({ page }) => {
  await openReview(page);

  const card = cardFor(page, WAITING_ID);
  const waiting = card.locator('.thread-message__waiting');
  await expect(waiting).toHaveText('Waiting for agent');
  await expect(waiting.locator('.ui-spinner')).toHaveCount(0);
});

test('once a thread has a reply, Edit comment and Delete thread are not rendered', async ({ page }) => {
  await openReview(page);

  const header = cardFor(page, ORDERED_ID).locator('.thread-header');
  await expect(header.getByRole('button', { name: 'Edit comment' })).toHaveCount(0);
  await expect(header.getByRole('button', { name: 'Delete thread' })).toHaveCount(0);
  await expect(header.getByRole('button', { name: 'Resolve thread' })).toHaveCount(1);
});

test('a thread with no replies keeps today\'s Edit and Delete actions', async ({ page }) => {
  await openReview(page);

  const header = cardFor(page, FRESH_ID).locator('.thread-header');
  await expect(header.getByRole('button', { name: 'Edit comment' })).toHaveCount(1);
  await expect(header.getByRole('button', { name: 'Delete thread' })).toHaveCount(1);
});

test('sending a reply clears the composer only once the server-returned draft carries it, and focus returns to the textarea', async ({ page }) => {
  const entries = await openReview(page);

  const card = cardFor(page, FRESH_ID);
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('Looks good to me.');
  await card.getByRole('button', { name: 'Send reply' }).click();

  await expect(card.locator('.thread-message--agent, .thread-message').last().locator('.thread-message__body')).toContainText('Looks good to me.');
  await expect(textarea).toHaveValue('');
  await expect(textarea).toBeFocused();

  expect(entries).toEqual([]);
});

test('sending an empty or whitespace-only reply posts nothing and shows the validation copy', async ({ page }) => {
  await openReview(page);

  const card = cardFor(page, FRESH_ID);
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('   ');
  await card.getByRole('button', { name: 'Send reply' }).click();

  await expect(card.getByText('Write a reply before sending it.')).toBeVisible();
  // The original comment's own message row stays; nothing was appended.
  await expect(card.locator('.thread-message')).toHaveCount(1);
});

test('a reply to a resolved thread reopens it, with the chip re-rendered from the server\'s answer', async ({ page }) => {
  await openReview(page);

  const card = cardFor(page, RESOLVED_FOR_REOPEN_ID);
  await expect(card.locator('.review-state-badge--resolved')).toHaveText('Resolved');

  await card.locator('.thread-header').click();
  await card.locator('textarea[aria-label="Reply to thread"]').fill('Reopening with a follow-up.');
  await card.getByRole('button', { name: 'Send reply' }).click();

  await expect(card.locator('.review-state-badge--open')).toHaveText('Open');
  await expect(card.locator('.thread-message').last().locator('.thread-message__body')).toContainText('Reopening with a follow-up.');
});

test('a refused send because the session ended leaves the text in place and shows the session-ended notice', async ({ page }) => {
  mutationBehavior = 'conversationUnavailable';
  await openReview(page);

  const card = cardFor(page, FRESH_ID);
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('Can you take another look?');
  await card.getByRole('button', { name: 'Send reply' }).click();

  await expect(card.getByText('This review session has ended. Replies are no longer accepted.')).toBeVisible();
});

test('a refused send for any other reason leaves the text in place and shows the generic retry notice', async ({ page }) => {
  mutationBehavior = 'persistenceFailure';
  await openReview(page);

  const card = cardFor(page, FRESH_ID);
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('Can you take another look?');
  await card.getByRole('button', { name: 'Send reply' }).click();

  await expect(card.getByText('Reply wasn’t saved. Check that the review session is still running, then try again.')).toBeVisible();
  await expect(textarea).toHaveValue('Can you take another look?');
  await expect(textarea).toBeFocused();
});

test('keyboard: Cmd/Ctrl+Enter sends, Escape with text opens the discard confirmation, Escape with no text returns focus to the header', async ({ page }) => {
  await openReview(page);

  const card = cardFor(page, FRESH_ID);
  const header = card.locator('.thread-header');
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');

  await textarea.fill('Escaping with text.');
  await textarea.press('Escape');
  await expect(card.getByText('Discard this reply? Your text hasn’t been saved.')).toBeVisible();
  await card.getByRole('button', { name: 'Keep writing' }).click();
  await expect(textarea).toHaveValue('Escaping with text.');

  await textarea.fill('');
  await textarea.press('Escape');
  await expect(header).toBeFocused();

  await textarea.focus();
  await textarea.fill('Sent via keyboard.');
  await textarea.press('ControlOrMeta+Enter');
  await expect(card.locator('.thread-message').last().locator('.thread-message__body')).toContainText('Sent via keyboard.');
});

test('tab order inside an expanded reply-less thread runs header actions, textarea, Send reply', async ({ page }) => {
  await openReview(page);

  const card = cardFor(page, FRESH_ID);
  const textarea = card.locator('textarea[aria-label="Reply to thread"]');
  await textarea.fill('Draft text to reveal Discard reply.');

  await card.getByRole('button', { name: 'Resolve thread' }).focus();
  const sequence: string[] = [];
  for (let step = 0; step < 4; step += 1) {
    sequence.push(await page.evaluate(() => {
      const active = document.activeElement;
      return active === null ? '' : `${active.tagName}:${active.getAttribute('aria-label') ?? ''}`;
    }));
    await page.keyboard.press('Tab');
  }

  expect(sequence).toEqual([
    'BUTTON:Resolve thread',
    'BUTTON:Edit comment',
    'BUTTON:Delete thread',
    'TEXTAREA:Reply to thread',
  ]);
});

test('a conversation thread with no replies renders through the message list, with its author label, time and rendered Markdown', async ({ page }) => {
  const entries = await openReview(page);

  const card = cardFor(page, FRESH_ID);
  await expect(card.locator('.thread-messages')).toHaveCount(1);
  const messages = card.locator('.thread-message');
  await expect(messages).toHaveCount(1);
  await expect(messages.nth(0).locator('.thread-message__author')).toHaveText('You');
  await expect(messages.nth(0).locator('time')).toHaveAttribute('datetime', commentCreatedAt);
  await expect(messages.nth(0)).toHaveAttribute('aria-label', /^You commented /u);
  // The body runs through the same hardened Markdown pipeline every reply uses,
  // instead of flipping from literal text to rendered the moment a reply lands.
  await expect(messages.nth(0).locator('.thread-message__body strong')).toHaveText('no replies');
  // The composer stays below the list as the focal point of a zero-reply thread.
  await expect(card.locator('textarea[aria-label="Reply to thread"]')).toHaveCount(1);

  expect(entries).toEqual([]);
});

test('a non-conversation thread with no replies keeps the shipped plain-text body', async ({ page }) => {
  conversationCapable = false;
  const entries = await openReview(page);

  const card = cardFor(page, FRESH_ID);
  await expect(card.locator('.thread-messages')).toHaveCount(0);
  await expect(card.locator('.thread-message')).toHaveCount(0);
  await expect(card.locator('.conversation-card__body > *')).toHaveCount(1);
  await expect(card).toContainText('A brand new thread with **no replies** yet.');

  expect(entries).toEqual([]);
});

test('switching files back and forth never grows the set of observed comment-thread nodes', async ({ page }) => {
  await trackObservedThreadNodes(page);
  await openReview(page);
  await expect(cardFor(page, FRESH_ID)).toHaveCount(1);

  const baseline = await observedThreadNodeCount(page);
  expect(baseline).toBeGreaterThan(0);

  for (let round = 0; round < 3; round += 1) {
    await page.getByRole('button', { name: 'Next file' }).click();
    await expect(page.getByRole('heading', { level: 1, name: otherFilePath })).toBeVisible();
    await expect(page.locator('.comment-thread[data-comment-id]')).toHaveCount(0);

    await page.getByRole('button', { name: 'Previous file' }).click();
    await expect(page.getByRole('heading', { level: 1, name: filePath })).toBeVisible();
    await expect(cardFor(page, FRESH_ID)).toHaveCount(1);
  }

  // Every card the developer left behind was unobserved, so the observer holds no
  // more detached nodes than it did on the first render.
  const afterSwitching = await observedThreadNodeCount(page);
  expect(afterSwitching).toBeGreaterThan(0);
  expect(afterSwitching).toBeLessThanOrEqual(baseline);
});

test('the reply composer notice renders in the content column, not the 16px icon column, at the narrow supported width', async ({ page }) => {
  await page.setViewportSize({ width: 1050, height: 800 });
  await openReview(page);

  const card = cardFor(page, FRESH_ID);
  await card.locator('textarea[aria-label="Reply to thread"]').fill('   ');
  await card.getByRole('button', { name: 'Send reply' }).click();

  const notice = card.locator('.inline-notice--error[role="alert"]');
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText('Write a reply before sending it.');

  const content = await notice.locator('.inline-notice__content').boundingBox();
  expect(content).not.toBeNull();
  // Auto-placed into the 16px icon track, this box measured ~16px wide and ~323px
  // tall for one sentence; in the `minmax(0, 1fr)` column it is a single line.
  expect(content!.width).toBeGreaterThan(120);
  expect(content!.height).toBeLessThan(80);
});

test('the inline comment composer notice renders in the content column at the narrow supported width', async ({ page }) => {
  comments = [];
  await page.setViewportSize({ width: 1050, height: 800 });
  await openReview(page);

  await hoverMonacoLine(page, 'head', 'const line10 = 10;');
  await page.getByRole('button', { name: 'Add comment to head line 10' }).click();
  const composer = page.locator('.monaco-anchor-zone--composer .inline-comment-composer');
  await composer.locator('button').filter({ hasText: 'Add comment' }).click();

  const notice = composer.locator('.inline-notice--error[role="alert"]');
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveText('Write a comment before adding it.');

  const content = await notice.locator('.inline-notice__content').boundingBox();
  expect(content).not.toBeNull();
  expect(content!.width).toBeGreaterThan(120);
  expect(content!.height).toBeLessThan(80);
});
