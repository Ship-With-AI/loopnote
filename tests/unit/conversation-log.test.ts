import { getEventListeners } from 'node:events';

import { describe, expect, test, vi } from 'vitest';

import type { ConversationThread } from '../../src/contracts/api.js';
import { ReviewDraftV1Schema, type ReviewDraftV1 } from '../../src/contracts/draft.js';
import { createConversationCoordinator, MAX_CONCURRENT_WAITERS, type ConversationCoordinator } from '../../src/server/conversation.js';

const baseOid = 'a'.repeat(40);
const headOid = 'b'.repeat(40);
const mergeBaseOid = 'c'.repeat(40);

function draft(revision: number): ReviewDraftV1 {
  return ReviewDraftV1Schema.parse({
    schemaVersion: 1,
    comparison: { baseCommitOid: baseOid, headCommitOid: headOid, mergeBaseOid },
    revision,
    summary: '',
    comments: [],
  });
}

function commentId(index: number): string {
  return `comment_${String(index).padStart(4, '0')}${'a'.repeat(32)}`;
}

function replyId(index: number): string {
  return `reply_${String(index).padStart(4, '0')}${'a'.repeat(32)}`;
}

function thread(id: string, overrides: Partial<ConversationThread> = {}): ConversationThread {
  return {
    commentId: id,
    state: 'open',
    body: 'A comment.',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    path: 'src/file.ts',
    side: 'head',
    line: 1,
    replies: [],
    ...overrides,
  };
}

function coordinator(threadsById: ReadonlyMap<string, ConversationThread>, isTerminal: () => boolean = () => false) {
  return createConversationCoordinator({
    // This file exercises `wait`/`recordAccepted`/`recordReset` only; `reply` (which is the
    // sole consumer of `draftStore`) is covered end to end in `tests/api/agent-reply.test.ts`
    // against a real store. A stub satisfying the type is enough here.
    draftStore: {
      canonicalPath: '/dev/null',
      load: async () => draft(0),
      loadState: async () => ({ kind: 'missing' as const, path: '/dev/null' }),
      mutate: async () => { throw new Error('draftStore.mutate is not exercised by this test file'); },
      settle: async () => { throw new Error('draftStore.settle is not exercised by this test file'); },
      recover: async () => { throw new Error('draftStore.recover is not exercised by this test file'); },
    },
    hydrateThreads: async (ids) =>
      new Map(ids.flatMap((id) => (threadsById.has(id) ? [[id, threadsById.get(id)!] as const] : []))),
    isTerminal,
  });
}

describe('cursor semantics (D-03, D-13)', () => {
  test('sending the cursor returned by a delivery back immediately answers idle, and replaying an older cursor re-delivers the identical event array', async () => {
    const id1 = commentId(1);
    const id2 = commentId(2);
    const log = coordinator(new Map([[id1, thread(id1)], [id2, thread(id2)]]));

    log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: 0, draft: draft(1), commentId: id1 });
    log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: 1, draft: draft(2), commentId: id2 });

    const first = await log.wait({ timeoutMs: 1_000 });
    expect(first).toMatchObject({ status: 'events', cursor: 2 });
    const firstEvents = first!.status === 'events' ? first!.events : [];
    expect(firstEvents).toHaveLength(2);

    const idle = await log.wait({ after: 2, timeoutMs: 1_000 });
    expect(idle).toEqual({ status: 'idle', cursor: 2 });

    const replay = await log.wait({ after: 0, timeoutMs: 1_000 });
    expect(replay!.status === 'events' ? replay!.events : undefined).toEqual(firstEvents);
  });

  test('three pending events are all returned by one wait, with the cursor at the synchronous snapshot revision', async () => {
    const ids = [1, 2, 3].map(commentId);
    const threadsById = new Map(ids.map((id) => [id, thread(id)]));
    const log = coordinator(threadsById);
    ids.forEach((id, index) => {
      log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: index, draft: draft(index + 1), commentId: id });
    });

    const response = await log.wait({ timeoutMs: 1_000 });
    expect(response).toMatchObject({ status: 'events', cursor: 3 });
    expect(response!.status === 'events' ? response!.events : []).toHaveLength(3);
    expect(response!.status === 'events' ? response!.more : undefined).toBeUndefined();
  });
});

