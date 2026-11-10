/**
 * D-02: the four adjustable reading-width presets for rendered Markdown. Measures are
 * `em`-based (never `ch`, per the locked decision) so they resolve against the
 * `.rendered-markdown__doc`'s own 14px prose font size.
 */
export type ReadingWidthPreset = 'narrow' | 'comfortable' | 'wide' | 'full';

export type ReadingWidthPresetEntry = Readonly<{
  id: ReadingWidthPreset;
  measure?: string;
  label: string;
}>;

/**
 * D-02: ordered Narrow → Comfortable (default) → Wide → Full presets, each with its
 * `em` measure (`undefined` for Full — no `max-width` cap) and an approximate
 * characters-per-line label at the 14px prose size.
 */
export const READING_WIDTH_PRESETS: readonly ReadingWidthPresetEntry[] = Object.freeze([
  Object.freeze({ id: 'narrow', measure: '28em', label: '~60 chars' }),
  Object.freeze({ id: 'comfortable', measure: '35em', label: '~75 chars' }),
  Object.freeze({ id: 'wide', measure: '44em', label: '~95 chars' }),
  Object.freeze({ id: 'full', label: 'no limit' }),
]);

/**
 * D-02: the `max-width` measure for `preset`, or `undefined` for Full (the rendered
 * column then stretches to the pane's full width).
 */
export function measureFor(preset: ReadingWidthPreset): string | undefined {
  return READING_WIDTH_PRESETS.find((entry) => entry.id === preset)?.measure;
}

/**
 * D-02: advances `current` one step through `READING_WIDTH_PRESETS`, wrapping from Full
 * back to Narrow. Backs both the editor-title menu's selection order and the `⌥Z`
 * shortcut/status-bar click's cycling behavior.
 */
export function cycleReadingWidth(current: ReadingWidthPreset): ReadingWidthPreset {
  const index = READING_WIDTH_PRESETS.findIndex((entry) => entry.id === current);
  const nextIndex = (index + 1) % READING_WIDTH_PRESETS.length;
  return READING_WIDTH_PRESETS[nextIndex]!.id;
}
