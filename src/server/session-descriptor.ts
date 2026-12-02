import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { z } from 'zod';

import { RENAME_MAP } from '../domain/product-identity.js';

export const SessionDescriptorSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    sessionId: z.string().min(1),
    port: z.number().int().positive(),
    agentToken: z.string().min(1),
    pid: z.number().int().positive(),
    startedAt: z.string().datetime(),
    mode: z.enum(['revisions', 'patch', 'uncommitted', 'files']),
  })
  .readonly();

export type SessionDescriptor = z.infer<typeof SessionDescriptorSchema>;

export type LiveSessionDescriptor = Readonly<{
  readonly path: string;
  readonly descriptor: SessionDescriptor;
}>;

export class SessionDescriptorError extends Error {}

export type SessionDescriptorFileHandle = Readonly<{
  writeFile(bytes: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}>;

export type SessionDescriptorFileSystem = Readonly<{
  mkdir(path: string, mode: number): Promise<void>;
  open(path: string, mode: number): Promise<SessionDescriptorFileHandle>;
  link(existingPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
  syncDirectory(path: string): Promise<void>;
}>;

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

const nodeFileSystem: SessionDescriptorFileSystem = {
  mkdir: async (path, mode) => {
    await fs.mkdir(path, { recursive: true, mode });
  },
  // O_CREAT|O_EXCL|O_NOFOLLOW rather than the `'wx'` shortcut: the temp file must be created
  // here, so a symlink pre-planted at the temp path can never redirect the token bytes
  // (PATTERNS.md Analog 3, matching `support-store.ts`).
  open: async (path, mode) => {
    const handle = await fs.open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode,
    );
    return {
      writeFile: async (bytes) => handle.writeFile(bytes),
      sync: async () => handle.sync(),
      close: async () => handle.close(),
    };
  },
  link: async (existingPath, newPath) => fs.link(existingPath, newPath),
  unlink: async (path) => fs.unlink(path),
  // O_DIRECTORY|O_NOFOLLOW so the closing fsync fails closed when the sessions directory was
  // replaced by a symlink after the gate ran, rather than syncing the replacement.
  syncDirectory: async (path) => {
    const directory = await fs.open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  },
};

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function isUnsupportedDirectorySync(error: unknown): boolean {
  return hasCode(error, 'EINVAL') || hasCode(error, 'ENOTSUP') || hasCode(error, 'EISDIR');
}

// The sessions directory lives under the repository's managed state root alongside drafts and
// exports (D-06). `repoStateDir` already ends in a slash; the trailing slash is stripped before
// joining so the path never carries a doubled separator.
function sessionsDirectoryFor(repositoryRoot: string): string {
  return join(repositoryRoot, RENAME_MAP.repoStateDir.replace(/\/$/, ''), 'sessions');
}

type DirectoryIdentity = Readonly<{ dev: number; ino: number }>;

// D-07, chosen as "no group/other bits" rather than exact equality with 0600/0700 so a
// stricter-than-usual umask cannot make a session refuse its own descriptor
// (27-RESEARCH.md Open Question 3).
function hasNoGroupOrOtherBits(mode: number): boolean {
  return (mode & 0o077) === 0;
}

function ownedByCurrentUser(uid: number): boolean {
  return typeof process.getuid !== 'function' || process.getuid() === uid;
}

function sameIdentity(left: DirectoryIdentity, right: DirectoryIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

/**
 * The single definition of a trusted managed directory, shared by the writer's pre-flight gate
 * and the reader's refusal check so the two can never drift (D-06, D-07). Returns the
 * directory's identity when it is a real directory this user owns, `undefined` when it does not
 * exist yet, and throws for everything else: a symlink, a non-directory, a foreign-owned
 * directory, or an `lstat` that fails for any reason other than ENOENT.
 *
 * `ownerOnlyMode` holds for the sessions directory itself but never for the `.loopnote/` root,
 * whose mode depends on whichever code path created it first (0700 from `export-store.ts`, the
 * ambient umask from `draft-store.ts`, 0700 from this module's own recursive `mkdir`); gating
 * the root's mode would refuse sessions in ordinary repositories (27-RESEARCH.md Pitfall 6).
 * The root is still required to be a real, owner-matched directory, because a symlink there
 * redirects every path beneath it.
 */
async function inspectManagedDirectory(
  path: string,
  ownerOnlyMode: boolean,
): Promise<DirectoryIdentity | undefined> {
  let info: Stats;
  try {
    info = await fs.lstat(path);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return undefined;
    }
    throw new SessionDescriptorError('Session descriptor directory could not be inspected.');
  }
  if (
    !info.isDirectory()
    || info.isSymbolicLink()
    || !ownedByCurrentUser(info.uid)
    || (ownerOnlyMode && !hasNoGroupOrOtherBits(info.mode))
  ) {
    throw new SessionDescriptorError('Session descriptor directory is not a trusted directory.');
  }
  return Object.freeze({ dev: info.dev, ino: info.ino });
}

// Reader side of that gate: a refusal, and a directory that is not there at all, both mean "no
// session here" rather than an error (D-07).
async function sessionsDirectoryIsTrusted(sessionsDirectory: string): Promise<boolean> {
  try {
    return (await inspectManagedDirectory(sessionsDirectory, true)) !== undefined;
  } catch {
    return false;
  }
}

// The strongest confirmation Node offers without `openat`: open the sessions directory itself
// with O_DIRECTORY|O_NOFOLLOW and compare that handle's inode with the one the gate accepted, so
// a directory swapped after the gate is caught instead of written through. A platform that
// cannot hand out a directory handle at all reports the same EINVAL/ENOTSUP/EISDIR family the
// directory fsync tolerates; there the `lstat` gate stands alone.
async function confirmDirectoryIdentity(path: string, expected: DirectoryIdentity): Promise<void> {
  let directory: fs.FileHandle;
  try {
    directory = await fs.open(
      path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
  } catch (error) {
    if (isUnsupportedDirectorySync(error)) {
      return;
    }
    throw new SessionDescriptorError('Session descriptor directory could not be confirmed.');
  }
  try {
    const info = await directory.stat();
    if (!sameIdentity({ dev: info.dev, ino: info.ino }, expected)) {
      throw new SessionDescriptorError('Session descriptor directory changed while being created.');
    }
  } finally {
    await directory.close().catch(() => undefined);
  }
}

/**
 * Creates the sessions directory only when every managed component leading to it is a real,
 * owner-matched directory, then proves the directory that now exists is the one that was gated
 * (CR-01). `mkdir(…, { recursive: true })` resolves an existing path with `stat`, so without
 * this gate a symlink pre-planted at `.loopnote/` or `.loopnote/sessions/` would make the
 * descriptor — agent token included — land in the attacker's directory.
 *
 * Residual risk: Node exposes no `openat`, so the temp-file create, `link()` and directory fsync
 * that follow still resolve the sessions directory by path. The identity re-check here plus
 * `O_NOFOLLOW` on the temp file and the fsync handle narrow the window to the gap between those
 * syscalls; only a `*at()`-based API could close it entirely.
 */
async function createTrustedSessionsDirectory(
  sessionsDirectory: string,
  fileSystem: SessionDescriptorFileSystem,
): Promise<void> {
  const stateRoot = dirname(sessionsDirectory);
  const rootBefore = await inspectManagedDirectory(stateRoot, false);
  const sessionsBefore = await inspectManagedDirectory(sessionsDirectory, true);

  await fileSystem.mkdir(sessionsDirectory, 0o700);

  const rootAfter = await inspectManagedDirectory(stateRoot, false);
  const sessionsAfter = await inspectManagedDirectory(sessionsDirectory, true);
  if (rootAfter === undefined || sessionsAfter === undefined) {
    throw new SessionDescriptorError('Session descriptor directory vanished while being created.');
  }
  if (
    (rootBefore !== undefined && !sameIdentity(rootBefore, rootAfter))
    || (sessionsBefore !== undefined && !sameIdentity(sessionsBefore, sessionsAfter))
  ) {
    throw new SessionDescriptorError('Session descriptor directory changed while being created.');
  }

  await confirmDirectoryIdentity(sessionsDirectory, sessionsAfter);
}

/**
 * Writes a session descriptor atomically: a gated, owner-private 0700 sessions directory, a 0600
 * file opened with O_EXCL|O_NOFOLLOW, and a no-clobber publish via `link()` rather than
 * `rename()` so a second launch can never silently overwrite a live session's agent token
 * (D-06). Rejects with `SessionDescriptorError` — never with a message carrying descriptor
 * bytes — if the sessions directory is untrusted or a descriptor for this `sessionId` already
 * exists, leaving any existing file untouched.
 */
export async function writeSessionDescriptor(
  repositoryRoot: string,
  descriptor: SessionDescriptor,
  fileSystem: SessionDescriptorFileSystem = nodeFileSystem,
): Promise<string> {
  const parsed = SessionDescriptorSchema.parse(descriptor);
  const sessionsDirectory = sessionsDirectoryFor(repositoryRoot);
  const canonicalPath = join(sessionsDirectory, `${parsed.sessionId}.json`);
  const temporaryPath = join(sessionsDirectory, `.${parsed.sessionId}.${randomUUID()}.tmp`);
  const bytes = Buffer.from(`${JSON.stringify(parsed)}\n`, 'utf8');
  let handle: SessionDescriptorFileHandle | undefined;

  try {
    await createTrustedSessionsDirectory(sessionsDirectory, fileSystem);

    // Cleanup is scoped inside the gate: a refused directory is never created in, written to,
    // or unlinked from.
    try {
      handle = await fileSystem.open(temporaryPath, 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;

      try {
        await fileSystem.link(temporaryPath, canonicalPath);
      } catch (error) {
        throw hasCode(error, 'EEXIST')
          ? new SessionDescriptorError('A descriptor for this session already exists.')
          : error;
      }

      try {
        await fileSystem.syncDirectory(sessionsDirectory);
      } catch (error) {
        if (!isUnsupportedDirectorySync(error)) {
          throw error;
        }
      }

      return canonicalPath;
    } finally {
      await fileSystem.unlink(temporaryPath).catch(() => undefined);
    }
  } catch (error) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    throw error instanceof SessionDescriptorError
      ? error
      : new SessionDescriptorError('Session descriptor persistence failed.');
  }
}

/**
 * Reads and validates a descriptor, failing closed and silent on any refusal — a refused
 * descriptor is "no session here", never a throw and never a log line (D-07).
 */
export async function readSessionDescriptor(path: string): Promise<SessionDescriptor | undefined> {
  try {
    if (!(await sessionsDirectoryIsTrusted(dirname(path)))) {
      return undefined;
    }
    const info = await fs.lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) {
      return undefined;
    }
    if (!hasNoGroupOrOtherBits(info.mode) || !ownedByCurrentUser(info.uid)) {
      return undefined;
    }
    const text = strictUtf8.decode(await fs.readFile(path));
    const result = SessionDescriptorSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

/** Idempotent: a missing file is success, never a throw (D-08). */
export async function removeSessionDescriptor(path: string): Promise<void> {
  try {
    await fs.unlink(path);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) {
      throw error;
    }
  }
}

/**
 * True for a live process, false only when the probe reports no-such-process. A permission
 * error means the process exists and belongs to another user — it must never be read as dead,
 * or a live foreign session would be pruned (D-08).
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !hasCode(error, 'ESRCH');
  }
}

/**
 * Candidate descriptors filtered by the permission/owner gate and a pid liveness probe before
 * any resolution decision (D-08, D-11). Descriptors refused by the permission gate are skipped,
 * never removed — they may belong to another user. A missing sessions directory is "no
 * sessions", not an error.
 */
export async function listLiveSessionDescriptors(repositoryRoot: string): Promise<readonly LiveSessionDescriptor[]> {
  const sessionsDirectory = sessionsDirectoryFor(repositoryRoot);
  let names: string[];
  try {
    names = await fs.readdir(sessionsDirectory);
  } catch {
    return [];
  }

  const results: LiveSessionDescriptor[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const path = join(sessionsDirectory, name);
    const descriptor = await readSessionDescriptor(path);
    if (descriptor === undefined) continue;
    if (!isProcessAlive(descriptor.pid)) {
      await removeSessionDescriptor(path);
      continue;
    }
    results.push({ path, descriptor });
  }
  return results;
}
