import {
  AgentWaitResponseSchema,
  type AgentWaitResponse,
  type ConversationThread,
} from '../contracts/api.js';
import type { ReplyAuthor, ReviewDraftV1 } from '../contracts/draft.js';
import type { DraftStoreMutation } from './draft-store.js';

export type ConversationEventKind = 'comment' | 'reply' | 'resolved' | 'reopened';

type LogEntry = Readonly<{
  readonly revision: number;
  readonly kind: ConversationEventKind;
  readonly threadId: string;
}>;

type WaitOutcome = 'events' | 'idle' | 'ended' | 'aborted';

type Waiter = Readonly<{
  readonly cursor: number;
  readonly resolve: (outcome: WaitOutcome) => void;
  readonly settled: Promise<void>;
}>;

export type HydrateThreadsPort = (
  commentIds: readonly string[],
) => Promise<ReadonlyMap<string, ConversationThread>>;

export type RecordAcceptedInput = Readonly<{
  readonly mutationType: DraftStoreMutation['type'];
  readonly replyAuthor: ReplyAuthor | undefined;
  readonly appliedAgainstRevision: number;
  readonly draft: ReviewDraftV1;
  readonly commentId: string | undefined;
}>;

export type WaitInput = Readonly<{
  readonly after?: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly settled?: Promise<void>;
}>;

export type ConversationCoordinator = Readonly<{
  recordAccepted: (input: RecordAcceptedInput) => void;
  wait: (input: WaitInput) => Promise<AgentWaitResponse | undefined>;
}>;

export type CreateConversationCoordinatorOptions = Readonly<{
  readonly hydrateThreads: HydrateThreadsPort;
  readonly isTerminal: () => boolean;
}>;

// Pattern 3 (28-RESEARCH.md): a single total function over the accepted mutation type and
// the trusted, server-assigned reply author. An agent-authored reply derives to no kind at
// all (D-05) and a developer reply that atomically reopens a resolved thread still derives
// to 'reply' only — the mutation's own type never changes to 'reopenComment' for that case,
// so no special-casing is needed to satisfy D-15.
function deriveEventKind(
  mutationType: DraftStoreMutation['type'],
  replyAuthor: ReplyAuthor | undefined,
): ConversationEventKind | undefined {
  switch (mutationType) {
    case 'addComment':
      return 'comment';
    case 'addReply':
      return replyAuthor === 'developer' ? 'reply' : undefined;
    case 'resolveComment':
      return 'resolved';
    case 'reopenComment':
      return 'reopened';
    case 'editComment':
    case 'deleteComment':
    case 'setSummary':
      return undefined;
    default: {
      const exhaustive: never = mutationType;
      throw new Error(`Unhandled mutation type: ${String(exhaustive)}`);
    }
  }
}

export function createConversationCoordinator(
  options: CreateConversationCoordinatorOptions,
): ConversationCoordinator {
  const log: LogEntry[] = [];
  const waiters = new Set<Waiter>();
  let revision = 0;

  function computeEventsSince(cursor: number): Readonly<{ readonly revision: number; readonly entries: readonly LogEntry[] }> {
    return { revision, entries: log.filter((entry) => entry.revision > cursor) };
  }

  async function render(
    revisionAtSnapshot: number,
    entries: readonly LogEntry[],
  ): Promise<AgentWaitResponse> {
    const distinctIds = [...new Set(entries.map((entry) => entry.threadId))];
    const hydrated = await options.hydrateThreads(distinctIds);
    const threads: Record<string, ConversationThread> = {};
    for (const id of distinctIds) {
      const thread = hydrated.get(id);
      if (thread !== undefined) threads[id] = thread;
    }
    const events = entries
      .filter((entry) => hydrated.has(entry.threadId))
      .map((entry) => ({ kind: entry.kind, cursor: entry.revision, threadId: entry.threadId }));
    return AgentWaitResponseSchema.parse({
      status: 'events',
      cursor: revisionAtSnapshot,
      events,
      threads,
    });
  }

  function recordAccepted(input: RecordAcceptedInput): void {
    const kind = deriveEventKind(input.mutationType, input.replyAuthor);
    revision = input.draft.revision;
    if (kind === undefined || input.commentId === undefined) return;
    if (!(input.draft.revision > input.appliedAgainstRevision)) return;
    const entry: LogEntry = { revision, kind, threadId: input.commentId };
    log.push(entry);
    for (const waiter of waiters) {
      if (waiter.cursor < revision) waiter.resolve('events');
    }
  }

  async function wait(input: WaitInput): Promise<AgentWaitResponse | undefined> {
    const cursor = input.after ?? 0;
    if (options.isTerminal()) {
      return AgentWaitResponseSchema.parse({ status: 'ended', cursor });
    }

    const initial = computeEventsSince(cursor);
    if (initial.entries.length > 0) {
      return render(initial.revision, initial.entries);
    }

    const outcome = Promise.withResolvers<WaitOutcome>();
    const timer = setTimeout(() => outcome.resolve('idle'), input.timeoutMs);
    const onAbort = () => outcome.resolve('aborted');
    input.signal?.addEventListener('abort', onAbort, { once: true });
    const waiter: Waiter = {
      cursor,
      resolve: outcome.resolve,
      settled: input.settled ?? Promise.resolve(),
    };
    waiters.add(waiter);
    try {
      const status = await outcome.promise;
      if (status === 'aborted') return undefined;
      if (status === 'ended') {
        return AgentWaitResponseSchema.parse({ status: 'ended', cursor });
      }
      const after = computeEventsSince(cursor);
      return after.entries.length > 0
        ? render(after.revision, after.entries)
        : AgentWaitResponseSchema.parse({ status: 'idle', cursor });
    } finally {
      clearTimeout(timer);
      waiters.delete(waiter);
      input.signal?.removeEventListener('abort', onAbort);
    }
  }

  return Object.freeze({ recordAccepted, wait });
}
