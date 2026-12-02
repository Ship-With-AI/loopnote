import { createAgentConversationClient, type AgentConversationClient } from './agent-conversation-client.js';
import {
  resolveConversationSession,
  type ResolveConversationSessionInput,
  type ResolveConversationSessionResult,
} from './session-discovery.js';
import { writeStdout } from './stdout-writer.js';

const DEFAULT_TIMEOUT_SECONDS = 90;
const MIN_TIMEOUT_SECONDS = 1;
const MAX_TIMEOUT_SECONDS = 600;

export type RunWaitCommandInput = Readonly<{
  readonly cwd: string;
  readonly session?: string;
  readonly after?: string;
  readonly timeout?: string;
}>;

export type RunWaitCommandDependencies = Readonly<{
  readonly output?: (message: string) => void;
  readonly stdout?: (bytes: Uint8Array) => Promise<void>;
  readonly setExitStatus?: (status: number) => void;
  readonly resolveSession?: (input: ResolveConversationSessionInput) => Promise<ResolveConversationSessionResult>;
  readonly client?: AgentConversationClient;
}>;

// Returns `undefined` for anything outside 1-600 seconds, including a non-integer or
// non-numeric string, so the caller can reject before any network work (D-01).
function parseTimeoutSeconds(raw: string | undefined): number | undefined {
  if (raw === undefined) return DEFAULT_TIMEOUT_SECONDS;
  if (!/^\d+$/u.test(raw)) return undefined;
  const value = Number(raw);
  return value >= MIN_TIMEOUT_SECONDS && value <= MAX_TIMEOUT_SECONDS ? value : undefined;
}

/**
 * The `wait` subcommand action: resolves the session through Phase 27's resolver, validates its
 * arguments before any network work, and on success writes exactly one JSON object through the
 * shared stdout writer and sets exit status 0. Diagnostics go through the injected `output` port
 * (stderr by default), never stdout (D-02). The full exit-status matrix for failures is plan 04's
 * task; this guarantees only that the success path writes one object and that argument
 * validation happens before the request.
 */
export async function runWaitCommand(
  input: RunWaitCommandInput,
  dependencies: RunWaitCommandDependencies = {},
): Promise<void> {
  const output = dependencies.output ?? ((message: string) => console.error(message));
  const stdout = dependencies.stdout ?? writeStdout;
  const setExitStatus = dependencies.setExitStatus ?? ((status: number) => {
    process.exitCode = status;
  });
  const resolveSession = dependencies.resolveSession ?? resolveConversationSession;

  const timeoutSeconds = parseTimeoutSeconds(input.timeout);
  if (timeoutSeconds === undefined) {
    output(`--timeout must be an integer between ${MIN_TIMEOUT_SECONDS} and ${MAX_TIMEOUT_SECONDS}.`);
    setExitStatus(1);
    return;
  }

  const resolved = await resolveSession({ cwd: input.cwd, sessionId: input.session });
  if (resolved.kind === 'none') {
    output('No live session found. Launch a review session first, or pass --session <id>.');
    setExitStatus(1);
    return;
  }
  if (resolved.kind === 'ambiguous') {
    const ids = resolved.sessions.map((session) => session.sessionId).join(', ');
    output(`Multiple live sessions found; pass --session <id> to choose one: ${ids}`);
    setExitStatus(1);
    return;
  }

  const client = dependencies.client ?? createAgentConversationClient(resolved.descriptor);
  try {
    const response = await client.wait({
      ...(input.after === undefined ? {} : { after: input.after }),
      timeoutSeconds,
    });
    await stdout(new TextEncoder().encode(`${JSON.stringify(response)}\n`));
    setExitStatus(0);
  } catch (error) {
    output(error instanceof Error ? error.message : 'The wait request failed.');
    setExitStatus(1);
  }
}
