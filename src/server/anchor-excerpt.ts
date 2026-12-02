const MAX_EXCERPT_LINE_CHARS = 2_000;

export type AnchorExcerpt = Readonly<{
  readonly startLine: number;
  readonly lines: readonly string[];
}>;

/**
 * Slices a ±5-line window (widened from `buildDurableAnchor`'s ±3 context window) around an
 * already-resolved anchor out of already-decoded, frozen source text. This function performs
 * no file access of its own — callers supply text already read from the same frozen source
 * `verifyAnchor` reads (`readAnchorSide`), which is what keeps the excerpt structurally
 * incapable of showing different bytes than verification saw (D-06).
 */
export function buildAnchorExcerpt(input: Readonly<{
  readonly text: string;
  readonly line: number;
  readonly endLine?: number;
}>): AnchorExcerpt {
  const lines = input.text.split(/\r\n|\n/u);
  const lastLine = input.endLine ?? input.line;
  const first = Math.max(1, input.line - 5);
  const last = Math.min(lines.length, lastLine + 5);
  const slice = lines.slice(first - 1, last).map((text) =>
    text.length > MAX_EXCERPT_LINE_CHARS ? `${text.slice(0, MAX_EXCERPT_LINE_CHARS)}…` : text,
  );
  return Object.freeze({ startLine: first, lines: Object.freeze(slice) });
}
