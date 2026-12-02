# Phase 27: Agent Capability & Session Discovery - Pattern Map

**Mapped:** 2026-12-02
**Files analyzed:** 10 (new + modified)
**Analogs found:** 10 / 10

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|-----------------|---------------|
| `src/contracts/request.ts` (mod: add `conversation` field) | model/schema | request-response | same file, `RevisionRequestSchema`/`UncommittedRequestSchema`/`FilesRequestSchema`/`ExactPatchRequestSchema` (lines 73-144) | exact |
| `src/server/session-descriptor.ts` (new: descriptor writer/reader) | service/utility | file-I/O | `src/server/export-store.ts` `managedDirectory`/`ensureManagedExportsRoot` (184-209) + `src/server/patch-snapshot.ts` `verifyRoot`/`readSide` perm checks (280-336) + `src/server/draft-store.ts` `commit` atomic write (159-202) | role-match (composite) |
| `src/server/agent-security.ts` (new, or inline addition to `src/server/security.ts`) | middleware | request-response | `src/server/security.ts` `registerSessionSecurity` (94-174), specifically `IMAGE_ROUTE_PATTERN` route-class carve-out (62-65, 141-144) | exact |
| `src/server/routes.ts` (mod: register `/api/agent/session`) | route | request-response | `registerSessionRoutes` → `/api/review-completion` GET block (149-163) | exact |
| `src/server/capabilities.ts` (mod: thread agent token / session descriptor fields) | service | CRUD | `CapabilityRegistryOptions`/`AttachedCompletionOptions` threading (existing `support`, `attachedCompletion` optional fields) | exact |
| `src/cli/run.ts` (mod: `launchAttachedSession`, mint agent token, write/remove descriptor, print session-id stderr line) | controller/cli | event-driven | same file, `launchAttachedSession` (977-1056) | exact |
| `src/cli/session-discovery.ts` (new: resolve session by flag/env/single-live-descriptor) | utility/library | CRUD (read-many, filter) | `src/git/repository.ts` `discoverGitRepository` (134-178, root resolution) + `src/server/support-store.ts` `load`/`exists` (99-110) for lstat-guarded read | role-match (composite) |
| `tests/unit/session-descriptor.test.ts` (new) | test | file-I/O | `tests/api/support-store.test.ts` | exact |
| `tests/unit/session-discovery.test.ts` (new) | test | CRUD | `tests/unit/agent-request.test.ts` (schema/unit-level, dependency-injected) | role-match |
| `tests/api/agent-session.test.ts` (new, end-to-end: spawn attached process → read descriptor → HTTP call) | test | request-response | `tests/e2e/pinned-session.spec.ts` `startGeneratedCli`/`waitForExit` (150-203) + `tests/cli/request.test.ts` `runOrdinaryAction` injection style (277-336) | role-match (composite) |

## Pattern Assignments

### `src/contracts/request.ts` (schema, request-response) — add `conversation` opt-in

**Analog:** same file, every mode's `strictObject` (lines 73-144)

**Core pattern** (e.g. `RevisionRequestSchema`, lines 81-87):
```typescript
const RevisionRequestSchema = z
  .strictObject({
    kind: z.literal(`${RENAME_MAP.kindPrefix}.review-request`),
    schemaVersion: z.literal(1),
    mode: z.literal('revisions'),
    revisions: RevisionRangeSchema,
  })
  .readonly();
```
D-01 adds `conversation: z.boolean().optional()` (or `.default(false)`) as a sibling field to all four `strictObject`s (`RevisionRequestSchema`, `ExactPatchRequestSchema`, `UncommittedRequestSchema`, `FilesRequestSchema`) at lines 81-87, 65-73, 108-113, 134-139. Because every schema is `strictObject`, the field must be added to each one individually — there is no shared base object to extend. `schemaVersion` stays `z.literal(1)` per D-01; do not bump it.

---

