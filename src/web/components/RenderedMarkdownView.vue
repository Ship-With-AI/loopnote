<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, render, watch } from 'vue';
import type * as monaco from 'monaco-editor';

import type { DiffSide } from '../monaco/diff-adapter.js';
import { measureFor, type ReadingWidthPreset } from '../model/reading-width.js';
import type { WorkspaceComment, WorkspaceComposer } from '../model/workspace-state.js';
import { renderMarkdownPreview } from '../model/markdown-preview.js';
import {
  buildImageRouteUrl,
  classifyBlockChange,
  extractSourceBlocks,
  findActiveHeading,
  findNearestBlock,
  findTopmostVisibleBlock,
  shouldEmitScrollSync,
  type HeadingEntry,
} from '../model/rendered-markdown-blocks.js';
import CommentComposer from './CommentComposer.vue';
import PathText from './ui/PathText.vue';
import ReviewStateBadge from './ui/ReviewStateBadge.vue';
import RenderedOutline from './workbench/RenderedOutline.vue';

const props = withDefaults(defineProps<{
  content: string;
  side: DiffSide;
  comments: readonly WorkspaceComment[];
  composer?: WorkspaceComposer;
  mutationsLocked?: boolean;
  path: string;
  fileId: string;
  sessionToken: string;
  changes?: readonly monaco.editor.ILineChange[] | null;
  readingWidth?: ReadingWidthPreset;
}>(), {
  readingWidth: 'comfortable',
});

const emit = defineEmits<{
  add: [];
  cancel: [];
  confirmDiscard: [];
  confirmMove: [];
  activate: [side: DiffSide, line: number, endLine: number];
  keepWriting: [];
  ready: [fileId: string];
  updateText: [text: string];
  scrolledToBlock: [range: { start: number; end: number }];
  outlineUpdate: [payload: { headings: readonly HeadingEntry[]; active: HeadingEntry | undefined; folded: boolean }];
}>();

type RenderedBlockEntry = Readonly<{ element: HTMLElement; contentElement: HTMLElement; start: number; end: number }>;

const scroller = ref<HTMLElement>();
const doc = ref<HTMLElement>();
const measure = computed(() => measureFor(props.readingWidth));
const blocks = ref<RenderedBlockEntry[]>([]);
const headingBlocks = computed(() => blocks.value.filter((block) => /^H[1-6]$/u.test(block.contentElement.tagName)));
const headings = computed<readonly HeadingEntry[]>(() => headingBlocks.value.map((block) => ({
  level: Number(block.contentElement.tagName[1]),
  text: block.contentElement.textContent ?? '',
  start: block.start,
  end: block.end,
})));
/**
 * D-03: the last heading in document order whose block starts at or before `line`
 * (1-indexed, matching `comment.line`'s convention) — the section a comment or change
 * at that line belongs to.
 */
function sectionForLine(line: number): HeadingEntry | undefined {
  let current: HeadingEntry | undefined;
  for (const heading of headings.value) {
    if (heading.start + 1 <= line) current = heading;
    else break;
  }
  return current;
}
const outlineCommentCounts = computed<ReadonlyMap<number, number>>(() => {
  const counts = new Map<number, number>();
  for (const comment of props.comments) {
    if (comment.fileId !== props.fileId || comment.state !== 'open') continue;
    const section = sectionForLine(comment.line);
    if (section === undefined) continue;
    counts.set(section.start, (counts.get(section.start) ?? 0) + 1);
  }
  return counts;
});
// `props.changes` carries the full Base/Head diff array regardless of which side this pane
// renders (DiffWorkspace.vue passes the same `lineChanges` to all three mounts), so both
// dots can be classified here without new cross-component wiring.
const outlineBaseChanged = computed<ReadonlySet<number>>(() => {
  const starts = new Set<number>();
  for (const heading of headings.value) {
    if (classifyBlockChange(heading.start + 1, heading.end, 'base', props.changes ?? null) !== undefined) starts.add(heading.start);
  }
  return starts;
});
const outlineHeadChanged = computed<ReadonlySet<number>>(() => {
  const starts = new Set<number>();
  for (const heading of headings.value) {
    if (classifyBlockChange(heading.start + 1, heading.end, 'head', props.changes ?? null) !== undefined) starts.add(heading.start);
  }
  return starts;
});
const activeHeading = ref<HeadingEntry>();
const outlineFolded = ref(false);
let outlineResizeObserver: ResizeObserver | undefined;
const programmaticScrollInFlight = ref(false);
const html = computed(() => renderMarkdownPreview(props.content));

const annotationNodes: HTMLElement[] = [];
let activeButton: HTMLButtonElement | undefined;
let activeButtonBlock: HTMLElement | undefined;

function blockKindWord(element: HTMLElement): string {
  const tag = element.tagName;
  if (/^H[1-6]$/u.test(tag)) return 'heading';
  if (tag === 'LI') return 'list item';
  if (tag === 'TR') return 'table row';
  if (tag === 'CODE') return 'code block';
  if (tag === 'P') return element.closest('blockquote') !== null ? 'quote' : 'paragraph';
  return 'paragraph';
}

