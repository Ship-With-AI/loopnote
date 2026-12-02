import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import type { GroundedExactPatch, PinnedComparison, UncommittedScope } from '../../src/contracts/comparison.js';
import {
  createSessionApp,
  createExactPatchSessionApp,
  createUncommittedSessionApp,
  createStandaloneSessionApp,
  type SessionApp,
} from '../../src/server/app.js';
import { createObjectReader } from '../../src/git/objects.js';
import { createGitFixture, type GitFixture } from '../helpers/git-fixture.js';
import { RENAME_MAP } from '../../src/domain/product-identity.js';

const browserToken = 'b'.repeat(43);
const agentToken = 'g'.repeat(43);
const host = '127.0.0.1:43135';
const origin = `http://${host}`;
const browserHeaders = { host, origin, authorization: `Bearer ${browserToken}` };
const agentHeaders = { host, authorization: `Bearer ${agentToken}` };

const apps = new Set<SessionApp>();
const roots: string[] = [];
const fixtures: GitFixture[] = [];

type ConversationThreadView = Readonly<{
  readonly commentId: string;
  readonly replies: ReadonlyArray<{ readonly author: string; readonly body: string; readonly createdAt: string }>;
  readonly excerpt?: Readonly<{ readonly startLine: number; readonly lines: readonly string[] }>;
}>;

type AgentWaitBody = Readonly<{
  readonly status: string;
  readonly events: ReadonlyArray<{ readonly threadId: string }>;
  readonly threads: Record<string, ConversationThreadView>;
}>;

function exactPath(value: string) {
  return { utf8: value, display: value, bytesBase64url: Buffer.from(value, 'utf8').toString('base64url') };
}

function numbered(count: number): string {
  return Array.from({ length: count }, (_, index) => `L${index + 1}`).join('\n');
}

function numberedLines(count: number): readonly string[] {
  return Array.from({ length: count }, (_, index) => `L${index + 1}`);
}

