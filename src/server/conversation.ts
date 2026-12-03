import {
  AgentReplyResultSchema,
  AgentWaitResponseSchema,
  type AgentReplyResult,
  type AgentWaitResponse,
  type ConversationEvent,
  type ConversationThread,
} from '../contracts/api.js';
import type { ReplyAuthor, ReviewDraftV1 } from '../contracts/draft.js';
import type { DraftStore, DraftStoreMutation } from './draft-store.js';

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

export type ReplyInput = Readonly<{
  readonly commentId: string;
  readonly replyId: string;
  readonly body: string;
}>;

export type ConversationCoordinator = Readonly<{
  recordAccepted: (input: RecordAcceptedInput) => void;
  recordReset: (draft: ReviewDraftV1) => void;
  wait: (input: WaitInput) => Promise<AgentWaitResponse | undefined>;
  reply: (input: ReplyInput) => Promise<AgentReplyResult>;
  endAllWaiters: () => Promise<void>;
}>;

export type CreateConversationCoordinatorOptions = Readonly<{
  readonly draftStore: DraftStore;
  readonly hydrateThreads: HydrateThreadsPort;
  readonly isTerminal: () => boolean;
}>;

// D-13: at most 50 events per response, and a fixed byte budget over the serialised response —
// whichever bound ends the batch first. The count bound alone is not enough: D-06 requires the
// whole thread in every event, and a thread may legally carry 500 replies of 100 000 characters
// each, so fifty events on one churning thread can reach hundreds of megabytes even with one
// thread payload per response. The byte budget mirrors MAX_INLINE_TEXT_BYTES's order of
// magnitude for a single frozen blob.
const MAX_EVENTS_PER_RESPONSE = 50;
const MAX_RESPONSE_BYTES = 1_048_576;


// Pattern 5 (28-RESEARCH.md): a bounded CAS retry seeded from the conflict's own
// `actualRevision` — never a fresh read, and never a second `runSerialized` call nested
// inside `draftStore.mutate`'s own critical section (Pitfall 5). Five attempts with a
// jittered backoff before the later attempts (0, 0, 10, 20, 40 ms, ±50%) converges fast
// when a conflict means "one browser mutation landed first" and never hangs when it
// doesn't (Pitfall 6): the fifth conflict in a row — not a sixth — is reported as a
// distinct exhaustion result, never retried further.
const MAX_REPLY_ATTEMPTS = 5;