function removeActiveButton(): void {
  activeButton?.remove();
  activeButton = undefined;
  activeButtonBlock = undefined;
}

function showButtonFor(entry: RenderedBlockEntry): void {
  if (activeButtonBlock === entry.element) return;
  removeActiveButton();

  const sideWord = props.side === 'base' ? 'Base' : 'Head';
  const label = `Add comment · ${sideWord} · ${blockKindWord(entry.contentElement)}`;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'diff-workspace__gutter-action';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.disabled = props.mutationsLocked === true;
  button.textContent = '+';
  button.addEventListener('click', () => {
    emit('activate', props.side, entry.start + 1, entry.end);
  });
  entry.element.append(button);
  activeButton = button;
  activeButtonBlock = entry.element;
}

function hideButtonIfOutside(entry: RenderedBlockEntry, related: Node | null): void {
  if (related !== null && entry.element.contains(related)) return;
  if (activeButtonBlock === entry.element) removeActiveButton();
}

function attachBlockInteractions(entry: RenderedBlockEntry): void {
  entry.element.addEventListener('mouseenter', () => showButtonFor(entry));
  entry.element.addEventListener('mouseleave', (event) => {
    hideButtonIfOutside(entry, (event as MouseEvent).relatedTarget as Node | null);
  });
  entry.element.addEventListener('focusin', () => showButtonFor(entry));
  entry.element.addEventListener('focusout', (event) => {
    hideButtonIfOutside(entry, (event as FocusEvent).relatedTarget as Node | null);
  });
}

function clearAnnotations(): void {
  for (const node of annotationNodes) {
    render(null, node);
    node.remove();
  }
  annotationNodes.length = 0;
}

function firstOverlappingBlockIndex(line: number): number | undefined {
  const index = blocks.value.findIndex((block) => block.start + 1 <= line && line <= block.end);
  return index === -1 ? undefined : index;
}

function applyMarkers(): void {
  for (const block of blocks.value) {
    block.element.classList.remove('rendered-block--added', 'rendered-block--removed', 'rendered-block--changed');
    block.element.querySelector(':scope > .status-badge')?.remove();

    const classification = classifyBlockChange(block.start + 1, block.end, props.side, props.changes ?? null);
    if (classification === undefined) continue;

    block.element.classList.add(`rendered-block--${classification}`);
    const modifier = classification === 'removed' ? 'deleted' : classification === 'changed' ? 'modified' : 'added';
    const chip = document.createElement('span');
    chip.className = `status-badge status-badge--${modifier}`;
    chip.textContent = classification === 'added' ? 'Added' : classification === 'removed' ? 'Removed' : 'Changed';
    block.element.prepend(chip);
  }
}

function mountAnnotation(afterElement: HTMLElement): HTMLElement {
  const node = document.createElement('div');
  node.className = 'rendered-markdown__annotation';
  afterElement.after(node);
  annotationNodes.push(node);
  return node;
}

function renderAnnotations(): void {
  clearAnnotations();

  const matchingComments = props.comments.filter((comment) =>
    comment.fileId === props.fileId && comment.side === props.side && comment.status === 'verified');
  const insertAfter = new Map<number, HTMLElement>();
  const sideWord = props.side === 'base' ? 'Base' : 'Head';

  for (const comment of matchingComments) {
    const blockIndex = firstOverlappingBlockIndex(comment.line);
    if (blockIndex === undefined) continue;
    const block = blocks.value[blockIndex];
    const anchorElement = insertAfter.get(blockIndex) ?? block.element;
    const node = mountAnnotation(anchorElement);
    insertAfter.set(blockIndex, node);

    render(h('section', { class: 'conversation-card inline-accepted-comment', 'data-comment-id': comment.id }, [
      h('header', { class: 'conversation-card__header' }, [
        h('h3', { tabindex: -1, class: 'conversation-card__identity' }, [
          h(PathText, { display: props.path }),
          h('span', ` · ${sideWord} · ${blockKindWord(block.contentElement)}`),
        ]),
        h('div', { class: 'conversation-card__badges' }, [
          h(ReviewStateBadge, { kind: comment.state, label: comment.state === 'open' ? 'Open' : 'Resolved' }),
          h(ReviewStateBadge, { kind: 'verified', label: 'Verified' }),
        ]),
      ]),
      h('div', { class: 'conversation-card__body' }, [h('p', comment.body)]),
      h('footer', { class: 'conversation-card__footer' }, [h('span', { class: 'comment-badge' }, 'Saved locally')]),
    ]), node);
  }

  const composer = props.composer;
  if (composer === undefined || composer.side !== props.side) return;
  const blockIndex = firstOverlappingBlockIndex(composer.line);
  if (blockIndex === undefined) return;
  const block = blocks.value[blockIndex];
  const anchorElement = insertAfter.get(blockIndex) ?? block.element;
  const node = mountAnnotation(anchorElement);

  render(h(CommentComposer, {
    ...composer,
    path: props.path,
    mutationsLocked: props.mutationsLocked,
    onCancel: () => emit('cancel'),
    onAdd: () => emit('add'),
    onConfirmDiscard: () => emit('confirmDiscard'),
    onConfirmMove: () => emit('confirmMove'),
    onKeepWriting: () => emit('keepWriting'),
    onUpdateText: (text: string) => emit('updateText', text),
  }), node);
}

