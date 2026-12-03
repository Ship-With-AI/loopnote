import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';

import { createAgentConversationClient, type AgentConversationClient } from './agent-conversation-client.js';
import {
  resolveConversationSession,
  type ResolveConversationSessionInput,
  type ResolveConversationSessionResult,
  type SessionSummary,
} from './session-discovery.js';
import { writeStdout } from './stdout-writer.js';
import { CommentBodySchema } from '../contracts/draft.js';
import { MAX_AGENT_REQUEST_BYTES } from '../contracts/request.js';
import type { AgentReplyResult } from '../contracts/api.js';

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

// PROTO-05/D-02: renders exactly Phase 27's resolver summary fields — id, mode, start time and
// pid, never a token or a port (the summary type itself excludes them) — so a skill failing on
// this exit-2 diagnostic can still tell the live sessions apart without reaching for the
// descriptor.
function describeAmbiguousSessions(sessions: readonly SessionSummary[]): string {
  const list = sessions
    .map((session) => `${session.sessionId} (mode: ${session.mode}, started: ${session.startedAt}, pid: ${session.pid})`)
    .join('; ');
  return `Multiple live sessions found; pass --session <id> to choose one: ${list}`;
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
    setExitStatus(2);
    return;
  }

  const resolved = await resolveSession({ cwd: input.cwd, sessionId: input.session });
  if (resolved.kind === 'none') {
    output('No live session found. Launch a review session first, or pass --session <id>.');
    setExitStatus(2);
    return;
  }
  if (resolved.kind === 'ambiguous') {
    output(describeAmbiguousSessions(resolved.sessions));
    setExitStatus(2);
    return;
  }

  const client = dependencies.client ?? createAgentConversationClient(resolved.descriptor);
  try {
    const response = await client.wait({
      ...(input.after === undefined ? {} : { after: input.after }),
      timeoutSeconds,
    });
    await stdout(new TextEncoder().encode(`${JSON.stringify(response)}\n`));
    setExitStatus(response.status === 'ended' ? 3 : 0);
  } catch (error) {
    output(error instanceof Error ? error.message : 'The wait request failed.');
    setExitStatus(1);
  }
}

export type RunReplyCommandInput = Readonly<{
  readonly cwd: string;
  readonly thread: string;
  readonly session?: string;
  readonly bodyFile?: string;
}>;

export type RunReplyCommandDependencies = Readonly<{
  readonly output?: (message: string) => void;
  readonly stdout?: (bytes: Uint8Array) => Promise<void>;
  readonly setExitStatus?: (status: number) => void;
  readonly resolveSession?: (input: ResolveConversationSessionInput) => Promise<ResolveConversationSessionResult>;
  readonly client?: AgentConversationClient;
  readonly stdin?: AsyncIterable<Uint8Array>;
  readonly mintReplyId?: () => string;
}>;

class ReplyBodyReadError extends Error {
  constructor(readonly reason: 'oversize' | 'invalid-utf8') {
    super(reason === 'oversize' ? 'The reply body exceeds the maximum size.' : 'The reply body is not valid UTF-8.');
  }
}

// Mirrors `readAgentReviewRequest`'s bounded accumulate-then-decode shape (D-07): a byte cap
// during accumulation so a body can never grow the buffer unbounded, and a fatal UTF-8 decoder
// so an invalid body is rejected before any request is made.
async function readBoundedUtf8(input: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of input) {
    byteLength += chunk.byteLength;
    if (byteLength > MAX_AGENT_REQUEST_BYTES) {
      throw new ReplyBodyReadError('oversize');
    }
    chunks.push(Buffer.from(chunk));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, byteLength));
  } catch {
    throw new ReplyBodyReadError('invalid-utf8');
  }
}

/**
 * The `reply` subcommand action: reads the answer from `--body-file` or standard input (never a
 * command-line argument, D-07), validates it locally against the existing comment-body bound
 * before any network work, mints the reply id once and resends that same id on a transport
 * failure so Phase 26's duplicate-id short-circuit absorbs the duplicate, then maps the result
 * to D-02's exit statuses — accepted 0, ended 3, an unknown thread or an invalid body 2 with
 * nothing on stdout, anything else 1.
 */
export async function runReplyCommand(
  input: RunReplyCommandInput,
  dependencies: RunReplyCommandDependencies = {},
): Promise<void> {
  const output = dependencies.output ?? ((message: string) => console.error(message));
  const stdout = dependencies.stdout ?? writeStdout;
  const setExitStatus = dependencies.setExitStatus ?? ((status: number) => {
    process.exitCode = status;
  });
  const resolveSession = dependencies.resolveSession ?? resolveConversationSession;
  const mintReplyId = dependencies.mintReplyId ?? (() => `reply_${randomUUID()}`);

  let raw: string;
  try {
    const source = input.bodyFile === undefined ? (dependencies.stdin ?? process.stdin) : createReadStream(input.bodyFile);
    raw = await readBoundedUtf8(source);
  } catch (error) {
    output(error instanceof Error ? error.message : 'The reply body could not be read.');
    setExitStatus(2);
    return;
  }

  const body = CommentBodySchema.safeParse(raw);
  if (!body.success) {
    output('The reply body must be non-blank and at most 100,000 characters.');
    setExitStatus(2);
    return;
  }

  const resolved = await resolveSession({ cwd: input.cwd, sessionId: input.session });
  if (resolved.kind === 'none') {
    output('No live session found. Launch a review session first, or pass --session <id>.');
    setExitStatus(2);
    return;
  }
  if (resolved.kind === 'ambiguous') {
    output(describeAmbiguousSessions(resolved.sessions));
    setExitStatus(2);
    return;
  }

  const replyId = mintReplyId();
  const client = dependencies.client ?? createAgentConversationClient(resolved.descriptor);
  const request = { commentId: input.thread, replyId, body: body.data };

  let response: AgentReplyResult;
  try {
    response = await client.reply(request);
  } catch {
    try {
      response = await client.reply(request);
    } catch (error) {
      output(error instanceof Error ? error.message : 'The reply request failed.');
      setExitStatus(1);
      return;
    }
  }

  if (response.status === 'accepted' || response.status === 'ended') {
    await stdout(new TextEncoder().encode(`${JSON.stringify(response)}\n`));
    setExitStatus(response.status === 'accepted' ? 0 : 3);
    return;
  }
  if (response.status === 'invalidTarget') {
    output('The thread does not exist.');
    setExitStatus(2);
    return;
  }
  output('The reply could not be accepted.');
  setExitStatus(1);
}