describe('batch bounds (D-13)', () => {
  test('60 pending events: one wait returns the first 50 with more:true and the 50th event\'s revision as cursor; the follow-up delivers the remaining 10 with no loss or duplication', async () => {
    const ids = Array.from({ length: 60 }, (_, index) => commentId(index + 1));
    const threadsById = new Map(ids.map((id) => [id, thread(id)]));
    const log = coordinator(threadsById);
    ids.forEach((id, index) => {
      log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: index, draft: draft(index + 1), commentId: id });
    });

    const first = await log.wait({ timeoutMs: 1_000 });
    expect(first!.status).toBe('events');
    const firstEvents = first!.status === 'events' ? first!.events : [];
    expect(firstEvents).toHaveLength(50);
    expect(first).toMatchObject({ cursor: 50, more: true });

    const second = await log.wait({ after: 50, timeoutMs: 1_000 });
    expect(second!.status).toBe('events');
    const secondEvents = second!.status === 'events' ? second!.events : [];
    expect(secondEvents).toHaveLength(10);
    expect(second).toMatchObject({ cursor: 60 });
    expect(second!.status === 'events' ? second!.more : undefined).toBeUndefined();

    const deliveredIds = new Set([...firstEvents, ...secondEvents].map((event) => event.threadId));
    expect(deliveredIds.size).toBe(60);
  });

  test('a response byte budget ends a sub-50 batch early, delivers at least one event even when a single thread alone exceeds the budget, and loses nothing across follow-up calls', async () => {
    const small = [1, 2, 3, 5].map(commentId);
    const massiveId = commentId(4);
    const massiveReplies = Array.from({ length: 15 }, (_, index) => ({
      id: replyId(index + 1),
      author: 'developer' as const,
      body: 'x'.repeat(100_000),
      createdAt: '2026-01-01T00:00:00.000Z',
    }));
    const threadsById = new Map([
      [small[0]!, thread(small[0]!)],
      [small[1]!, thread(small[1]!)],
      [small[2]!, thread(small[2]!)],
      [massiveId, thread(massiveId, { replies: massiveReplies })],
      [small[3]!, thread(small[3]!)],
    ]);
    const log = coordinator(threadsById);
    const order = [small[0]!, small[1]!, small[2]!, massiveId, small[3]!];
    order.forEach((id, index) => {
      log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: index, draft: draft(index + 1), commentId: id });
    });

    const first = await log.wait({ timeoutMs: 1_000 });
    expect(first!.status).toBe('events');
    const firstEvents = first!.status === 'events' ? first!.events : [];
    expect(firstEvents).toHaveLength(3);
    expect(first).toMatchObject({ cursor: 3, more: true });

    const second = await log.wait({ after: 3, timeoutMs: 1_000 });
    const secondEvents = second!.status === 'events' ? second!.events : [];
    expect(secondEvents).toHaveLength(1);
    expect(secondEvents[0]!.threadId).toBe(massiveId);
    expect(second).toMatchObject({ cursor: 4, more: true });

    const third = await log.wait({ after: 4, timeoutMs: 1_000 });
    const thirdEvents = third!.status === 'events' ? third!.events : [];
    expect(thirdEvents).toHaveLength(1);
    expect(thirdEvents[0]!.threadId).toBe(small[3]);
    expect(third).toMatchObject({ cursor: 5 });
    expect(third!.status === 'events' ? third!.more : undefined).toBeUndefined();

    const deliveredIds = [...firstEvents, ...secondEvents, ...thirdEvents].map((event) => event.threadId);
    expect(deliveredIds).toEqual(order);
  });
});

describe('revision reset (D-03)', () => {
  test('a reset clears the log and re-seeds the revision, and a cursor from before the reset still receives the post-reset events instead of silence', async () => {
    const preResetIds = [1, 2, 3, 4, 5].map(commentId);
    const postResetId = commentId(6);
    const threadsById = new Map([...preResetIds.map((id) => [id, thread(id)] as const), [postResetId, thread(postResetId)] as const]);
    const log = coordinator(threadsById);

    preResetIds.forEach((id, index) => {
      log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: index, draft: draft(index + 1), commentId: id });
    });
    const preReset = await log.wait({ timeoutMs: 1_000 });
    expect(preReset).toMatchObject({ cursor: 5 });

    // The reset restarts the revision counter below the stale cursor (D-03): a single
    // post-reset event lands at revision 1, well short of the pre-reset cursor (5) the agent
    // is still holding.
    log.recordReset(draft(0));
    log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: 0, draft: draft(1), commentId: postResetId });

    const afterReset = await log.wait({ after: 5, timeoutMs: 1_000 });
    expect(afterReset!.status).toBe('events');
    const events = afterReset!.status === 'events' ? afterReset!.events : [];
    expect(events).toHaveLength(1);
    expect(events[0]!.threadId).toBe(postResetId);

    const fresh = await log.wait({ timeoutMs: 1_000 });
    expect(fresh).toEqual(afterReset);
  });
});

