import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatRelativeTime } from '../../src/web/model/relative-time.js';
import { useRelativeTimeTicker } from '../../src/web/composables/useRelativeTimeTicker.js';

const BASE = new Date('2026-07-21T00:10:00.000Z');

function createdAtSecondsAgo(seconds: number): string {
  return new Date(BASE.getTime() - seconds * 1000).toISOString();
}

describe('formatRelativeTime', () => {
  it('reads "just now" for anything under ten seconds', () => {
    expect(formatRelativeTime(createdAtSecondsAgo(0), BASE)).toBe('just now');
    expect(formatRelativeTime(createdAtSecondsAgo(9.999), BASE)).toBe('just now');
  });

  it('switches to the seconds bucket exactly at ten seconds, rounded down to a multiple of five', () => {
    expect(formatRelativeTime(createdAtSecondsAgo(10), BASE)).toBe('10 s ago');
    expect(formatRelativeTime(createdAtSecondsAgo(23), BASE)).toBe('20 s ago');
    expect(formatRelativeTime(createdAtSecondsAgo(25), BASE)).toBe('25 s ago');
    expect(formatRelativeTime(createdAtSecondsAgo(59.999), BASE)).toBe('55 s ago');
  });

  it('switches to the minutes bucket exactly at sixty seconds', () => {
    expect(formatRelativeTime(createdAtSecondsAgo(60), BASE)).toBe('1 min ago');
    expect(formatRelativeTime(createdAtSecondsAgo(60 * 59.999), BASE)).toBe('59 min ago');
  });

  it('switches to the hours bucket exactly at sixty minutes', () => {
    expect(formatRelativeTime(createdAtSecondsAgo(60 * 60), BASE)).toBe('1 h ago');
    expect(formatRelativeTime(createdAtSecondsAgo(60 * 60 * 23.999), BASE)).toBe('23 h ago');
  });

  it('switches to the days bucket exactly at twenty-four hours', () => {
    expect(formatRelativeTime(createdAtSecondsAgo(60 * 60 * 24), BASE)).toBe('1 d ago');
    expect(formatRelativeTime(createdAtSecondsAgo(60 * 60 * 24 * 9), BASE)).toBe('9 d ago');
  });

  it('never reads a hidden clock — the same timestamp yields a different bucket only when `now` moves', () => {
    const createdAt = createdAtSecondsAgo(5);
    expect(formatRelativeTime(createdAt, BASE)).toBe('just now');
    expect(formatRelativeTime(createdAt, new Date(BASE.getTime() + 60_000))).toBe('1 min ago');
  });
});

describe('useRelativeTimeTicker', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts exactly one interval across several consumers, and stops it only once every consumer has released', () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

    const first = useRelativeTimeTicker();
    const second = useRelativeTimeTicker();
    const third = useRelativeTimeTicker();

    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    const before = first.now.value.getTime();
    vi.advanceTimersByTime(5_000);
    expect(first.now.value.getTime()).toBeGreaterThan(before);
    expect(second.now.value.getTime()).toBe(first.now.value.getTime());

    first.release();
    expect(clearIntervalSpy).not.toHaveBeenCalled();
    second.release();
    expect(clearIntervalSpy).not.toHaveBeenCalled();
    third.release();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

    // Releasing an already-released ticker handle is a no-op, not a double
    // decrement — proven by a fresh consumer starting a fresh interval.
    third.release();
    useRelativeTimeTicker();
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);

    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  });
});