function replyBackoffDelayMs(attempt: number): number {
  if (attempt <= 2) return 0;
  const base = 10 * 2 ** (attempt - 3);
  return base * (0.5 + Math.random());
}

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
  let log: LogEntry[] = [];
  const waiters = new Set<Waiter>();
  let revision = 0;
  let ended = false;

  // Builds at most one response for a non-empty entry slice: hydrates every distinct thread the
  // first `MAX_EVENTS_PER_RESPONSE` entries name in one call (D-06's one-thread-per-response
  // rule), then appends events one at a time, stopping — but always after at least one — the
  // moment the next addition would push the serialised response past the byte budget. A batch
  // bound by either count or bytes answers with the last delivered event's revision and `more:
  // true`; an untruncated batch answers with the full synchronous snapshot revision, since an
  // accepted mutation that produced no event can have advanced the revision past the last event
  // delivered (D-03, D-13).
  async function render(
    snapshotRevision: number,
    entries: readonly LogEntry[],
  ): Promise<AgentWaitResponse> {
    const capped = entries.slice(0, MAX_EVENTS_PER_RESPONSE);
    const distinctIds = [...new Set(capped.map((entry) => entry.threadId))];
    const hydrated = await options.hydrateThreads(distinctIds);

    let events: ConversationEvent[] = [];
    let threads: Record<string, ConversationThread> = {};
    let byteTruncated = false;
    let processedThrough = snapshotRevision;

    for (const entry of capped) {
      const thread = hydrated.get(entry.threadId);
      if (thread === undefined) {
        // The comment no longer exists (deleted since the event was logged): drop it, never
        // redeliver it, and still advance the resumption point past it.
        processedThrough = entry.revision;
        continue;
      }
      const nextEvent: ConversationEvent = { kind: entry.kind, cursor: entry.revision, threadId: entry.threadId };
      const nextEvents = [...events, nextEvent];
      const hasThread = entry.threadId in threads;
      const nextThreads = hasThread ? threads : { ...threads, [entry.threadId]: thread };
      if (events.length > 0) {
        const size = Buffer.byteLength(
          JSON.stringify({ status: 'events', cursor: entry.revision, events: nextEvents, threads: nextThreads }),
          'utf8',
        );
        if (size > MAX_RESPONSE_BYTES) {
          byteTruncated = true;
          break;
        }
      }
      events = nextEvents;
      threads = nextThreads;
      processedThrough = entry.revision;
    }

    const truncated = byteTruncated || entries.length > capped.length;
    return AgentWaitResponseSchema.parse({
      status: 'events',
      cursor: truncated ? processedThrough : snapshotRevision,
      events,
      threads,
      ...(truncated ? { more: true } : {}),
    });
  }

  function recordAccepted(input: RecordAcceptedInput): void {
    if (ended) return;
    const kind = deriveEventKind(input.mutationType, input.replyAuthor);
    revision = input.draft.revision;
    const advanced = input.draft.revision > input.appliedAgainstRevision;
    if (kind !== undefined && input.commentId !== undefined && advanced) {
      log.push({ revision, kind, threadId: input.commentId });
    }
    for (const waiter of waiters) {
      if (waiter.cursor < revision) waiter.resolve('events');
    }
  }

  // D-11: check the terminal flag synchronously before any I/O. D-08: load the current
  // revision once, then retry `draftStore.mutate` itself on conflict — never a second
  // `runSerialized` call, which would deadlock against the one already in flight (Pitfall
  // 5). D-17: a reply accepted in the one-microtask window around the drain still reports
  // `ended` to the caller once the terminal flag is set, even though the draft write (and
  // this function's own `recordAccepted` call) already happened — the write is harmless by
  // construction (28-RESEARCH.md Pattern 8): either a later Finish retry sees the changed
  // draft, or the export was already canonicalized and nobody reopens it.
  async function reply(input: ReplyInput): Promise<AgentReplyResult> {
    if (ended || options.isTerminal()) {
      return AgentReplyResultSchema.parse({ status: 'ended' });
    }

    const load = await options.draftStore.loadState();
    if (load.kind !== 'current' && load.kind !== 'missing') {
      return AgentReplyResultSchema.parse({ status: 'readOnly' });
    }
    let expectedRevision = load.kind === 'current' ? load.draft.revision : 0;
    const mutation: DraftStoreMutation = {
      type: 'addReply',
      commentId: input.commentId,
      replyId: input.replyId,
      body: input.body,
    };

    for (let attempt = 1; attempt <= MAX_REPLY_ATTEMPTS; attempt += 1) {
      const delayMs = replyBackoffDelayMs(attempt);
      if (delayMs > 0) {
        const delay = Promise.withResolvers<void>();
        setTimeout(delay.resolve, delayMs);
        await delay.promise;
      }
      const result = await options.draftStore.mutate({ expectedRevision, mutation, replyAuthor: 'agent' });

      if (result.kind === 'accepted') {
        recordAccepted({
          mutationType: 'addReply',
          replyAuthor: 'agent',
          appliedAgainstRevision: expectedRevision,
          draft: result.draft,
          commentId: input.commentId,
        });
      }

      if (ended || options.isTerminal()) {
        return AgentReplyResultSchema.parse({ status: 'ended' });
      }

      if (result.kind === 'revisionConflict') {
        expectedRevision = result.actualRevision;
        continue;
      }

      if (result.kind === 'accepted') {
        const hydrated = await options.hydrateThreads([input.commentId]);
        const thread = hydrated.get(input.commentId);
        return thread === undefined
          ? AgentReplyResultSchema.parse({ status: 'invalidTarget' })
          : AgentReplyResultSchema.parse({ status: 'accepted', replyId: input.replyId, threadState: thread });
      }

      return AgentReplyResultSchema.parse({ status: result.kind });
    }

    return AgentReplyResultSchema.parse({ status: 'conflictExhausted' });
  }

  // A draft recovery restarts the revision counter at zero (D-03): without this, a feed whose
  // observed revision was already past zero would never see another advance and `wait` would
  // answer idle for the rest of the session. Clearing the log and re-seeding the observed
  // revision from the recovered draft, then waking every current waiter so it re-snapshots
  // against the new, smaller revision line, is what keeps the feed alive across a reset.
  function recordReset(draft: ReviewDraftV1): void {
    if (ended) return;
    log = [];
    revision = draft.revision;
    for (const waiter of waiters) waiter.resolve('events');
  }

  async function wait(input: WaitInput): Promise<AgentWaitResponse | undefined> {
    const suppliedCursor = input.after ?? 0;
    if (ended || options.isTerminal()) {
      return AgentWaitResponseSchema.parse({ status: 'ended', cursor: suppliedCursor });
    }

    // A cursor ahead of the observed revision can only mean the caller is holding a pre-reset
    // value against a feed whose revision counter just restarted lower: treat it as the start of
    // the (post-reset) session rather than as a value no future entry could ever exceed, or the
    // agent would see silence for the rest of the session (D-03).
    const cursor = suppliedCursor > revision ? 0 : suppliedCursor;

    const initial = { revision, entries: log.filter((entry) => entry.revision > cursor) };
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
        return AgentWaitResponseSchema.parse({ status: 'ended', cursor: suppliedCursor });
      }
      const after = { revision, entries: log.filter((entry) => entry.revision > cursor) };
      return after.entries.length > 0
        ? render(after.revision, after.entries)
        : AgentWaitResponseSchema.parse({ status: 'idle', cursor: suppliedCursor });
    } finally {
      clearTimeout(timer);
      waiters.delete(waiter);
      input.signal?.removeEventListener('abort', onAbort);
    }
  }

  // Resolves every in-flight waiter with `ended`, flips the terminal flag so both `wait` entry
  // points answer `ended` immediately from then on, and awaits each waiter's response-flushed
  // promise before returning — without that await, this resolves a few milliseconds before the
  // bytes reach the socket, and a shutdown funnel racing this call's return would tear the
  // connection down before the client ever sees the `ended` body (D-17, Pitfall 7).
  async function endAllWaiters(): Promise<void> {
    ended = true;
    const pending = [...waiters];
    waiters.clear();
    for (const waiter of pending) waiter.resolve('ended');
    await Promise.all(pending.map((waiter) => waiter.settled));
  }

  return Object.freeze({ recordAccepted, recordReset, wait, reply, endAllWaiters });
}
