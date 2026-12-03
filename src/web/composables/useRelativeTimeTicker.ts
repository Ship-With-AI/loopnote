import { ref, type Ref } from 'vue';

const TICK_INTERVAL_MS = 5_000;

const now = ref(new Date());
let intervalId: ReturnType<typeof setInterval> | undefined;
let consumerCount = 0;

export interface RelativeTimeTicker {
  readonly now: Ref<Date>;
  release(): void;
}

/**
 * One application-wide five-second clock every relative-time consumer reads
 * — never a per-component `setInterval` (29-UI-SPEC.md § Relative Time
 * Formatter: "one shared ticker drives every consumer — never a
 * per-component interval"). The underlying interval is module-scoped and
 * reference-counted: it starts on the first call here and stops once every
 * consumer has released, so mounting several consumers creates exactly one
 * interval, not one per consumer.
 *
 * Lifecycle is explicit, not hooked to `onMounted`/`onBeforeUnmount`
 * internally — the nearest shape in the repository is `useSash.ts`'s
 * explicit-teardown composable (29-PATTERNS.md records no closer analog for
 * a shared ticker). This keeps the module testable with plain function
 * calls and Vitest fake timers; a component calls `release()` from its own
 * `onBeforeUnmount`.
 */
export function useRelativeTimeTicker(): RelativeTimeTicker {
  consumerCount += 1;
  if (intervalId === undefined) {
    now.value = new Date();
    intervalId = setInterval(() => {
      now.value = new Date();
    }, TICK_INTERVAL_MS);
  }

  let released = false;
  return {
    now,
    release(): void {
      if (released) return;
      released = true;
      consumerCount = Math.max(0, consumerCount - 1);
      if (consumerCount === 0 && intervalId !== undefined) {
        clearInterval(intervalId);
        intervalId = undefined;
      }
    },
  };
}
