import { randomUUID } from 'node:crypto';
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
  open: async (path, mode) => {
    const handle = await fs.open(path, 'wx', mode);
    return {
      writeFile: async (bytes) => handle.writeFile(bytes),
      sync: async () => handle.sync(),
      close: async () => handle.close(),
    };
  },
  link: async (existingPath, newPath) => fs.link(existingPath, newPath),
  unlink: async (path) => fs.unlink(path),
  syncDirectory: async (path) => {
    const directory = await fs.open(path, 'r');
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

/**
 * Writes a session descriptor atomically: a 0700 sessions directory, a 0600 file, and a
 * no-clobber publish via `link()` rather than `rename()` so a second launch can never silently
 * overwrite a live session's agent token (D-06). Rejects with `SessionDescriptorError` if a
 * descriptor for this `sessionId` already exists, leaving the existing file untouched.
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
    await fileSystem.mkdir(sessionsDirectory, 0o700);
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
  } catch (error) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    throw error instanceof SessionDescriptorError
      ? error
      : new SessionDescriptorError('Session descriptor persistence failed.');
  } finally {
    await fileSystem.unlink(temporaryPath).catch(() => undefined);
  }
}

// D-07, chosen as "no group/other bits" rather than exact equality with 0600/0700 so a
// stricter-than-usual umask cannot make a session refuse its own descriptor
// (27-RESEARCH.md Open Question 3).
function hasNoGroupOrOtherBits(mode: number): boolean {
  return (mode & 0o077) === 0;
}

function ownedByCurrentUser(uid: number): boolean {
  return typeof process.getuid !== 'function' || process.getuid() === uid;
}

// Scoped to the sessions directory only — never the `.loopnote/` root, which the draft store
// creates with no explicit mode and is 0755 in most real repositories. Gating the root would
// refuse nearly every session (27-RESEARCH.md Pitfall 6).
async function sessionsDirectoryIsTrusted(sessionsDirectory: string): Promise<boolean> {
  try {
    const info = await fs.lstat(sessionsDirectory);
    return info.isDirectory() && !info.isSymbolicLink() && hasNoGroupOrOtherBits(info.mode) && ownedByCurrentUser(info.uid);
  } catch {
    return false;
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