describe('event kind derivation (D-05, D-15, D-17)', () => {
  test('addComment appends a comment event', async () => {
    const id = commentId(1);
    const log = coordinator(new Map([[id, thread(id)]]));
    log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: 0, draft: draft(1), commentId: id });
    const response = await log.wait({ timeoutMs: 1_000 });
    const events = response!.status === 'events' ? response!.events : [];
    expect(events).toEqual([{ kind: 'comment', cursor: 1, threadId: id }]);
  });

  test('a developer addReply appends a reply event', async () => {
    const id = commentId(1);
    const log = coordinator(new Map([[id, thread(id)]]));
    log.recordAccepted({ mutationType: 'addReply', replyAuthor: 'developer', appliedAgainstRevision: 0, draft: draft(1), commentId: id });
    const response = await log.wait({ timeoutMs: 1_000 });
    const events = response!.status === 'events' ? response!.events : [];
    expect(events).toEqual([{ kind: 'reply', cursor: 1, threadId: id }]);
  });

  test('an agent addReply appends nothing but still advances the observed revision, so a later comment is still delivered correctly', async () => {
    const agentReplyId = commentId(1);
    const commentEventId = commentId(2);
    const log = coordinator(new Map([[agentReplyId, thread(agentReplyId)], [commentEventId, thread(commentEventId)]]));

    log.recordAccepted({ mutationType: 'addReply', replyAuthor: 'agent', appliedAgainstRevision: 0, draft: draft(1), commentId: agentReplyId });
    log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: 1, draft: draft(2), commentId: commentEventId });

    const response = await log.wait({ timeoutMs: 1_000 });
    expect(response).toMatchObject({ status: 'events', cursor: 2 });
    const events = response!.status === 'events' ? response!.events : [];
    expect(events).toEqual([{ kind: 'comment', cursor: 2, threadId: commentEventId }]);
  });

  test('resolveComment appends a resolved event and reopenComment appends a reopened event', async () => {
    const id = commentId(1);
    const log = coordinator(new Map([[id, thread(id)]]));
    log.recordAccepted({ mutationType: 'resolveComment', replyAuthor: undefined, appliedAgainstRevision: 0, draft: draft(1), commentId: id });
    log.recordAccepted({ mutationType: 'reopenComment', replyAuthor: undefined, appliedAgainstRevision: 1, draft: draft(2), commentId: id });

    const response = await log.wait({ timeoutMs: 1_000 });
    const events = response!.status === 'events' ? response!.events : [];
    expect(events).toEqual([
      { kind: 'resolved', cursor: 1, threadId: id },
      { kind: 'reopened', cursor: 2, threadId: id },
    ]);
  });

  test('a developer reply that reopens a resolved thread derives to reply only, never a second reopened entry at the same revision', async () => {
    const id = commentId(1);
    const log = coordinator(new Map([[id, thread(id)]]));
    log.recordAccepted({ mutationType: 'resolveComment', replyAuthor: undefined, appliedAgainstRevision: 0, draft: draft(1), commentId: id });
    log.recordAccepted({ mutationType: 'addReply', replyAuthor: 'developer', appliedAgainstRevision: 1, draft: draft(2), commentId: id });

    const response = await log.wait({ timeoutMs: 1_000 });
    const events = response!.status === 'events' ? response!.events : [];
    expect(events).toEqual([
      { kind: 'resolved', cursor: 1, threadId: id },
      { kind: 'reply', cursor: 2, threadId: id },
    ]);
  });

  test.each(['editComment', 'deleteComment', 'setSummary'] as const)(
    '%s appends nothing, though the revision still advances',
    async (mutationType) => {
      const silentId = commentId(1);
      const nextId = commentId(2);
      const log = coordinator(new Map([[silentId, thread(silentId)], [nextId, thread(nextId)]]));
      log.recordAccepted({ mutationType, replyAuthor: undefined, appliedAgainstRevision: 0, draft: draft(1), commentId: silentId });
      log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: 1, draft: draft(2), commentId: nextId });

      const response = await log.wait({ timeoutMs: 1_000 });
      expect(response).toMatchObject({ status: 'events', cursor: 2 });
      const events = response!.status === 'events' ? response!.events : [];
      expect(events).toEqual([{ kind: 'comment', cursor: 2, threadId: nextId }]);
    },
  );

  test('an accepted mutation whose revision did not advance past the revision it was applied against appends nothing and consumes no revision', async () => {
    const id = commentId(1);
    const log = coordinator(new Map([[id, thread(id)]]));
    // The idempotent-retry short-circuit the draft store returns: `draft.revision` equals the
    // `appliedAgainstRevision` the caller supplied, because nothing actually changed.
    log.recordAccepted({ mutationType: 'addReply', replyAuthor: 'developer', appliedAgainstRevision: 0, draft: draft(0), commentId: id });

    vi.useFakeTimers();
    try {
      const pending = log.wait({ after: 0, timeoutMs: 1_000 });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).resolves.toEqual({ status: 'idle', cursor: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('concurrent waiter admission cap (T-28-23)', () => {
  // Silent mutations (no logged event, revision still advances) let every wait below hold on
  // a cursor of its own with nothing pending to deliver.
  function advanceSilently(log: ConversationCoordinator, through: number): void {
    for (let revision = 1; revision <= through; revision += 1) {
      log.recordAccepted({ mutationType: 'setSummary', replyAuthor: undefined, appliedAgainstRevision: revision - 1, draft: draft(revision), commentId: undefined });
    }
  }

  test('the wait admitted past the cap releases the oldest held wait as idle on that caller\'s own cursor, holds the set at the cap, and leaves no timer or abort listener behind', async () => {
    const log = coordinator(new Map());
    advanceSilently(log, MAX_CONCURRENT_WAITERS);

    vi.useFakeTimers();
    try {
      const controllers = Array.from({ length: MAX_CONCURRENT_WAITERS + 1 }, () => new AbortController());
      const held = controllers.map((controller, index) =>
        log.wait({ after: index, timeoutMs: 600_000, signal: controller.signal }));
      const delivered = held.map(() => false);
      held.forEach((pending, index) => { void pending.then(() => { delivered[index] = true; }); });

      // Five concurrent calls, four of them still held: the set never grew past the cap.
      expect((await log.liveness()).inFlight).toBe(MAX_CONCURRENT_WAITERS);
      await expect(held[0]).resolves.toEqual({ status: 'idle', cursor: 0 });
      expect(delivered.slice(1)).toEqual(Array.from({ length: MAX_CONCURRENT_WAITERS }, () => false));

      // Released exactly as on timeout: its timer is gone, its abort listener is gone, and
      // the newcomer that superseded it holds the slot with its own listener still attached.
      expect(vi.getTimerCount()).toBe(MAX_CONCURRENT_WAITERS);
      expect(getEventListeners(controllers[0]!.signal, 'abort')).toHaveLength(0);
      expect(getEventListeners(controllers.at(-1)!.signal, 'abort')).toHaveLength(1);

      await log.endAllWaiters();
      await Promise.all(held.slice(1));
      expect(vi.getTimerCount()).toBe(0);
      expect((await log.liveness()).inFlight).toBe(0);
      for (const controller of controllers) {
        expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test('a superseded caller re-waiting on the same cursor still receives the event it was holding for, and so does every wait that kept its slot', async () => {
    const id = commentId(1);
    const log = coordinator(new Map([[id, thread(id)]]));

    const held = Array.from({ length: MAX_CONCURRENT_WAITERS }, () => log.wait({ after: 0, timeoutMs: 600_000 }));
    const admitted = log.wait({ after: 0, timeoutMs: 600_000 });
    await expect(held[0]).resolves.toEqual({ status: 'idle', cursor: 0 });

    // The event the superseded caller was waiting for lands while it is detached.
    log.recordAccepted({ mutationType: 'addComment', replyAuthor: undefined, appliedAgainstRevision: 0, draft: draft(1), commentId: id });
    const event = { kind: 'comment', cursor: 1, threadId: id };
    for (const response of await Promise.all([...held.slice(1), admitted])) {
      expect(response!.status === 'events' ? response!.events : []).toEqual([event]);
    }

    const reWait = await log.wait({ after: 0, timeoutMs: 600_000 });
    expect(reWait).toMatchObject({ status: 'events', cursor: 1 });
    expect(reWait!.status === 'events' ? reWait!.events : []).toEqual([event]);
  });
});

describe('abort handling (D-12, WR-01)', () => {
  test('a wait whose signal is already aborted on entry detaches at once, registering no waiter, timer or listener', async () => {
    const log = coordinator(new Map());
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      controller.abort();

      await expect(log.wait({ after: 0, timeoutMs: 600_000, signal: controller.signal })).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect((await log.liveness()).inFlight).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
