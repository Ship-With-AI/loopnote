import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';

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