### `src/server/session-descriptor.ts` (new: writer/reader, file-I/O)

**Analog 1 — managed directory create + identity (`.loopnote/` root):** `src/server/export-store.ts:184-209`
```typescript
async function managedDirectory(component: string, create: boolean): Promise<DirectoryIdentity | undefined> {
  let info: Stats;
  try {
    info = await lstat(component);
  } catch (error) {
    if (!isMissing(error)) throw error;
    if (!create) return undefined;
    await mkdir(component, { mode: 0o700 });
    info = await lstat(component);
  }
  return identity(info);
}

export async function ensureManagedExportsRoot(
  repositoryRoot: string,
  create: boolean,
): Promise<ManagedExportsRoot | undefined> {
  const root = resolve(repositoryRoot);
  const stateRoot = join(root, RENAME_MAP.repoStateDir.replace(/\/$/, ''));
  const stateIdentity = await managedDirectory(stateRoot, create);
  if (stateIdentity === undefined) return undefined;
  const exportsRoot = join(stateRoot, 'exports');
  ...
}
```
D-06's `.loopnote/sessions/` directory is `join(root, RENAME_MAP.repoStateDir.replace(/\/$/, ''), 'sessions')` — same `repoStateDir` constant (`.loopnote/`, `src/domain/product-identity.ts:86`) used by drafts (`draftsDirectory`, `src/server/draft-loader.ts:9`) and exports. Create with `mkdir(sessionsRoot, { mode: 0o700 })`, matching the 0700 directory mode here verbatim.

