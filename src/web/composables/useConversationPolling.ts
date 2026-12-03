import type { Ref } from 'vue';

import type { ConversationRevisionProbeResponse } from '../../contracts/api.js';

/**
 * D-07's two-second conversation poll, shaped like the three shipped
 * visibility-gated interval quartets (`startPatchStatus`/`startSupportStatus`/
 * `startWorktreeIndicator` in `App.vue`) but extracted into a composable
 * because this loop owns two requests and a short-circuit rather than one
 * plain refresh (29-PATTERNS.md § Visibility-gated polling — recorded
 * deviation).
 *
 * This composable owns only the interval, the `visibilitychange` listener and
 * their teardown — it never reaches into application state (`ReviewDraftState`,
 * `WorkspaceController`) directly. Every tick calls the injected cheap
 * revision probe (`getRevision`, the session-client method plan 29-01 added)
 * and hands the result to `onTick`, which decides — in `App.vue`, where the
 * review/workspace state lives — whether a full draft read and merge are
 * needed. Neither this composable nor `onTick` may call the network
 * directly: every read goes through a session-client method.
 */
export interface UseConversationPollingOptions {
  /** D-11: no interval is ever created while this is false. */
  readonly enabled: Ref<boolean>;
  /** The cheap revision probe — `sessionClient.getConversationRevision`. */
  readonly getRevision: () => Promise<ConversationRevisionProbeResponse>;
  /**
   * Invoked once per tick with the probe result. `forceRefresh` is `true`
   * exactly once per visibility transition to `visible` — the signal that a
   * full draft read must happen regardless of what the probe answered, so a
   * change missed while hidden is never stranded.
   */
  readonly onTick: (
    probe: ConversationRevisionProbeResponse,
    forceRefresh: boolean,
  ) => void | Promise<void>;
  /** D-07's cadence; overridable only for tests. */
  readonly intervalMs?: number;
}

export interface UseConversationPollingResult {
  start(): void;
  stop(): void;
}

export function useConversationPolling(
  options: UseConversationPollingOptions,
): UseConversationPollingResult {
  const intervalMs = options.intervalMs ?? 2_000;
  let timer: number | undefined;

  async function runTick(forceRefresh: boolean): Promise<void> {
    if (!options.enabled.value) return;
    try {
      const probe = await options.getRevision();
      await options.onTick(probe, forceRefresh);
    } catch {
      // D-07: a failed tick is silent; the next tick retries.
    }
  }

  function tickWhenVisible(): void {
    if (document.visibilityState === 'visible') void runTick(false);
  }

  // The visibility transition gets its own listener (not a resume of the
  // interval tick) because it must force the unconditional draft read that
  // a normal tick's probe short-circuit would otherwise skip.
  function refreshOnVisible(): void {
    if (document.visibilityState === 'visible') void runTick(true);
  }

  function start(): void {
    if (!options.enabled.value) return; // D-11
    document.addEventListener('visibilitychange', refreshOnVisible);
    timer = window.setInterval(tickWhenVisible, intervalMs);
  }

  function stop(): void {
    document.removeEventListener('visibilitychange', refreshOnVisible);
    if (timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    }
  }

  return { start, stop };
}
