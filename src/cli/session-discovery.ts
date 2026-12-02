import { createGitRunner } from '../git/runner.js';
import { discoverGitRepository } from '../git/repository.js';
import { RENAME_MAP } from '../domain/product-identity.js';
import {
  listLiveSessionDescriptors,
  type LiveSessionDescriptor,
  type SessionDescriptor,
} from '../server/session-descriptor.js';

export type SessionSummary = Readonly<{
  readonly sessionId: string;
  readonly mode: SessionDescriptor['mode'];
  readonly startedAt: string;
  readonly pid: number;
}>;

export type ResolveConversationSessionInput = Readonly<{
  readonly cwd: string;
  readonly sessionId?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal;
}>;

export type ResolveConversationSessionResult =
  | Readonly<{ readonly kind: 'resolved'; readonly path: string; readonly descriptor: SessionDescriptor }>
  | Readonly<{ readonly kind: 'none' }>
  | Readonly<{ readonly kind: 'ambiguous'; readonly sessions: readonly SessionSummary[] }>;

// The ambiguity summary carries only id, mode, start time and pid — never the agent token or the
// port, so a terminal rendering this list (Phase 28) can never leak the capability secret (D-05).
function summarize(entry: LiveSessionDescriptor): SessionSummary {
  return {
    sessionId: entry.descriptor.sessionId,
    mode: entry.descriptor.mode,
    startedAt: entry.descriptor.startedAt,
    pid: entry.descriptor.pid,
  };
}

/**
 * Turns a working directory plus an optional explicit selector into exactly one live session, an
 * explicit "none", or an explicit "ambiguous" listing (D-11). The repository root is resolved
 * with the same `discoverGitRepository` authority `run.ts` uses, so a nested subdirectory cwd and
 * a linked worktree both find the session written at their own worktree's root (D-12).
 */
export async function resolveConversationSession(
  input: ResolveConversationSessionInput,
): Promise<ResolveConversationSessionResult> {
  const env = input.env ?? process.env;
  const runner = createGitRunner();
  const repository = await discoverGitRepository(input.cwd, runner, input.signal);
  const candidates = await listLiveSessionDescriptors(repository.root);

  const explicitId = input.sessionId ?? env[`${RENAME_MAP.envPrefix}SESSION`];
  if (explicitId !== undefined) {
    const match = candidates.find((entry) => entry.descriptor.sessionId === explicitId);
    return match === undefined
      ? { kind: 'none' }
      : { kind: 'resolved', path: match.path, descriptor: match.descriptor };
  }

  if (candidates.length === 0) {
    return { kind: 'none' };
  }
  if (candidates.length === 1) {
    const [only] = candidates;
    return { kind: 'resolved', path: only!.path, descriptor: only!.descriptor };
  }
  return { kind: 'ambiguous', sessions: candidates.map(summarize) };
}