function buildBlocks(): void {
  removeActiveButton();
  clearAnnotations();

  const host = doc.value;
  if (host === undefined) return;

  const parsed = document.createElement('div');
  parsed.innerHTML = html.value;

  for (const image of parsed.querySelectorAll('img')) {
    const originalSrc = image.getAttribute('src');
    if (originalSrc === null || originalSrc === '') continue;
    image.setAttribute('src', buildImageRouteUrl(props.fileId, props.side, originalSrc, props.sessionToken));
  }

  const ranges = extractSourceBlocks(html.value);
  const matches = parsed.querySelectorAll<HTMLElement>('[data-source-start]');
  const entries: RenderedBlockEntry[] = [];
  matches.forEach((element, index) => {
    const range = ranges[index];
    if (range === undefined) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'rendered-block';
    wrapper.tabIndex = 0;
    wrapper.dataset.start = String(range.start);
    wrapper.dataset.end = String(range.end);
    element.replaceWith(wrapper);
    wrapper.appendChild(element);

    const entry: RenderedBlockEntry = { element: wrapper, contentElement: element, start: range.start, end: range.end };
    attachBlockInteractions(entry);
    entries.push(entry);
  });

  host.replaceChildren(...Array.from(parsed.childNodes));
  blocks.value = entries;
  applyMarkers();
  renderAnnotations();
  emit('ready', props.fileId);
  void nextTick(syncOutline);
}

/**
 * D-03: recomputes the active heading from each heading block's live `top` relative to
 * the scroller, and re-emits the combined outline payload (`headings`/`active`/`folded`)
 * the parent relays to `RenderedOutline.vue`/`Breadcrumbs.vue`.
 */
function syncOutline(): void {
  const host = scroller.value;
  if (host === undefined) return;

  const containerRect = host.getBoundingClientRect();
  const headingTops = headingBlocks.value.map((block, index) => ({
    ...headings.value[index]!,
    top: block.element.getBoundingClientRect().top - containerRect.top,
  }));
  activeHeading.value = findActiveHeading(headingTops, 24);
  emit('outlineUpdate', { headings: headings.value, active: activeHeading.value, folded: outlineFolded.value });
}

function handleScroll(): void {
  syncOutline();
  if (!shouldEmitScrollSync(programmaticScrollInFlight.value)) return;

  const host = scroller.value;
  if (host === undefined) return;

  const containerRect = host.getBoundingClientRect();
  const visibleBlocks = blocks.value.map((block) => ({
    start: block.start,
    end: block.end,
    top: block.element.getBoundingClientRect().top - containerRect.top,
  }));
  const topmost = findTopmostVisibleBlock(visibleBlocks, 0);
  if (topmost === undefined) return;

  emit('scrolledToBlock', { start: topmost.start, end: topmost.end });
}

function scrollToRange(startLine: number, endLine: number): void {
  const block = findNearestBlock(blocks.value, startLine, endLine);
  if (block === undefined) return;

  programmaticScrollInFlight.value = true;
  block.element.scrollIntoView({ block: 'nearest' });
  requestAnimationFrame(() => {
    programmaticScrollInFlight.value = false;
  });
}

defineExpose({ scrollToRange });

onMounted(() => {
  buildBlocks();
  scroller.value?.addEventListener('scroll', handleScroll, { passive: true });
  if (scroller.value !== undefined) {
    outlineResizeObserver = new ResizeObserver((entries) => {
      outlineFolded.value = (entries[0]?.contentRect.width ?? 0) < 820;
      syncOutline();
    });
    outlineResizeObserver.observe(scroller.value);
  }
});
watch(() => [props.content, props.fileId, props.side] as const, buildBlocks);
watch(() => [props.comments, props.composer] as const, renderAnnotations, { deep: true });
watch(() => props.changes, applyMarkers);
watch(() => props.mutationsLocked, () => {
  if (activeButton !== undefined) activeButton.disabled = props.mutationsLocked === true;
});

onBeforeUnmount(() => {
  scroller.value?.removeEventListener('scroll', handleScroll);
  outlineResizeObserver?.disconnect();
  removeActiveButton();
  clearAnnotations();
});
</script>

<template>
  <div ref="scroller" class="rendered-markdown">
    <div class="rendered-markdown__layout">
      <div ref="doc" class="rendered-markdown__doc" :style="{ maxWidth: measure !== undefined ? `calc(${measure} + 64px)` : 'none' }" />
      <RenderedOutline
        :headings="headings"
        :active="activeHeading"
        :comment-counts="outlineCommentCounts"
        :base-changed="outlineBaseChanged"
        :head-changed="outlineHeadChanged"
        @select="(heading) => scrollToRange(heading.start + 1, heading.end)"
      />
    </div>
  </div>
</template>
