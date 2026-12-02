import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { RENAME_MAP } from '../../src/domain/product-identity.js';
import {
  SessionDescriptorSchema,
  SessionDescriptorError,
  writeSessionDescriptor,
  readSessionDescriptor,
  removeSessionDescriptor,
  isProcessAlive,
  listLiveSessionDescriptors,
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

function stateRootOf(repositoryRoot: string): string {
  return join(repositoryRoot, RENAME_MAP.repoStateDir.replace(/\/$/, ''));
}

function sessionsDirectoryOf(repositoryRoot: string): string {
  return join(stateRootOf(repositoryRoot), 'sessions');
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

  test('refuses a symlinked sessions directory and writes nothing at the symlink target', async () => {
    if (process.platform === 'win32') return;
    const repositoryRoot = await root();
    const attackerDirectory = await root();
    await fs.mkdir(stateRootOf(repositoryRoot), { recursive: true, mode: 0o700 });
    await fs.symlink(attackerDirectory, sessionsDirectoryOf(repositoryRoot));
    const descriptor = descriptorFor();

    const error: unknown = await writeSessionDescriptor(repositoryRoot, descriptor).catch(
      (value: unknown) => value,
    );

    expect(error).toBeInstanceOf(SessionDescriptorError);
    expect((error as Error).message).not.toContain(descriptor.agentToken);
    await expect(fs.readdir(attackerDirectory)).resolves.toEqual([]);
  });

  test('refuses a symlinked .loopnote root and writes nothing at the symlink target', async () => {
    if (process.platform === 'win32') return;
    const repositoryRoot = await root();
    const attackerDirectory = await root();
    await fs.symlink(attackerDirectory, stateRootOf(repositoryRoot));

    await expect(writeSessionDescriptor(repositoryRoot, descriptorFor())).rejects.toBeInstanceOf(
      SessionDescriptorError,
    );

    await expect(fs.readdir(attackerDirectory)).resolves.toEqual([]);
  });

  test('refuses an existing sessions directory carrying group or other permission bits', async () => {
    if (process.platform === 'win32') return;
    const repositoryRoot = await root();
    const sessionsDirectory = sessionsDirectoryOf(repositoryRoot);
    await fs.mkdir(sessionsDirectory, { recursive: true, mode: 0o700 });
    await fs.chmod(sessionsDirectory, 0o755);

    await expect(writeSessionDescriptor(repositoryRoot, descriptorFor())).rejects.toBeInstanceOf(
      SessionDescriptorError,
    );

    await expect(fs.readdir(sessionsDirectory)).resolves.toEqual([]);
  });

  test('refuses a sessions directory owned by another user', async () => {
    if (typeof process.getuid !== 'function') return;
    const repositoryRoot = await root();
    const sessionsDirectory = sessionsDirectoryOf(repositoryRoot);
    await fs.mkdir(sessionsDirectory, { recursive: true, mode: 0o700 });
    const realGetuid = process.getuid.bind(process);
    process.getuid = (() => realGetuid() + 1) as typeof process.getuid;
    try {
      await expect(writeSessionDescriptor(repositoryRoot, descriptorFor())).rejects.toBeInstanceOf(
        SessionDescriptorError,
      );
    } finally {
      process.getuid = realGetuid;
    }

    await expect(fs.readdir(sessionsDirectory)).resolves.toEqual([]);
  });

  test('reuses an existing 0700 sessions directory and the descriptor reads back', async () => {
    const repositoryRoot = await root();
    await fs.mkdir(sessionsDirectoryOf(repositoryRoot), { recursive: true, mode: 0o700 });
    const descriptor = descriptorFor();

    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptor);

    await expect(readSessionDescriptor(canonicalPath)).resolves.toEqual(descriptor);
  });
});