async function makeRoot(prefix: string): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-${prefix}-`));
  roots.push(value);
  return value;
}

async function makeFixture(options?: Parameters<typeof createGitFixture>[0]): Promise<GitFixture> {
  const fixture = await createGitFixture(options);
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  await Promise.all([...apps].map(async (app) => app.close()));
  apps.clear();
  await Promise.all(fixtures.splice(0).map(async (fixture) => fixture.cleanup()));
  await Promise.all(roots.splice(0).map(async (value) => rm(value, { recursive: true, force: true })));
});

function track(app: SessionApp): SessionApp {
  apps.add(app);
  app.bindSessionSecurity({ expectedHost: host, expectedOrigin: origin });
  return app;
}

async function mutate(
  app: SessionApp,
  payload: Record<string, unknown>,
): Promise<Readonly<{ readonly revision: number; readonly comments: ReadonlyArray<{ readonly id: string }> }>> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/draft/mutations',
    headers: browserHeaders,
    payload,
  });
  expect([200, 201]).toContain(response.statusCode);
  const parsed = response.json() as { draft: { revision: number; comments: ReadonlyArray<{ id: string }> } };
  return parsed.draft;
}

async function addComment(
  app: SessionApp,
  fileId: string,
  line: number,
  endLine?: number,
  expectedRevision = 0,
): Promise<Readonly<{ readonly commentId: string; readonly revision: number }>> {
  const draft = await mutate(app, {
    type: 'addComment',
    expectedRevision,
    fileId,
    side: 'head',
    line,
    ...(endLine === undefined ? {} : { endLine }),
    body: 'Comment.',
  });
  return { commentId: draft.comments.at(-1)!.id, revision: draft.revision };
}

async function wait(app: SessionApp): Promise<AgentWaitBody> {
  const response = await app.inject({ method: 'GET', url: '/api/agent/wait?timeout=5', headers: agentHeaders });
  expect(response.statusCode).toBe(200);
  return response.json() as AgentWaitBody;
}

async function sessionFileId(app: SessionApp, utf8Path: string): Promise<string> {
  const response = await app.inject({ method: 'GET', url: '/api/session', headers: browserHeaders });
  expect(response.statusCode).toBe(200);
  const files = (response.json() as { files: ReadonlyArray<{ fileId: string; newPath?: { utf8?: string } }> }).files;
  const file = files.find((candidate) => candidate.newPath?.utf8 === utf8Path);
  expect(file).toBeDefined();
  return file!.fileId;
}

describe('conversation excerpt delivery (D-06)', () => {
  test('revisions session: excerpt reads the git object store, unaffected by a worktree overwrite', async () => {
    const fixture = await makeFixture({ anchoredReview: true });
    const path = 'src/context.ts';
    const baseOid = fixture.git(['rev-parse', `main:${path}`]).toString('ascii').trim();
    const headOid = fixture.git(['rev-parse', `HEAD:${path}`]).toString('ascii').trim();
    const comparison: PinnedComparison = {
      repositoryRoot: fixture.root,
      objectFormat: 'sha1',
      base: { label: 'main', oid: fixture.git(['rev-parse', 'main']).toString('ascii').trim() },
      head: { label: 'feature', oid: fixture.git(['rev-parse', 'HEAD']).toString('ascii').trim() },
      mergeBaseOid: fixture.git(['merge-base', 'main', 'HEAD']).toString('ascii').trim(),
      changedFiles: [
        {
          id: `file_${'r'.repeat(43)}`,
          status: { code: 'M', kind: 'modified', similarity: null },
          oldMode: '100644',
          newMode: '100644',
          oldBlobOid: baseOid,
          newBlobOid: headOid,
          oldPath: exactPath(path),
          newPath: exactPath(path),
          additions: 0,
          deletions: 0,
          availability: { kind: 'text' },
        },
      ],
      hasCommittedChanges: true,
    };
    const app = track(createSessionApp(comparison, {
      sessionToken: browserToken,
      agentToken,
      conversationCapable: true,
      objectReader: createObjectReader(fixture.root),
    }));

    const { commentId } = await addComment(app, `file_${'r'.repeat(43)}`, 8);
    await writeFile(join(fixture.root, path), 'completely different content on disk\n');

    const body = await wait(app);
    const thread = body.threads[commentId];
    expect(thread?.excerpt).toEqual({
      startLine: 3,
      lines: Array.from({ length: 16 }, (_, index) => `export const line${index + 1} = ${index + 1};`).slice(2, 13),
    });
  });

  test('exact-patch session: top-of-file and bottom-of-file excerpts read frozen patch bytes, unaffected by a later file write at the same path', async () => {
    const fileId = `file_${'p'.repeat(43)}`;
    const headLines = numbered(20);
    const grounded: GroundedExactPatch = Object.freeze({
      repositoryRoot: await makeRoot('conversation-excerpt-exact-patch'),
      objectFormat: 'sha1' as const,
      scope: Object.freeze({
        kind: 'exact-patch' as const,
        digest: 'a'.repeat(64),
        validationTarget: Object.freeze({ kind: 'repository' as const }),
        submittedByteLength: 42,
      }),
      changedFiles: Object.freeze([
        Object.freeze({
          id: fileId,
          status: Object.freeze({ code: 'M' as const, kind: 'modified' as const, similarity: null }),
          oldMode: '100644',
          newMode: '100644',
          oldBlobOid: '1'.repeat(40),
          newBlobOid: '2'.repeat(40),
          oldPath: exactPath('notes.ts'),
          newPath: exactPath('notes.ts'),
          additions: 0,
          deletions: 0,
          availability: Object.freeze({ kind: 'text' as const }),
        }),
      ]),
      contents: new Map([
        [fileId, Object.freeze({ preimage: Buffer.from(headLines), postimage: Buffer.from(headLines) })],
      ]),
    });
    const app = track(await createExactPatchSessionApp(grounded, {
      sessionToken: browserToken,
      agentToken,
      conversationCapable: true,
      snapshotParent: grounded.repositoryRoot,
    }));

    const top = await addComment(app, fileId, 1);
    const bottom = await addComment(app, fileId, 20, undefined, top.revision);
    await writeFile(join(grounded.repositoryRoot, 'notes.ts'), 'overwritten after the patch was captured\n');

    const body = await wait(app);
    const lines = numberedLines(20);
    expect(body.threads[top.commentId]?.excerpt).toEqual({ startLine: 1, lines: lines.slice(0, 6) });
    expect(body.threads[bottom.commentId]?.excerpt).toEqual({ startLine: 15, lines: lines.slice(14, 20) });
  });

  test('uncommitted session: a multi-line excerpt is frozen from the snapshot despite a later disk overwrite, and a reply shares its comment\'s single thread across two events', async () => {
    const fixture = await makeFixture();
    await fixture.write('notes.ts', 'placeholder\n');
    fixture.git(['add', 'notes.ts']);
    fixture.git(['commit', '-m', 'add notes']);
    const headLines = numbered(21);
    await fixture.write('notes.ts', headLines);
    const scope: UncommittedScope = {
      kind: 'uncommitted',
      sourceKind: 'unstaged',
      repositoryRoot: fixture.root,
      objectFormat: 'sha1',
      changedFiles: [],
    };
    const app = track(await createUncommittedSessionApp(scope, {
      sessionToken: browserToken,
      agentToken,
      conversationCapable: true,
      snapshotRoot: await makeRoot('conversation-excerpt-uncommitted'),
    }));
    const fileId = await sessionFileId(app, 'notes.ts');

    const { commentId, revision } = await addComment(app, fileId, 8, 12);
    const reply = await mutate(app, {
      type: 'addReply',
      expectedRevision: revision,
      commentId,
      replyId: `reply_${'a'.repeat(36)}`,
      body: 'Reply body.',
    });
    expect(reply.revision).toBe(revision + 1);
    await writeFile(join(fixture.root, 'notes.ts'), 'mutated on disk after the snapshot was captured\n');

    const body = await wait(app);
    expect(body.events).toHaveLength(2);
    expect(body.events.every((event) => event.threadId === commentId)).toBe(true);
    expect(Object.keys(body.threads)).toEqual([commentId]);
    const thread = body.threads[commentId]!;
    expect(thread.excerpt).toEqual({ startLine: 3, lines: numberedLines(21).slice(2, 17) });
    expect(thread.replies).toHaveLength(1);
    expect(thread.replies[0]).toMatchObject({ author: 'developer', body: 'Reply body.' });
    expect(typeof thread.replies[0]!.createdAt).toBe('string');
  });

  test('standalone session: excerpt is frozen from the snapshot despite a later disk overwrite', async () => {
    const fixture = await makeFixture();
    await fixture.write('alpha.ts', numbered(16));
    const scope: UncommittedScope = {
      kind: 'uncommitted',
      sourceKind: 'standalone',
      repositoryRoot: fixture.root,
      objectFormat: 'sha1',
      standaloneArguments: ['alpha.ts'],
      changedFiles: [],
    };
    const app = track(await createStandaloneSessionApp(scope, {
      sessionToken: browserToken,
      agentToken,
      conversationCapable: true,
      snapshotRoot: await makeRoot('conversation-excerpt-standalone'),
    }));
    const fileId = await sessionFileId(app, 'alpha.ts');

    const { commentId } = await addComment(app, fileId, 8);
    await writeFile(join(fixture.root, 'alpha.ts'), 'overwritten after the snapshot was captured\n');

    const body = await wait(app);
    expect(body.threads[commentId]?.excerpt).toEqual({ startLine: 3, lines: numberedLines(16).slice(2, 13) });
  });

  test('standalone session: a comment whose anchor file was removed is delivered with no excerpt and no throw', async () => {
    const fixture = await makeFixture();
    await fixture.write('beta.ts', numbered(5));
    const scope: UncommittedScope = {
      kind: 'uncommitted',
      sourceKind: 'standalone',
      repositoryRoot: fixture.root,
      objectFormat: 'sha1',
      standaloneArguments: ['beta.ts'],
      changedFiles: [],
    };
    const app = track(await createStandaloneSessionApp(scope, {
      sessionToken: browserToken,
      agentToken,
      conversationCapable: true,
      snapshotRoot: await makeRoot('conversation-excerpt-standalone-orphaned'),
    }));
    const fileId = await sessionFileId(app, 'beta.ts');
    const { commentId } = await addComment(app, fileId, 1);

    await rm(join(fixture.root, 'beta.ts'));
    const refreshed = await app.inject({ method: 'POST', url: '/api/refresh', headers: browserHeaders });
    expect(refreshed.statusCode).toBe(200);

    const body = await wait(app);
    expect(body.threads[commentId]).toBeDefined();
    expect(body.threads[commentId]?.excerpt).toBeUndefined();
  });
});
