import { describe, expect, it } from 'vitest';

import type { ConversationLiveness } from '../../src/contracts/api.js';
import {
  deriveLivenessDisplay,
  detectLivenessTransition,
  type LivenessDisplay,
} from '../../src/web/model/conversation-liveness.js';

const NOW = new Date('2026-12-03T12:00:00.000Z');

function livenessPayload(overrides: Partial<ConversationLiveness> = {}): ConversationLiveness {
  return {
    inFlight: 0,
    threads: [],
    ...overrides,
  };
}

function isoAgo(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

describe('deriveLivenessDisplay', () => {
  it('reports "none" before the first successful payload, regardless of failure count', () => {
    expect(deriveLivenessDisplay(undefined, 0, NOW)).toEqual({ kind: 'none' });
    expect(deriveLivenessDisplay(undefined, 5, NOW)).toEqual({ kind: 'none' });
  });

  it('reports "never-connected" when lastCheckedAt has never been seen', () => {
    const display = deriveLivenessDisplay(livenessPayload(), 0, NOW);
    expect(display).toEqual({ kind: 'never-connected', label: 'Agent hasn’t connected yet' });
  });

  it('reports listening while a wait is in flight, even with an old lastCheckedAt', () => {
    const display = deriveLivenessDisplay(
      livenessPayload({ inFlight: 1, lastCheckedAt: isoAgo(10 * 60 * 1000) }),
      0,
      NOW,
    );
    expect(display.kind).toBe('listening');
  });

  it('reports listening when the last check is inside the two-minute window (no wait in flight)', () => {
    const display = deriveLivenessDisplay(
      livenessPayload({ lastCheckedAt: isoAgo(119_000) }),
      0,
      NOW,
    );
    expect(display).toMatchObject({ kind: 'listening', label: 'Agent listening · checked 1 min ago' });
  });

  it('reports not-listening exactly at the two-minute threshold', () => {
    const display = deriveLivenessDisplay(
      livenessPayload({ lastCheckedAt: isoAgo(120_000) }),
      0,
      NOW,
    );
    expect(display).toMatchObject({
      kind: 'not-listening',
      label: 'Agent not listening (last checked 2 min ago)',
    });
  });

  it('reports not-listening beyond the two-minute threshold', () => {
    const display = deriveLivenessDisplay(
      livenessPayload({ lastCheckedAt: isoAgo(5 * 60 * 1000) }),
      0,
      NOW,
    );
    expect(display).toMatchObject({ kind: 'not-listening' });
  });

  it('keeps the last known state at one or two consecutive failures', () => {
    const oneFailure = deriveLivenessDisplay(
      livenessPayload({ lastCheckedAt: isoAgo(5_000) }),
      1,
      NOW,
    );
    const twoFailures = deriveLivenessDisplay(
      livenessPayload({ lastCheckedAt: isoAgo(5_000) }),
      2,
      NOW,
    );
    expect(oneFailure.kind).toBe('listening');
    expect(twoFailures.kind).toBe('listening');
  });

  it('degrades to unavailable after three consecutive failures', () => {
    const display = deriveLivenessDisplay(
      livenessPayload({ lastCheckedAt: isoAgo(5_000) }),
      3,
      NOW,
    );
    expect(display).toEqual({ kind: 'unavailable', label: 'Agent status unavailable' });
  });

  it('resets out of unavailable once the failure count drops back to zero', () => {
    const degraded = deriveLivenessDisplay(livenessPayload({ lastCheckedAt: isoAgo(5_000) }), 3, NOW);
    const recovered = deriveLivenessDisplay(livenessPayload({ lastCheckedAt: isoAgo(5_000) }), 0, NOW);
    expect(degraded.kind).toBe('unavailable');
    expect(recovered.kind).toBe('listening');
  });

  it('carries the exact-time title for listening and not-listening but never for never-connected or unavailable', () => {
    const listening = deriveLivenessDisplay(livenessPayload({ lastCheckedAt: isoAgo(5_000) }), 0, NOW);
    const notListening = deriveLivenessDisplay(
      livenessPayload({ lastCheckedAt: isoAgo(5 * 60 * 1000) }),
      0,
      NOW,
    );
    expect('title' in listening).toBe(true);
    expect('title' in notListening).toBe(true);
    expect('title' in deriveLivenessDisplay(livenessPayload(), 0, NOW)).toBe(false);
    expect('title' in deriveLivenessDisplay(livenessPayload({ lastCheckedAt: isoAgo(5_000) }), 3, NOW)).toBe(
      false,
    );
  });
});

describe('detectLivenessTransition', () => {
  const listening: LivenessDisplay = {
    kind: 'listening',
    label: 'Agent listening · checked just now',
    title: 'irrelevant',
    relative: 'just now',
  };
  const notListening: LivenessDisplay = {
    kind: 'not-listening',
    label: 'Agent not listening (last checked 4 min ago)',
    title: 'irrelevant',
    relative: '4 min ago',
  };
  const neverConnected: LivenessDisplay = { kind: 'never-connected', label: 'Agent hasn’t connected yet' };

  it('reports a listening transition when the state flips from not-listening to listening', () => {
    expect(detectLivenessTransition(notListening, listening)).toEqual({ kind: 'listening' });
  });

  it('reports a not-listening transition when the state flips from listening to not-listening', () => {
    expect(detectLivenessTransition(listening, notListening)).toEqual({
      kind: 'not-listening',
      relative: '4 min ago',
    });
  });

  it('reports no transition when the listening state does not flip', () => {
    expect(detectLivenessTransition(listening, listening)).toBeUndefined();
    expect(detectLivenessTransition(notListening, notListening)).toBeUndefined();
  });

  it('reports the never-connected transition the first time it is seen', () => {
    expect(detectLivenessTransition(undefined, neverConnected)).toEqual({ kind: 'never-connected' });
    expect(detectLivenessTransition({ kind: 'none' }, neverConnected)).toEqual({ kind: 'never-connected' });
  });

  it('reports the never-connected transition at most once per session', () => {
    expect(detectLivenessTransition(neverConnected, neverConnected)).toBeUndefined();
  });

  it('reports no transition when neither state is a listening/not-listening fact', () => {
    expect(detectLivenessTransition({ kind: 'none' }, { kind: 'unavailable', label: 'Agent status unavailable' })).toBeUndefined();
  });
});