**Analog 2 — owner + mode-bit permission refusal (D-07):** `src/server/patch-snapshot.ts:280-287`
```typescript
private async verifyRoot(): Promise<void> {
  try {
    const info = await stat(this.root);
    if (!info.isDirectory() || info.isSymbolicLink() || this.disposed
        || (typeof process.getuid === 'function' && info.uid !== process.getuid())
        || (info.mode & 0o022) !== 0) {
      this.fail();
    }
  } catch {
    this.fail();
  }
}
```
and the file-level check at `src/server/patch-snapshot.ts:334`:
```typescript
if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o022) !== 0) this.fail();
```
This is the closest existing "refuse on widened permissions + owner mismatch" check in the codebase. D-07 is stricter than `0o022` (group/other *write*) — it must reject ANY group/other bits, so use `(info.mode & 0o077) !== 0` for the directory (reject anything beyond owner rwx, i.e. not exactly `0o700`) and `(info.mode & 0o077) !== 0` for the file (reject anything beyond owner rw, i.e. not exactly `0o600`), plus the same `process.getuid`-guarded owner check. Fail closed (treat as "no live session", same as D-08's stale-pid handling) rather than throwing — the discovery module should skip/remove the descriptor rather than crash.

**Analog 3 — atomic temp-write + fsync + rename (D-06):** `src/server/draft-store.ts:159-186` (`commit`) — reuse directly, do not reinvent:
```typescript
const temporaryPath = join(directory, `.${key}.${randomUUID()}.tmp`);
let handle: DraftFileHandle | undefined;
let renamed = false;
try {
  await fileSystem.mkdir(directory);
  handle = await fileSystem.open(temporaryPath, 'wx', 0o600);
  await handle.writeFile(bytes);
  await handle.sync();
  await handle.close();
  handle = undefined;
  await fileSystem.rename(temporaryPath, canonicalPath);
  renamed = true;
  try { await fileSystem.syncDirectory(dirname(canonicalPath)); }
  catch (error) { if (!isUnsupportedDirectorySync(error)) throw error; }
} catch {
  if (handle !== undefined) { try { await handle.close(); } catch { /* ... */ } }
  if (!renamed) { try { await fileSystem.unlink(temporaryPath); } catch { /* ... */ } }
  throw new DraftStoreError('Draft persistence failed.');
}
```
Also see `src/server/support-store.ts:113-128` (`writeAtomic`) for the same shape using `O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW` plus an explicit `chmod(temporaryPath, mode)` before rename — prefer this variant since it defends against a pre-existing file at the temp path and pins the mode even if the umask would have widened it.

**Descriptor removal (D-08):** model on `support-store.ts`'s `unlink(...).catch(() => undefined)` best-effort cleanup; hook the removal into `src/cli/run.ts`'s existing `createShutdownController` `closeListener`/`reportError` callbacks (see `launchAttachedSession` below) so Finish, cancel, SIGINT, and fatal error all funnel through the one shutdown path that already exists.

---

### `src/server/agent-security.ts` (or security.ts addition) — agent-token auth boundary (D-03, D-04)

**Analog:** `src/server/security.ts:62-65` (route-class carve-out) and `94-174` (`registerSessionSecurity`'s `onRequest` hook)
```typescript
// The rendered Markdown preview's relative images ... matches only the image content route
// so no other /api/* path accepts a query-string token.
const IMAGE_ROUTE_PATTERN = /^\/api\/files\/[^/?]+\/image(?:\?.*)?$/u;
...
const authorized = hasBearerToken(request, expectedToken)
  || (IMAGE_ROUTE_PATTERN.test(request.url) && hasImageRouteQueryToken(request, expectedToken));
if (isApiRequest(request) && !authorized) {
  deny(reply, 401, 'token-mismatch');
  return;
}
```
This is the file's existing precedent for "one route class gets a different auth rule than the rest of `/api/*`". D-03/D-04 extend the same `onRequest` hook (per Claude's Discretion, the sibling-check-inside-`registerSessionSecurity` option is the lower-risk pick: it keeps "exactly one token class checked per request" enforceable in one place) with:
```typescript
const AGENT_ROUTE_PATTERN = /^\/api\/agent\/(?:[^/?]+)(?:\?.*)?$/u;
...
const isAgentRoute = AGENT_ROUTE_PATTERN.test(request.url);
const authorized = isAgentRoute
  ? hasBearerToken(request, expectedAgentToken)
  : hasBearerToken(request, expectedToken) || (IMAGE_ROUTE_PATTERN.test(request.url) && hasImageRouteQueryToken(request, expectedToken));
```
Reuse `tokenMatches`/`hasBearerToken` (lines 68-77) unchanged against a second `Buffer` (`expectedAgentToken`), and reuse the existing `deny(reply, 401, 'token-mismatch')` call (D-04: same generic body/status, no new reason string needs to leak token-class info — keep `'token-mismatch'` for both, do not add a distinguishing reason).

**Error handling pattern:** reuse `REQUEST_UNAVAILABLE_ERROR` / `deny()` verbatim (`security.ts:97-104`) — no new error shape.

---

### `src/server/routes.ts` — `GET /api/agent/session` (D-13)

**Analog:** `src/server/routes.ts:149-163` (`/api/review-completion`)
```typescript
if (capabilities.attachedCompletion !== undefined) {
  app.get<{ Querystring: Record<string, never> }>(
    '/api/review-completion',
    { schema: { querystring: EMPTY_QUERY_SCHEMA } },
    async (request, reply) => {
      if (
        Object.keys(request.query).length !== 0
        || request.body !== undefined
        || request.headers['content-length'] !== undefined
        || request.headers['content-type'] !== undefined
      ) {
        return unavailable(reply, 400);
      }
      return AttachedCompletionStatusSchema.parse(capabilities.attachedCompletion!.status());
    },
  );
```
`GET /api/agent/session` is registered the same way, gated on a new optional `capabilities.agentSession` field, with the identical no-query/no-body/no-content-type guard. Map `AttachedCompletionCoordinator.status().kind` (`'waiting' | 'finishing' | 'completed'`, `src/server/attached-completion.ts:11,46`) to D-13's `'active' | 'finishing' | 'ended'` (`waiting→active`, `finishing→finishing`, `completed→ended`).

**Response schema analog:** `src/contracts/api.ts:348-357` (`AttachedCompletionStatusSchema`, discriminated-union-by-`kind` style) — but D-13 wants a flat object (`{ sessionId, mode, status }`), so model it closer to `PatchStatusResponseSchema` (`src/contracts/api.ts:504`) or `SessionResponseSchema` (458) — a single `strictObject` with a `status: z.enum(['active', 'finishing', 'ended'])` field rather than a discriminated union, since `sessionId`/`mode` are present in every status.

---

### `src/server/capabilities.ts` — thread agent token / descriptor into capability registry

**Analog:** existing optional capability fields already threaded this way — `SupportCapability | undefined` and `AttachedCompletionOptions` (see `CapabilityRegistryOptions`/`AttachedCompletionOptions` types, and their consumption in `createCapabilityRegistry`/`createExactPatchCapabilityRegistry`/etc., `capabilities.ts` top-of-file type block and the four `create*CapabilityRegistry` functions). Add a sibling `agentSession?: Readonly<{ sessionId: string; mode: PinnedComparison['range']['kind'] | ...; status(): 'active'|'finishing'|'ended' }>` field following the same optional-field, constructor-injected pattern as `attachedCompletion`.

---

### `src/cli/run.ts` — `launchAttachedSession` (D-02, D-06, D-08, D-10)

**Analog:** same function, `src/cli/run.ts:977-1056`
```typescript
const token = randomBytes(32).toString('base64url');
const storageScope = `agent-${randomBytes(16).toString('hex')}`;
app = await createApp(token, { coordinator, storageScope, deliver: ... }, revealDraftFile);
...
const url = `http://${authority}/#token=${token}`;
output(url);
output(browserFallback);
await openBrowser(url);
```
Mint the agent token the same way (`randomBytes(32).toString('base64url')`, independent call — D-03 requires it never be derived from the browser token, exactly mirroring how `storageScope` is already independently minted alongside `token` here). Write the descriptor (via the new `session-descriptor.ts` writer) right after `app.bindSessionSecurity(...)` once the real port is known, and register its removal inside the existing `createShutdownController`'s `closeListener`/on-settle paths (lines 997-1010) so no new shutdown wiring is needed. D-10's extra stderr line is a second `output(...)` call immediately after the existing `output(url)` / `output(browserFallback)` pair (lines 1032-1033) — same `output` function, same call shape, gated on whether the request had `conversation: true` (D-02: the flag must already have reached this function through the capability wiring — thread it through the same `createApp(...)` parameter list that already carries `attachedCompletion`).

---

### `src/cli/session-discovery.ts` (new library module, D-11, D-12)

**Analog 1 — repo-root resolution reuse (D-12):** `src/git/repository.ts:134-178` (`discoverGitRepository`) — call this existing function (already used by `run.ts` at lines 1193/1227 via `discoverGitRepository(options.cwd, runner, activeGit.signal)`) rather than reimplementing `git rev-parse --show-toplevel`; discovery must run it from `process.cwd()` the same way `run.ts` does.

**Analog 2 — lstat-guarded, best-effort read of a small JSON state file:** `src/server/support-store.ts:99-104` (`load`)
```typescript
const load = async (): Promise<SupportStateV1 | undefined> => {
  try {
    const entry = await fileSystem.lstat(canonicalPath);
    if (entry.isSymbolicLink() || !entry.isFile()) return undefined;
    return SupportStateV1Schema.parse(JSON.parse((await fileSystem.readFile(canonicalPath)).toString('utf8')));
  } catch { return undefined; }
};
```
Each candidate file under `.loopnote/sessions/*.json` is read this way, with the `session-descriptor.ts` reader's extra owner/mode checks (D-07) layered in; a descriptor that fails parsing, perms, or whose `pid` (`process.kill(pid, 0)` liveness probe) is dead is treated as `undefined`/absent and removed (D-08), not surfaced as an error.

**Resolution order (D-11):** `--session <id>` flag → `LOOPNOTE_SESSION` (via `RENAME_MAP.envPrefix`, `src/domain/product-identity.ts:86`, i.e. `process.env[`${RENAME_MAP.envPrefix}SESSION`]`, the same `${RENAME_MAP.envPrefix}X` lookup style already used at `src/server/app.ts:63` and `src/cli/run.ts:1500`) → the single live descriptor in the resolved repo's `.loopnote/sessions/`. Zero/multiple candidates produce a typed error listing `{ id, mode, startedAt, pid }` per descriptor — model the error type on `LaunchError` (`src/cli/run.ts`, used throughout for fatal CLI launch failures with a `kind` + message + `recovery`).

---

## Shared Patterns

### Atomic 0600/0700 file-and-directory write
**Source:** `src/server/draft-store.ts:159-186` (temp-write/fsync/rename), `src/server/support-store.ts:113-128` (O_EXCL + explicit chmod variant), `src/server/export-store.ts:184-195` (0700 directory create via `managedDirectory`)
**Apply to:** `session-descriptor.ts` writer.

### Owner + mode-bit permission refusal on read
**Source:** `src/server/patch-snapshot.ts:280-287,334` (`info.uid !== process.getuid()` + `(info.mode & 0o022) !== 0`, fail-closed via `this.fail()`)
**Apply to:** `session-descriptor.ts` reader / `session-discovery.ts` candidate filtering — tighten the mask to `0o077` to match D-07's exact 0600/0700 requirement.

### Generic deny body / single-token-class-per-request
**Source:** `src/server/security.ts:97-104` (`REQUEST_UNAVAILABLE_ERROR`), `62-65` + `141-144` (route-class carve-out inside the one `onRequest` hook)
**Apply to:** `/api/agent/*` auth boundary — no new error shape, no oracle (D-04).

### `${RENAME_MAP.envPrefix}X` env var / `RENAME_MAP.repoStateDir` managed root
**Source:** `src/domain/product-identity.ts:86,90`; consumers at `src/server/app.ts:63`, `src/cli/run.ts:1500`, `src/server/draft-loader.ts:9`, `src/server/export-store.ts` (`join(root, RENAME_MAP.repoStateDir...)`)
**Apply to:** `LOOPNOTE_SESSION` env var (D-11) and `.loopnote/sessions/` root (D-06) — reuse the constants, never hardcode `.loopnote`/`LOOPNOTE_`.

### Capability-gated optional route + optional capability field
**Source:** `src/server/routes.ts:149-163` (`if (capabilities.attachedCompletion !== undefined) { app.get(...) }`), `src/server/capabilities.ts` optional-field threading
**Apply to:** `GET /api/agent/session` + its `capabilities.agentSession` field.

### Shutdown-controller-owned cleanup
**Source:** `src/cli/run.ts:997-1010` (`createShutdownController({ abortActiveWork, closeListener, setExitStatus, reportError })`)
**Apply to:** descriptor removal on Finish/cancel/SIGINT/fatal-error (D-08) — one hook, not four separate call sites.

## No Analog Found

None — every file in this phase has at least a role-match analog in the current tree; the descriptor writer/reader and the discovery module are composed from 2-3 existing analogs each rather than a single one-to-one match, since no prior feature combined atomic 0600 writes with owner/mode-bit read validation under the repo's managed `.loopnote/` root.

## Metadata

**Analog search scope:** `src/server/` (security, draft-store, support-store, export-store, patch-snapshot, attached-completion, app, capabilities, routes), `src/cli/run.ts`, `src/contracts/` (request.ts, api.ts), `src/git/repository.ts`, `src/domain/product-identity.ts`, `tests/unit/`, `tests/api/`, `tests/cli/`, `tests/e2e/`
**Files scanned:** ~20 source files, ~8 test files
**Pattern extraction date:** 2026-12-02
