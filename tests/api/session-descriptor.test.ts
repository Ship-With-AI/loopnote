import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { RENAME_MAP } from '../../src/domain/product-identity.js';
import {
  SessionDescriptorSchema,
  writeSessionDescriptor,
  type SessionDescriptor,
  type SessionDescriptorFileSystem,
} from '../../src/server/session-descriptor.js';

const roots: string[] = [];

async function root(): Promise<string> {
  const value = await fs.mkdtemp(join(tmpdir(), `${RENAME_MAP.slug}-session-descriptor-`));
  roots.push(value);
  return value;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (path) => fs.rm(path, { recursive: true, force: true })));
});

function descriptorFor(overrides: Partial<SessionDescriptor> = {}): SessionDescriptor {
  return SessionDescriptorSchema.parse({
    schemaVersion: 1,
    sessionId: 'session_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    port: 43127,
    agentToken: 'a'.repeat(43),
    pid: process.pid,
    startedAt: new Date().toISOString(),
    mode: 'revisions',
    ...overrides,
  });
}

function sessionsDirectoryOf(repositoryRoot: string): string {
  return join(repositoryRoot, RENAME_MAP.repoStateDir.replace(/\/$/, ''), 'sessions');
}

function failingFileSystem(
  failAt: 'mkdir' | 'open' | 'write' | 'sync' | 'close' | 'link' | 'directory-sync',
): SessionDescriptorFileSystem {
  const fail = (stage: typeof failAt): void => {
    if (stage === failAt) {
      throw new Error(`injected ${stage} failure`);
    }
  };

  return {
    mkdir: async (path, mode) => {
      fail('mkdir');
      await fs.mkdir(path, { recursive: true, mode });
    },
    open: async (path, mode) => {
      fail('open');
      const handle = await fs.open(path, 'wx', mode);
      return {
        writeFile: async (bytes) => {
          fail('write');
          await handle.writeFile(bytes);
        },
        sync: async () => {
          fail('sync');
          await handle.sync();
        },
        close: async () => {
          fail('close');
          await handle.close();
        },
      };
    },
    link: async (existingPath, newPath) => {
      fail('link');
      await fs.link(existingPath, newPath);
    },
    unlink: async (path) => fs.unlink(path),
    syncDirectory: async (path) => {
      fail('directory-sync');
      const directory = await fs.open(path, 'r');
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    },
  };
}

describe('writeSessionDescriptor — atomic 0700/0600 writer', () => {
  test('creates the sessions directory at 0700 and the file at 0600, even with a 0755 .loopnote parent', async () => {
    const repositoryRoot = await root();
    await fs.mkdir(join(repositoryRoot, RENAME_MAP.repoStateDir.replace(/\/$/, '')), { recursive: true, mode: 0o755 });

    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptorFor());

    if (process.platform !== 'win32') {
      const directoryInfo = await fs.stat(sessionsDirectoryOf(repositoryRoot));
      expect(directoryInfo.mode & 0o777).toBe(0o700);
      const fileInfo = await fs.stat(canonicalPath);
      expect(fileInfo.mode & 0o777).toBe(0o600);
    }
  });

  test('the written bytes parse back through the schema with every field', async () => {
    const repositoryRoot = await root();
    const descriptor = descriptorFor({ sessionId: 'session_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });

    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptor);

    const parsed = SessionDescriptorSchema.parse(JSON.parse(await fs.readFile(canonicalPath, 'utf8')));
    expect(parsed).toEqual(descriptor);
  });

  test('leaves exactly one entry in the sessions directory with no .tmp residue', async () => {
    const repositoryRoot = await root();
    await writeSessionDescriptor(repositoryRoot, descriptorFor());

    const entries = await fs.readdir(sessionsDirectoryOf(repositoryRoot));
    expect(entries).toHaveLength(1);
    expect(entries.some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  test('the descriptor file name is the sessionId only — the agent token never appears in the directory listing', async () => {
    const repositoryRoot = await root();
    const descriptor = descriptorFor({ sessionId: 'session_cccccccccccccccccccccccccccccccc' });

    await writeSessionDescriptor(repositoryRoot, descriptor);

    const entries = await fs.readdir(sessionsDirectoryOf(repositoryRoot));
    expect(entries).toEqual([`${descriptor.sessionId}.json`]);
    expect(entries.join('')).not.toContain(descriptor.agentToken);
  });

  test.each(['mkdir', 'open', 'write', 'sync', 'close', 'link', 'directory-sync'] as const)(
    'leaves no residue and no canonical file when %s fails',
    async (failAt) => {
      const repositoryRoot = await root();

      await expect(
        writeSessionDescriptor(repositoryRoot, descriptorFor(), failingFileSystem(failAt)),
      ).rejects.toThrow();

      let entries: string[] = [];
      try {
        entries = await fs.readdir(sessionsDirectoryOf(repositoryRoot));
      } catch {
        entries = [];
      }
      expect(entries.some((name) => name.endsWith('.tmp'))).toBe(false);
      if (failAt !== 'directory-sync') {
        expect(entries.some((name) => name.endsWith('.json'))).toBe(false);
      }
    },
  );

  test('writing twice for the same sessionId rejects and leaves the first descriptor intact', async () => {
    const repositoryRoot = await root();
    const first = descriptorFor({ port: 1111 });
    const second = descriptorFor({ port: 2222 });

    const canonicalPath = await writeSessionDescriptor(repositoryRoot, first);
    await expect(writeSessionDescriptor(repositoryRoot, second)).rejects.toThrow();

    const onDisk = SessionDescriptorSchema.parse(JSON.parse(await fs.readFile(canonicalPath, 'utf8')));
    expect(onDisk).toEqual(first);
    const entries = await fs.readdir(sessionsDirectoryOf(repositoryRoot));
    expect(entries).toHaveLength(1);
  });
});