describe('readSessionDescriptor — permission- and owner-checked read', () => {
  test('returns the parsed descriptor for a well-formed 0600 file owned by the current user', async () => {
    const repositoryRoot = await root();
    const descriptor = descriptorFor();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptor);

    await expect(readSessionDescriptor(canonicalPath)).resolves.toEqual(descriptor);
  });

  test('returns undefined for a missing file', async () => {
    const repositoryRoot = await root();
    await expect(readSessionDescriptor(join(sessionsDirectoryOf(repositoryRoot), 'missing.json'))).resolves.toBeUndefined();
  });

  test.each([0o644, 0o666])('returns undefined when the file is chmodded to %o', async (mode) => {
    if (process.platform === 'win32') return;
    const repositoryRoot = await root();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptorFor());
    await fs.chmod(canonicalPath, mode);

    await expect(readSessionDescriptor(canonicalPath)).resolves.toBeUndefined();
  });

  test('returns undefined for a symlink at the descriptor path', async () => {
    if (process.platform === 'win32') return;
    const repositoryRoot = await root();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptorFor());
    const symlinkPath = join(sessionsDirectoryOf(repositoryRoot), 'linked.json');
    await fs.symlink(canonicalPath, symlinkPath);

    await expect(readSessionDescriptor(symlinkPath)).resolves.toBeUndefined();
  });

  test('returns undefined for a directory at the descriptor path', async () => {
    const repositoryRoot = await root();
    await writeSessionDescriptor(repositoryRoot, descriptorFor());
    const directoryPath = join(sessionsDirectoryOf(repositoryRoot), 'adirectory.json');
    await fs.mkdir(directoryPath, { recursive: true, mode: 0o700 });

    await expect(readSessionDescriptor(directoryPath)).resolves.toBeUndefined();
  });

  test('returns undefined for invalid UTF-8', async () => {
    const repositoryRoot = await root();
    const path = join(sessionsDirectoryOf(repositoryRoot), 'invalid.json');
    await fs.mkdir(sessionsDirectoryOf(repositoryRoot), { recursive: true, mode: 0o700 });
    await fs.writeFile(path, Buffer.from([0xff, 0xfe, 0xfd]), { mode: 0o600 });

    await expect(readSessionDescriptor(path)).resolves.toBeUndefined();
  });

  test('returns undefined for malformed JSON', async () => {
    const repositoryRoot = await root();
    const path = join(sessionsDirectoryOf(repositoryRoot), 'malformed.json');
    await fs.mkdir(sessionsDirectoryOf(repositoryRoot), { recursive: true, mode: 0o700 });
    await fs.writeFile(path, 'not json', { mode: 0o600 });

    await expect(readSessionDescriptor(path)).resolves.toBeUndefined();
  });

  test('returns undefined for JSON that fails the schema', async () => {
    const repositoryRoot = await root();
    const path = join(sessionsDirectoryOf(repositoryRoot), 'badschema.json');
    await fs.mkdir(sessionsDirectoryOf(repositoryRoot), { recursive: true, mode: 0o700 });
    await fs.writeFile(path, JSON.stringify({ schemaVersion: 1 }), { mode: 0o600 });

    await expect(readSessionDescriptor(path)).resolves.toBeUndefined();
  });

  test('refuses a descriptor whose owner uid differs from the current uid', async () => {
    if (typeof process.getuid !== 'function') return;
    const repositoryRoot = await root();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptorFor());
    const realGetuid = process.getuid.bind(process);
    process.getuid = (() => realGetuid() + 1) as typeof process.getuid;
    try {
      await expect(readSessionDescriptor(canonicalPath)).resolves.toBeUndefined();
    } finally {
      process.getuid = realGetuid;
    }
  });

  test('a 0755 sessions directory refuses an otherwise-valid 0600 file', async () => {
    if (process.platform === 'win32') return;
    const repositoryRoot = await root();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptorFor());
    await fs.chmod(sessionsDirectoryOf(repositoryRoot), 0o755);

    await expect(readSessionDescriptor(canonicalPath)).resolves.toBeUndefined();
  });

  test('a 0755 .loopnote parent with a 0700 sessions directory reads fine — the parent mode is never consulted', async () => {
    const repositoryRoot = await root();
    await fs.mkdir(join(repositoryRoot, RENAME_MAP.repoStateDir.replace(/\/$/, '')), { recursive: true, mode: 0o755 });
    const descriptor = descriptorFor();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptor);

    await expect(readSessionDescriptor(canonicalPath)).resolves.toEqual(descriptor);
  });
});

