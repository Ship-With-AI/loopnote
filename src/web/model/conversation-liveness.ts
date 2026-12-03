import type { ConversationLiveness } from '../../contracts/api.js';
import { formatRelativeTime } from './relative-time.js';

/**
 * Derives the status-bar liveness item from the Phase 28 payload
 * (`GET /api/conversation/liveness`, `ConversationLivenessSchema` in
 * `src/contracts/api.ts`), the consecutive liveness-fetch failure count and
 * an explicit clock — never a field read anywhere else in the app
 * (29-UI-SPEC.md § Agent Liveness, Gap 2: a field rename on Phase 28's side
 * is a one-line change only if this module stays the single seam).
 *
 * Five renderable states, matching 29-UI-SPEC.md's four approved copy
 * strings plus the "render nothing" pre-payload case:
 *
 * | `kind`             | Rendered as                                             |
 * |--------------------|----------------------------------------------------------|
 * | `none`             | nothing (before the first successful payload)            |
 * | `listening`        | `Agent listening · checked {relative}`                   |
 * | `not-listening`    | `Agent not listening (last checked {relative})`          |
 * | `never-connected`  | `Agent hasn't connected yet`                             |
 * | `unavailable`      | `Agent status unavailable` (3+ consecutive fetch failures)|
 *
 * `relative` already carries the shared formatter's own trailing "ago" (or
 * "just now") — the copy table's `{relative} ago` placeholder is the
 * formatter's bucket value, not a second "ago" appended on top of it
 * (`formatRelativeTime('...', now)` already returns `"12 s ago"` /
 * `"just now"`).
 */
export type LivenessDisplay =
  | { readonly kind: 'none' }
  | { readonly kind: 'listening'; readonly label: string; readonly title: string; readonly relative: string }
  | { readonly kind: 'not-listening'; readonly label: string; readonly title: string; readonly relative: string }
  | { readonly kind: 'never-connected'; readonly label: string }
  | { readonly kind: 'unavailable'; readonly label: string };

export type LivenessAnnouncement =
  | { readonly kind: 'listening' }
  | { readonly kind: 'not-listening'; readonly relative: string }
  | { readonly kind: 'never-connected' };

const LISTENING_WINDOW_MS = 2 * 60 * 1000;
const FAILURE_THRESHOLD = 3;

/**
 * `payload` is `undefined` before the first successful fetch ever resolves
 * for this session — distinct from a `ConversationLiveness` value whose
 * `lastCheckedAt` is absent (never-connected, a fact Phase 28 can report).
 */
export function deriveLivenessDisplay(
  payload: ConversationLiveness | undefined,
  consecutiveFailures: number,
  now: Date,
): LivenessDisplay {
  if (payload === undefined) return { kind: 'none' };

  if (consecutiveFailures >= FAILURE_THRESHOLD) {
    return { kind: 'unavailable', label: 'Agent status unavailable' };
  }

  if (payload.lastCheckedAt === undefined) {
    return { kind: 'never-connected', label: 'Agent hasn’t connected yet' };
  }

  const relative = formatRelativeTime(payload.lastCheckedAt, now);
  const title = new Date(payload.lastCheckedAt).toLocaleString();
  const ageMs = now.getTime() - new Date(payload.lastCheckedAt).getTime();
  const listening = payload.inFlight > 0 || ageMs < LISTENING_WINDOW_MS;

  return listening
    ? { kind: 'listening', label: `Agent listening · checked ${relative}`, title, relative }
    : { kind: 'not-listening', label: `Agent not listening (last checked ${relative})`, title, relative };
}

/**
 * Pure transition detection over two successive `deriveLivenessDisplay`
 * results, kept separate from the derivation itself so the announcement
 * decision is unit-testable rather than buried in a watcher
 * (29-RESEARCH.md Pitfall 10). Reports a change only on an actual
 * listening-state flip, and the never-connected announcement only on the
 * transition *into* that state — calling this every tick with an
 * evolving `previous` naturally caps it at most once per session, since
 * `lastCheckedAt` never reverts to absent once a payload has set it.
 */
export function detectLivenessTransition(
  previous: LivenessDisplay | undefined,
  next: LivenessDisplay,
): LivenessAnnouncement | undefined {
  if (next.kind === 'never-connected' && previous?.kind !== 'never-connected') {
    return { kind: 'never-connected' };
  }

  const prevListening =
    previous?.kind === 'listening' ? true : previous?.kind === 'not-listening' ? false : undefined;
  if (next.kind !== 'listening' && next.kind !== 'not-listening') return undefined;
  const nextListening = next.kind === 'listening';
  if (prevListening === nextListening) return undefined;

  return nextListening ? { kind: 'listening' } : { kind: 'not-listening', relative: next.relative };
}
