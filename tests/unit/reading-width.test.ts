import { describe, expect, test } from 'vitest';

import { cycleReadingWidth, measureFor, READING_WIDTH_PRESETS } from '../../src/web/model/reading-width.js';

describe('READING_WIDTH_PRESETS', () => {
  test('lists exactly narrow, comfortable, wide, full in that order with their em measures and labels', () => {
    expect(READING_WIDTH_PRESETS.map((entry) => entry.id)).toEqual(['narrow', 'comfortable', 'wide', 'full']);
    expect(READING_WIDTH_PRESETS.find((entry) => entry.id === 'narrow')).toMatchObject({ measure: '28em', label: '~60 chars' });
    expect(READING_WIDTH_PRESETS.find((entry) => entry.id === 'comfortable')).toMatchObject({ measure: '35em', label: '~75 chars' });
    expect(READING_WIDTH_PRESETS.find((entry) => entry.id === 'wide')).toMatchObject({ measure: '44em', label: '~95 chars' });
    const full = READING_WIDTH_PRESETS.find((entry) => entry.id === 'full');
    expect(full?.measure).toBeUndefined();
  });
});

describe('cycleReadingWidth', () => {
  test('advances one step forward through the ordered presets', () => {
    expect(cycleReadingWidth('narrow')).toBe('comfortable');
    expect(cycleReadingWidth('comfortable')).toBe('wide');
    expect(cycleReadingWidth('wide')).toBe('full');
  });

  test('wraps from full back to narrow', () => {
    expect(cycleReadingWidth('full')).toBe('narrow');
  });
});

describe('measureFor', () => {
  test('resolves the em measure for a capped preset', () => {
    expect(measureFor('comfortable')).toBe('35em');
  });

  test('is undefined for full (no max-width cap)', () => {
    expect(measureFor('full')).toBeUndefined();
  });
});