describe('removeSessionDescriptor — idempotent removal', () => {
  test('removes an existing descriptor', async () => {
    const repositoryRoot = await root();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptorFor());

    await removeSessionDescriptor(canonicalPath);

    await expect(fs.stat(canonicalPath)).rejects.toThrow();
  });

  test('removing an already-removed descriptor succeeds', async () => {
    const repositoryRoot = await root();
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, descriptorFor());
    await removeSessionDescriptor(canonicalPath);

    await expect(removeSessionDescriptor(canonicalPath)).resolves.toBeUndefined();
  });
});

describe('isProcessAlive — liveness distinguishes dead from foreign', () => {
  test('is true for the current process', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
  });

  test('is false for a pid that does not exist', () => {
    // A pid vastly larger than any realistic live pid on this platform.
    expect(isProcessAlive(999_999_999)).toBe(false);
  });

  test('is true when the probe reports a permission error (foreign, not dead)', () => {
    const originalKill = process.kill.bind(process);
    process.kill = (() => {
      const error = new Error('EPERM') as NodeJS.ErrnoException;
      error.code = 'EPERM';
      throw error;
    }) as typeof process.kill;
    try {
      expect(isProcessAlive(1)).toBe(true);
    } finally {
      process.kill = originalKill;
    }
  });
});

describe('listLiveSessionDescriptors — stale pruning and permission skipping', () => {
  test('returns an empty list when the sessions directory is missing', async () => {
    const repositoryRoot = await root();
    await expect(listLiveSessionDescriptors(repositoryRoot)).resolves.toEqual([]);
  });

  test('returns one entry per readable, live descriptor', async () => {
    const repositoryRoot = await root();
    const first = descriptorFor({ sessionId: 'session_dddddddddddddddddddddddddddddddd' });
    const second = descriptorFor({ sessionId: 'session_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' });
    await writeSessionDescriptor(repositoryRoot, first);
    await writeSessionDescriptor(repositoryRoot, second);

    const results = await listLiveSessionDescriptors(repositoryRoot);
    expect(results.map((entry) => entry.descriptor.sessionId).sort()).toEqual(
      [first.sessionId, second.sessionId].sort(),
    );
  });

  test('removes a descriptor whose pid is not alive', async () => {
    const repositoryRoot = await root();
    const stale = descriptorFor({ sessionId: 'session_ffffffffffffffffffffffffffffffff', pid: 999_999_999 });
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, stale);

    const results = await listLiveSessionDescriptors(repositoryRoot);

    expect(results.map((entry) => entry.descriptor.sessionId)).not.toContain(stale.sessionId);
    await expect(fs.stat(canonicalPath)).rejects.toThrow();
  });

  test('skips, without removing, a descriptor refused by the permission gate', async () => {
    if (process.platform === 'win32') return;
    const repositoryRoot = await root();
    const refused = descriptorFor({ sessionId: 'session_11111111111111111111111111111111' });
    const canonicalPath = await writeSessionDescriptor(repositoryRoot, refused);
    await fs.chmod(canonicalPath, 0o644);

    const results = await listLiveSessionDescriptors(repositoryRoot);

    expect(results.map((entry) => entry.descriptor.sessionId)).not.toContain(refused.sessionId);
    await expect(fs.stat(canonicalPath)).resolves.toBeDefined();
  });
});
