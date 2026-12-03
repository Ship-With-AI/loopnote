import {
  AgentReplyResultSchema,
  AgentWaitResponseSchema,
  ConversationLivenessSchema,
  type AgentReplyResult,
  type AgentWaitResponse,
  type ConversationEvent,
  type ConversationLiveness,
  type ConversationThread,
} from '../contracts/api.js';
import type { ReplyAuthor, ReviewDraftV1 } from '../contracts/draft.js';
import type { DraftStore, DraftStoreMutation } from './draft-store.js';

export type ConversationEventKind = 'comment' | 'reply' | 'resolved' | 'reopened';

type LogEntry = Readonly<{
  readonly revision: number;
  readonly kind: ConversationEventKind;
  readonly threadId: string;
  // D-03/T-30-02: the comment id for a 'comment' event, the reply id for a 'reply' event.
  // 'resolved'/'reopened' events carry the thread id here too, but they are never messages
  // and `deliveryProjection()` never reads this field for them.
  readonly messageId: string;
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
  readonly replyId?: string;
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

// D-03/T-30-02: only message ids and the last-checked stamp ever cross this boundary — never
// the acknowledged cursor they were compared against inside the coordinator.
export type ConversationDeliveryProjection = Readonly<{
  readonly lastCheckedAt: string | null;
  readonly receivedMessageIds: ReadonlySet<string>;
}>;

export type ConversationCoordinator = Readonly<{
  recordAccepted: (input: RecordAcceptedInput) => void;
  recordReset: (draft: ReviewDraftV1) => void;
  wait: (input: WaitInput) => Promise<AgentWaitResponse | undefined>;
  reply: (input: ReplyInput) => Promise<AgentReplyResult>;
  endAllWaiters: () => Promise<void>;
  liveness: () => Promise<ConversationLiveness>;
  deliveryProjection: () => ConversationDeliveryProjection;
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

// T-28-23: at most four waits held open at once per session. The agent token authorises the
// `wait` route but says nothing about how much of the one shared process a holder may pin:
// every held wait costs a timer, an abort listener and an inbound socket for up to 600 s, and
// this same process also serves the developer's browser. Four is above anything the protocol
// itself needs (the CLI holds exactly one at a time) and far below the point where held
// connections crowd out the browser routes. Admission past the cap never fails the new caller:
// it releases the oldest held wait with the outcome its own timeout would have produced.
export const MAX_CONCURRENT_WAITERS = 4;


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

// D-10: a thread counts as waiting for an agent answer when it is open and its most recent
// message is developer-authored; a thread with no replies at all is still waiting (the
// opening comment itself is the unanswered message). An agent reply or a resolve clears it.
function isAwaitingAgentAnswer(comment: ReviewDraftV1['comments'][number]): boolean {
  if (comment.state !== 'open') return false;
  const lastReply = comment.replies?.at(-1);
  return lastReply === undefined || lastReply.author === 'developer';
}

export function createConversationCoordinator(
  options: CreateConversationCoordinatorOptions,
): ConversationCoordinator {
  let log: LogEntry[] = [];
  const waiters = new Set<Waiter>();
  let revision = 0;
  let ended = false;
  // D-09: stamped at the start of every `wait` call, before the terminal gate and before the
  // fast path, so a wait held open for its full timeout never makes the agent look idle for
  // that whole period. `ackedCursor` only ever moves forward within one revision line: raised
  // to the supplied cursor clamped to the observed revision, so an out-of-range `--after`
  // (e.g. `Number.MAX_SAFE_INTEGER`) acknowledges nothing beyond what already exists.
  let lastCheckedAt: string | undefined;
  let ackedCursor = 0;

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
      const messageId = kind === 'reply' && input.replyId !== undefined ? input.replyId : input.commentId;
      log.push({ revision, kind, threadId: input.commentId, messageId });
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
          replyId: input.replyId,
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
    ackedCursor = draft.revision;
    for (const waiter of waiters) waiter.resolve('events');
  }

  async function wait(input: WaitInput): Promise<AgentWaitResponse | undefined> {
    lastCheckedAt = new Date().toISOString();
    const suppliedCursor = input.after ?? 0;
    ackedCursor = Math.max(ackedCursor, Math.min(suppliedCursor, revision));
    if (ended || options.isTerminal()) {
      return AgentWaitResponseSchema.parse({ status: 'ended', cursor: suppliedCursor });
    }

    // WR-01: an AbortSignal that is already aborted when this runs never replays its `abort`
    // event to a listener attached afterwards, so the wiring below would pin this call to its
    // full timeout with nobody left to read the answer. Detach on the spot instead, exactly as
    // the live-abort path does: no response, and no timer, listener or waiter to release.
    if (input.signal?.aborted === true) return undefined;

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
    // T-28-23: admission is capped, never refused. At capacity the oldest held wait is
    // released with `idle` — the very outcome its own timer would have produced — so it
    // answers its own caller's cursor, unchanged, and that caller simply waits again from
    // where it was: no new status, no new exit code, and nothing dropped from the log, so
    // at-least-once delivery (D-03) still holds. Removing it here rather than leaving that to
    // its own `finally` keeps the set from ever exceeding the cap, even for the microtask
    // between the release and the superseded call resuming; the `finally` still clears its
    // timer and abort listener and deletes it (idempotently) on the way out.
    if (waiters.size >= MAX_CONCURRENT_WAITERS) {
      const oldest: Waiter | undefined = waiters.values().next().value;
      if (oldest !== undefined) {
        waiters.delete(oldest);
        oldest.resolve('idle');
      }
    }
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

  // D-09/D-16: derived, never stored — per-thread receipt is the comparison of that thread's
  // own highest logged event revision against the acknowledged cursor, and the in-flight count
  // reads the waiter set itself rather than a second counter that can drift.
  async function liveness(): Promise<ConversationLiveness> {
    const load = await options.draftStore.loadState();
    const comments = load.kind === 'current' ? load.draft.comments : [];
    const maxRevisionByThread = new Map<string, number>();
    for (const entry of log) {
      const current = maxRevisionByThread.get(entry.threadId);
      if (current === undefined || entry.revision > current) {
        maxRevisionByThread.set(entry.threadId, entry.revision);
      }
    }
    return ConversationLivenessSchema.parse({
      ...(lastCheckedAt === undefined ? {} : { lastCheckedAt }),
      inFlight: waiters.size,
      threads: comments.map((comment) => ({
        commentId: comment.id,
        received: (maxRevisionByThread.get(comment.id) ?? -1) <= ackedCursor,
        awaitingAnswer: isAwaitingAgentAnswer(comment),
      })),
    });
  }

  // D-03/T-30-02: a message's accepting revision — the revision the comment or reply event
  // itself was logged at — is compared against the acknowledged cursor inside this closure;
  // only the resulting message id set and the last-checked stamp leave it.
  function deliveryProjection(): ConversationDeliveryProjection {
    const receivedMessageIds = new Set<string>();
    for (const entry of log) {
      if ((entry.kind === 'comment' || entry.kind === 'reply') && entry.revision <= ackedCursor) {
        receivedMessageIds.add(entry.messageId);
      }
    }
    return { lastCheckedAt: lastCheckedAt ?? null, receivedMessageIds };
  }

  return Object.freeze({ recordAccepted, recordReset, wait, reply, endAllWaiters, liveness, deliveryProjection });
}
