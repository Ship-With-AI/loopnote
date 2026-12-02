# Phase 28: Wait/Reply Protocol & Delivery Queue - Pattern Map

**Mapped:** 2026-12-02
**Files analyzed:** 11 (new + modified)
**Analogs found:** 11 / 11

**Dependency note:** Phase 27 (`src/server/session-descriptor.ts`, `src/cli/session-discovery.ts`, agent-token auth in `src/server/security.ts`, `GET /api/agent/session`) is in flight on the same tree and **does not exist on disk yet** (verified: no `session-descriptor.ts` / `session-discovery.ts` file in `src/`, and `security.ts`'s `AGENT_ROUTE_PATTERN`/agent-token block is not yet present). This phase's `/api/agent/wait` and `/api/agent/reply` routes consume that work by **contract** (`.planning/phases/27-agent-capability-session-discovery/27-0{1..4}-PLAN.md`, and `27-PATTERNS.md`'s own analogs), not by reading the finished files. Treat the citations below for `security.ts` (agent-token gate) and `session-discovery.ts` (CLI `--session` resolution) as the Phase 27 contract, re-verify against the actual files once Exec27 lands before wiring.

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|-----------------|---------------|
| `src/server/conversation.ts` (new) | service | event-driven | `src/server/attached-completion.ts` (`AttachedCompletionCoordinator`, `Promise.withResolvers()` held-open + terminal short-circuit) + `src/server/draft-store.ts` `runSerialized`/CAS `mutate` | role-match (composite) |
| `src/contracts/api.ts` (mod: Wait/Reply/Event schemas) | model/schema | request-response | `AttachedCompletionStatusSchema` / `FinishReviewRequestSchema` / `FinishReviewResultSchema` (lines 351-388) + `DraftMutationRequestSchema`'s `addReply` variant (lines ~79-85) | exact |
| `src/server/routes.ts` (mod: `POST /api/agent/wait`, `POST /api/agent/reply`) | route | request-response (long-poll) + CRUD | Held-open Finish route `/api/review-completion/finish` (176-203) for `wait`; `addReply` branch inside `/api/draft/mutations` (449-456) for `reply` | exact |
| `src/server/capabilities.ts` (mod: thread `conversation` capability) | service | CRUD | `AttachedCompletionOptions`/`attachedCompletion` optional-field threading (171-230, 484-491) | exact |
| `src/server/anchor-excerpt.ts` (new, or inlined in `conversation.ts`) | utility | transform | `src/domain/anchor.ts` `buildDurableAnchor`'s before/target/after line-slicing (140-152) + `capabilities.readContent` snapshot-backed text (routes.ts 414-417) | role-match (composite) |
| `src/cli/run.ts` (mod: `.command('wait')` / `.command('reply <thread>')`) | controller/cli | event-driven (poll loop) | Root `Command()` definition (1455-1511) + `registerUncommittedRefreshKeypress`'s `fetch` + `Authorization: Bearer` call (588-623) + `runOrdinaryAction`'s injectable `setExitStatus`/`output` (1161-1183) | role-match (composite) |
| `src/cli/request.ts` pattern reused for reply body (no new file needed, or a small `readReplyBody` sibling) | utility | file-I/O (stdin) | `readAgentReviewRequest` (stdin-to-bounded-buffer, size/UTF-8 validation) | exact |
| `src/cli/agent-conversation-client.ts` (new, small fetch wrapper) | utility/service | request-response | `src/server/support-client.ts` `fetchJson`'s `AbortSignal.any([lifetime, perRequestTimeout])` + bounded response read (16-52) | role-match |
| `tests/api/conversation.test.ts` (new) | test | event-driven | `tests/api/attached-completion.test.ts` (Fastify `inject()` harness, held-open assertions) | exact |
| `tests/unit/conversation-queue.test.ts` (new) | test | event-driven | `tests/api/attached-completion-coordinator.test.ts` (direct coordinator unit tests, no HTTP) | exact |
| `tests/e2e/agent-wait-reply.spec.ts` (new) | test | request-response | `tests/e2e/pinned-session.spec.ts` `startGeneratedCli`/`waitForExit` (139-241) + `tests/cli/request.test.ts` `readRequest` DI style (277-336) | role-match (composite) |

## Pattern Assignments

### `src/server/conversation.ts` (new service, event-driven)

**Analog 1 — held-open `Promise.withResolvers()` + terminal short-circuit:** `src/server/attached-completion.ts:1-40`
```typescript
export class AttachedCompletionCoordinator {
  #resolveDelivery!: (result: FinishReviewResult) => void;
  readonly delivery: Promise<FinishReviewResult>;
  constructor() {
    const delivery = Promise.withResolvers<FinishReviewResult>();
    this.delivery = delivery.promise;
    this.#resolveDelivery = delivery.resolve;
  }
  cancel(): void {
    if (this.#status.kind === 'completed' || this.#terminal !== undefined) return;
    const result = FinishReviewResultSchema.parse({ kind: 'deliveryFailed' });
    this.#terminal = result;
    this.#resolveDelivery(result);
  }
}
```
D-11/D-12 need the same shape but **re-armed per accepted mutation** rather than settled once: keep a single `#notify: PromiseWithResolvers<void>` field; every time `addComment`/`addReply`/resolve/reopen is accepted, call `resolve()` on the current one and immediately replace it with a fresh `Promise.withResolvers<void>()` (CONTEXT.md Discretion: "`Promise.withResolvers()` per accepted mutation"). A separate `#ended: PromiseWithResolvers<void>` (same pattern, settled once) models Finish/cancel/shutdown (D-11) — `wait()` races `Promise.race([this.#notify.promise, this.#ended.promise, timeoutPromise])`, exactly mirroring `cancel()`'s one-way terminal transition above but without `AttachedCompletionStatus`'s revision payload.

**Analog 2 — serialized CAS mutation + idempotent addReply:** `src/server/draft-store.ts:325-362` (`mutate`)
```typescript
return runSerialized(queueKey, async () => {
  const expectedRevision = RevisionSchema.parse(input.expectedRevision);
  ...
  if (expectedRevision !== current.revision) {
    return Object.freeze({ kind: 'revisionConflict' as const, expectedRevision, actualRevision: current.revision, latest: current });
  }
  const applied = applyDraftMutation(current, mutation, new Date().toISOString(), input.replyAuthor);
  if (applied.draft === current) {
    return Object.freeze({ kind: 'accepted' as const, draft: current }); // idempotent retry, no revision bump
  }
  ...
});
```
D-08's agent reply goes through this exact `draftStore.mutate()` call with `replyAuthor: 'agent'` fixed — `conversation.ts` does not reimplement CAS, it calls the existing store and, on `accepted`, derives the event (D-05/D-06) from the result and fires the notify-resolver above. On `revisionConflict` (D-08's "bounded backoff"), retry `mutate()` again with the just-returned `latest.revision` as the new `expectedRevision` up to a small fixed attempt count — do not loop unbounded; model the bound the same way `runSerialized`'s queue already serializes same-key callers (no manual lock needed, just an attempt counter).

**Analog 3 — cursor semantics:** the draft's own `revision: RevisionSchema` (CAS counter, `src/contracts/draft.ts:14`) is already an opaque, monotonically-increasing integer per comparison — D-03's cursor is this same `revision` (or a derived envelope of it), not a new counter. `wait`'s "events since cursor" is `comments`/`replies` whose containing mutation's resulting `draft.revision` is `> cursor`; track this by keeping an in-memory append-only log of `{ revision, event }` pairs inside `conversation.ts` (bounded by session lifetime per D-12 "Deferred: persisting delivery state across process restarts" — no disk persistence needed) rather than re-deriving events from the draft diff.

**Analog 4 — delivery ack / liveness bookkeeping:** model `lastCheckedAt` and ack-by-cursor (D-09) as two plain mutable fields read by the Phase 29/30 capability accessor, the same shallow-field style as `AttachedCompletionCoordinator.status()` (`attached-completion.ts:47-49`) — a `status()`-style getter returning a frozen snapshot, no event emitter library.

---

### `src/contracts/api.ts` (new Wait/Reply/Event schemas)

**Analog — discriminated-union result schema, request schema sibling to it:** `src/contracts/api.ts:351-368`
```typescript
export const AttachedCompletionStatusSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('waiting') }).readonly(),
    z.strictObject({ kind: z.literal('finishing'), expectedRevision: RevisionSchema }).readonly(),
    z.strictObject({ kind: z.literal('completed'), revision: RevisionSchema }).readonly(),
  ])
  .readonly();

export const FinishReviewRequestSchema = z
  .strictObject({ expectedRevision: RevisionSchema })
  .readonly();
```
D-02's `WaitResultSchema` follows the same shape:
```typescript
export const WaitResultSchema = z
  .discriminatedUnion('status', [
    z.strictObject({ status: z.literal('events'), cursor: RevisionSchema, events: z.array(ConversationEventSchema).readonly() }).readonly(),
    z.strictObject({ status: z.literal('idle'), cursor: RevisionSchema }).readonly(),
    z.strictObject({ status: z.literal('ended'), cursor: RevisionSchema }).readonly(),
  ])
  .readonly();
export const WaitRequestSchema = z
  .strictObject({ after: RevisionSchema.optional(), timeoutMs: z.number().int().min(1000).max(600_000) })
  .readonly();
```
D-07's reply request/result reuses the existing `addReply` mutation shape (`src/contracts/api.ts`, `DraftMutationRequestSchema`'s `addReply` branch — `expectedRevision`, `commentId`, `replyId`, `body`) rather than inventing a new field set; the result is a narrow `strictObject` (`{ status: 'accepted', replyId, threadState }`), modeled on `DraftMutationAcceptedSchema` (`api.ts:186-190`) but flattened since D-07 only ever returns success or a thrown/typed CLI error (never `revisionConflict` to the caller — that's retried server-side per D-08).

**Event payload (D-05/D-06):** compose from existing pieces rather than duplicating them — `ConversationEventSchema` wraps `DraftCommentViewSchema`'s `open`/`resolved` union (`api.ts:91-114`, already carries `id`, `state`, `body`, `replies: DraftReplySchema[]`, `anchor`) plus a new `excerpt: z.array(AnchorContextLineLikeSchema)` field built from the anchor-excerpt reader below, and an `eventKind: z.enum(['comment', 'reply', 'resolved', 'reopened'])` discriminator sibling. Reuse `DraftReplySchema` (`draft.ts:133-139`: `id`, `author: ReplyAuthorSchema`, `body`, `createdAt`) verbatim for the reply list inside each event's thread.

---

### `src/server/routes.ts` — `POST /api/agent/wait`

**Analog:** the held-open Finish route, `src/server/routes.ts:176-203`
```typescript
app.post<{ Querystring: Record<string, never>; Body: unknown }>(
  '/api/review-completion/finish',
  { schema: { querystring: EMPTY_QUERY_SCHEMA }, bodyLimit: 256 },
  async (request, reply) => {
    ...
    const input = FinishReviewRequestSchema.safeParse(request.body);
    if (!input.success) return unavailable(reply, 400);
    const result = FinishReviewResultSchema.parse(await capabilities.attachedCompletion!.finish(input.data.expectedRevision));
    switch (result.kind) {
      case 'completed':
        reply.raw.once('finish', () => capabilities.attachedCompletion!.markResponseSettled());
        return reply.code(201).send(result);
      ...
    }
  },
);
```
`/api/agent/wait` mirrors this exact shape: parse `WaitRequestSchema`, `await capabilities.conversation!.wait(input.after, input.timeoutMs)` (which internally races notify/ended/timeout per the `conversation.ts` pattern above), then switch on `result.status` to pick the HTTP code (`200` for `events`/`idle`, per D-02's exit-code-0 pair; `200` with body `{status:'ended'}` for the terminal case, since the exit-code-3 mapping happens client-side in the CLI, not via HTTP status). Gate registration on a new `capabilities.conversation !== undefined` check, same `if (capabilities.X !== undefined) { app.post(...) }` idiom used for every optional capability block in this file (149, 176, 207, 248, 283).

**D-12 teardown (client disconnect / server close):** no existing precedent for `reply.raw`/`request.raw` abort wiring in this codebase — the closest transferable shape is `src/server/support-client.ts:41-46`'s `AbortSignal.any([lifetimeController.signal, requestController.signal])` combinator (combine "server shutting down" and "this one waiter's own timeout" into one signal the `wait()` promise race listens to). For the Fastify-specific half (detecting the HTTP client disconnecting mid-long-poll), there is no in-repo analog — CONTEXT.md D-12 explicitly flags this as unresearched ("research flag: spike Fastify request-abort/`onClose` wiring first"); do not invent a pattern here, spike against Fastify's documented `request.raw.on('close', ...)` / `reply.raw.on('close', ...)` events before writing `conversation.ts`'s detach logic, and ensure the listener is removed in a `finally` the same way `registerUncommittedRefreshKeypress` (`run.ts:609-624`) pairs its `stdin.on('data', onData)` with a returned `stdin.off('data', onData)` cleanup closure.

---

### `src/server/routes.ts` — `POST /api/agent/reply`

**Analog:** the `addReply` branch already inside `/api/draft/mutations`, `src/server/routes.ts:449-461`
```typescript
} else if (requestMutation.data.type === 'addReply') {
  if (capabilities.conversationCapable !== true) {
    return reply.code(403).send(DraftMutationFailureSchema.parse({ kind: 'conversationUnavailable' }));
  }
  const { expectedRevision: _expectedRevision, ...operation } = requestMutation.data;
  mutation = operation;
  replyAuthor = 'developer';
} else { ... }
const result = await capabilities.draftStore.mutate({ expectedRevision, mutation, ...(replyAuthor === undefined ? {} : { replyAuthor }) });
return mutationResponse(reply, result, ...);
```
`/api/agent/reply` is the same branch with `replyAuthor` fixed to `'agent'` instead of `'developer'`, gated by the agent-token auth boundary (Phase 27 contract: `AGENT_ROUTE_PATTERN` in `security.ts`) instead of `conversationCapable`/bearer-token-for-browser, and with the bounded-retry-on-`revisionConflict` loop (D-08) wrapping the single `draftStore.mutate()` call — reuse `mutationResponse`'s existing status-code switch (it already handles `accepted`/`revisionConflict`/every `DraftMutationFailureSchema` kind including `threadHasReplies`/`replyLimitExceeded` inherited from Phase 26 D-06).

---

### `src/server/capabilities.ts` — thread `conversation` capability

**Analog:** `AttachedCompletionOptions`/`attachedCompletion` optional-field threading, `capabilities.ts:171-230` + `484-491`
```typescript
export type AttachedCompletionOptions = Readonly<{
  readonly coordinator: AttachedCompletionCoordinator;
  readonly storageScope: string;
  readonly deliver: (bytes: Uint8Array) => Promise<boolean>;
}>;
...
const attachedCompletion = options.attachedCompletion === undefined ? undefined : {
  status: () => options.attachedCompletion!.coordinator.status(),
  markResponseSettled: () => options.attachedCompletion!.coordinator.markResponseSettled(),
  finish: (expectedRevision: number) => options.attachedCompletion!.coordinator.finish(expectedRevision, async () => { ... }),
};
```
Add a sibling `conversation?: Readonly<{ coordinator: ConversationCoordinator }>` to `CapabilityRegistryOptions`, and thread a `conversation` field into `CapabilityRegistry` the same way, exposing `wait`/`reply`/`status`/`lastCheckedAt` accessors that just forward to the one `ConversationCoordinator` instance — do not duplicate the CAS/draftStore wiring per the four `create*CapabilityRegistry` functions; have `conversation.ts`'s coordinator take the already-threaded `draftStore` as a constructor argument so each of the four factory functions (`createCapabilityRegistry`/`createExactPatchCapabilityRegistry`/etc., at 382, 751, 1002, 1361) only needs one extra `conversation: options.conversation === undefined ? undefined : { ... }` block, mirroring the existing four-times-repeated `attachedCompletion` block verbatim in shape.

---

### `src/server/anchor-excerpt.ts` (new, or inlined in `conversation.ts`)

**Analog:** `src/domain/anchor.ts:140-152` (`buildDurableAnchor`'s before/target/after slicing, window = 3)
```typescript
const lines = input.text.split(/\r\n|\n/u);
const targetIndex = input.line - 1;
const endIndex = lastLine - 1;
const before = lines
  .slice(Math.max(0, targetIndex - 3), targetIndex)
  .map((text, index) => Object.freeze({ line: Math.max(1, input.line - 3) + index, text }));
const after = lines
  .slice(endIndex + 1, endIndex + 4)
  .map((text, index) => Object.freeze({ line: lastLine + index + 1, text }));
```
D-06's event excerpt is the identical slicing shape with the window widened from `3`/`4` to `5`/`6` (`targetIndex - 5` / `endIndex + 6`), applied directly to `comment.anchor.line`/`endLine`/`side`/`path`. Source the frozen text the same way the `addComment` route branch already does — `src/server/routes.ts:414-417`:
```typescript
const content = await capabilities.readContent(requestMutation.data.fileId);
const selectedSide = content?.[requestMutation.data.side];
```
`readContent` is already snapshot-backed (reads `preimage`/`postimage` via `patch-snapshot.ts`'s `readSide`, never live worktree bytes — satisfies D-06's "never live worktree bytes" directly, no new snapshot plumbing needed). The event builder needs the `fileId` for the comment's anchor path, which the draft mutation result does not carry directly — resolve it the same way export rendering does (`src/export/render-review-markdown.ts` / `capabilities.lookup`-style path→fileId resolution) rather than inventing a second path-to-id lookup.

---

### `src/cli/run.ts` — `wait`/`reply` subcommands

**Analog 1 — Commander root command + options, where new subcommands attach:** `src/cli/run.ts:1455-1511`
```typescript
await new Command()
  .name(RENAME_MAP.binCommand)
  .description('...')
  .version(await readPackageVersionFromManifest())
  .option('--staged', '...')
  .argument('[paths...]', '...')
  .action(async (paths: string[], cliOptions) => { ... })
  .parseAsync(process.argv);
```
Per CONTEXT.md's flagged edge case ("test the positional-collision edge — a file literally named `wait`/`reply`"), register `.command('wait')`/`.command('reply <thread>')` on the **same** `Command()` instance *before* `.parseAsync`, each with their own `.action()`; Commander dispatches to a registered subcommand name before falling through to the root action's `[paths...]` collector, so a literal file named `wait` in the repo passed as `loopnote wait` would be swallowed by the subcommand — this must be covered by an explicit test (`tests/cli/*`), not silently accepted.

**Analog 2 — bounded-timeout authenticated fetch:** `src/cli/run.ts:605-623` (`registerUncommittedRefreshKeypress`)
```typescript
void fetch(`http://${authority}/api/refresh`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}` },
})
  .then((response) => { output(response.ok ? '...' : '...'); })
  .catch(() => { output('...'); });
```
`wait`'s request needs a *caller-bounded* timeout (D-01's 1-600s range) layered on top of this — combine with `src/server/support-client.ts:41-46`'s `AbortSignal.any([lifetimeController.signal, requestController.signal])` (one `AbortController` per CLI process lifetime, one per individual `wait` call, `setTimeout(() => requestController.abort(), timeoutMs + networkSlack)`) so a dead server doesn't hang the CLI past the requested timeout even if the HTTP response itself never arrives.

**Analog 3 — injectable exit-status/output, matching D-02's exit codes:** `src/cli/run.ts:1161-1166` (`runOrdinaryAction`)
```typescript
const output = dependencies.output ?? console.error;
const setExitStatus = dependencies.setExitStatus ?? ((status: number) => { process.exitCode = status; });
```
`wait`/`reply`'s command actions take the same `output`/`setExitStatus` dependency shape (test-injectable, defaulting to `console.error`/`process.exitCode`) so unit tests can assert exit codes 0/1/2/3 without spawning a subprocess for every case — reserve the subprocess-spawn e2e test (below) for the handful of cases that need a real long-poll/real timeout.

**Analog 4 — stdin body reading with size/UTF-8 bounds (D-07's `--body-file`-absent path):** `src/cli/request.ts`'s `readAgentReviewRequest(input: AsyncIterable<Uint8Array>)` — reuse its bounded-read-then-decode shape (reject >`MAX_AGENT_REQUEST_BYTES`, reject invalid UTF-8 via the file's `strictUtf8`/`TextDecoder('utf-8', { fatal: true })`) for reading the reply body from `process.stdin` when `--body-file` is absent, rather than a naive `for await` accumulator with no bound.

---

### `src/cli/agent-conversation-client.ts` (new fetch wrapper)

**Analog:** `src/server/support-client.ts:16-52` (`fetchJson`)
```typescript
const fetchJson = async (path: string, init?: RequestInit): Promise<unknown | undefined> => {
  const requestController = new AbortController();
  const timeout = setTimeout(() => requestController.abort(), timeoutMs);
  try {
    const signal = AbortSignal.any([lifetimeController.signal, requestController.signal]);
    return await responseJson(await fetcher(new URL(path, service).toString(), { ...init, signal }));
  } finally {
    clearTimeout(timeout);
  }
};
```
Same shape, parameterized by the session's `authority`/`token` (from `--session`/`session-discovery.ts`'s resolved descriptor, Phase 27 contract) instead of a fixed hosted service URL, and parsing with `WaitResultSchema`/`AgentReplyResultSchema.parse(...)` instead of the ad-hoc `installationStatusSchema`/`supportStartSchema`.

---

## Shared Patterns

### `Promise.withResolvers()` held-open + re-armable notify
**Source:** `src/server/attached-completion.ts:11-27` (settle-once variant)
**Apply to:** `conversation.ts`'s per-mutation notify resolver (re-armed, not settle-once) and its settle-once `ended` resolver (reused as-is from this exact shape).

### Serialized CAS mutate with idempotent-retry short-circuit
**Source:** `src/server/draft-store.ts:325-362` (`mutate`, `runSerialized`, `applied.draft === current` no-op check)
**Apply to:** `/api/agent/reply`'s bounded-retry-on-conflict loop; `conversation.ts` never re-derives CAS logic, only calls `draftStore.mutate()`.

### Optional-capability-gated route + four-times-repeated factory wiring
**Source:** `src/server/routes.ts:149,176,207,248,283` (`if (capabilities.X !== undefined) { app.post/get(...) }`); `src/server/capabilities.ts`'s four `create*CapabilityRegistry` functions each repeating the `attachedCompletion` block verbatim
**Apply to:** `/api/agent/wait`, `/api/agent/reply` registration; `capabilities.conversation` threading across all four factories.

### Bounded `AbortSignal.any([lifetime, perCallTimeout])` fetch
**Source:** `src/server/support-client.ts:41-46`
**Apply to:** `agent-conversation-client.ts`'s `wait`/`reply` HTTP calls (CLI side); same combinator idea (adapted to Fastify's request lifecycle) for the server-side long-poll teardown spike (D-12).

### Line-window slice around an anchor (before/target/after)
**Source:** `src/domain/anchor.ts:140-152`
**Apply to:** the ±5-line excerpt reader (D-06), window widened from 3/4 to 5/6, fed by the already-snapshot-backed `capabilities.readContent`.

### Injectable `output`/`setExitStatus` for CLI exit-code testing
**Source:** `src/cli/run.ts:1161-1166` (`runOrdinaryAction`)
**Apply to:** `wait`/`reply` command actions, so D-02's exit-code matrix (0/1/2/3) is unit-testable without a subprocess.

## No Analog Found

| File | Role | Data Flow | Reason |
|------|------|-----------|--------|
| Fastify request-abort/`onClose` long-poll detach wiring (inside `conversation.ts`/`routes.ts`'s `wait` handler) | middleware | event-driven | No existing route in this codebase listens for client disconnect mid-request; CONTEXT.md D-12 itself flags this as a research spike, not a known pattern — do not improvise, spike Fastify's `request.raw`/`reply.raw` close events first and write the test (`tests/api/conversation.test.ts`'s "disconnect detaches without affecting other waiters" case) against the spike's findings. |
| Multi-waiter fan-out notification (more than one concurrent `wait` on the same session) | service | pub-sub | The codebase has no existing pub-sub/fan-out primitive (every other "notify" use, `AttachedCompletionCoordinator`, is single-settle). If the phase ends up needing true concurrent multi-waiter fan-out (vs. the single-active-poller loop the skill in Phase 30 actually uses), it is new design, not an adaptation of an existing pattern. |

## Metadata

**Analog search scope:** `src/server/` (attached-completion, draft-store, routes, capabilities, support-client, patch-snapshot), `src/cli/run.ts`, `src/cli/request.ts`, `src/contracts/api.ts`, `src/contracts/draft.ts`, `src/domain/anchor.ts`, `tests/api/`, `tests/unit/`, `tests/cli/`, `tests/e2e/`, plus `.planning/phases/27-agent-capability-session-discovery/27-PATTERNS.md` and its `27-0{1..4}-PLAN.md` for the Phase 27 contract this phase builds on.
**Files scanned:** ~16 source files, ~5 test files, 1 prior-phase pattern map, 4 prior-phase plans.
**Pattern extraction date:** 2026-12-02
