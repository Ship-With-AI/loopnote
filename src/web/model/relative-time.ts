/**
 * Formats the age between `createdAt` and an explicit `now` into one of the
 * five relative-time buckets locked by 29-UI-SPEC.md § Relative Time
 * Formatter. Both the timestamp and the current time are explicit
 * parameters — there is no hidden clock read — which is what keeps this
 * function unit-testable without fake timers and reusable by every
 * consumer of the shared ticker (`useRelativeTimeTicker.ts`), which is the
 * one place that actually reads the clock.
 *
 * | Age         | Output                                  |
 * |-------------|------------------------------------------|
 * | < 10 s      | `just now`                               |
 * | 10 – 59 s   | `{n} s ago`, n rounded down to a multiple of 5 |
 * | 60 s – 59 min | `{n} min ago`                           |
 * | 1 – 23 h    | `{n} h ago`                              |
 * | >= 24 h     | `{n} d ago`                              |
 *
 * Every boundary is exact on both sides: at 9.999s this is `just now`, at
 * 10s it is `10 s ago`; at 59.999min this is `59 min ago`, at 60min it is
 * `1 h ago`; and so on through the 60s and 24h boundaries. No dependency is
 * added for this — the bucket table is ~15 lines of branching
 * (29-RESEARCH.md Package Legitimacy Audit).
 */
export function formatRelativeTime(createdAt: string, now: Date): string {
  const ageSeconds = Math.max(0, (now.getTime() - new Date(createdAt).getTime()) / 1000);

  if (ageSeconds < 10) return 'just now';
  if (ageSeconds < 60) return `${Math.floor(ageSeconds / 5) * 5} s ago`;

  const ageMinutes = ageSeconds / 60;
  if (ageMinutes < 60) return `${Math.floor(ageMinutes)} min ago`;

  const ageHours = ageMinutes / 60;
  if (ageHours < 24) return `${Math.floor(ageHours)} h ago`;

  const ageDays = ageHours / 24;
  return `${Math.floor(ageDays)} d ago`;
}
