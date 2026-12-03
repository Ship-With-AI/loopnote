<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import UiIcon from './ui/UiIcon.vue';

const props = defineProps<{
  threadId: string;
  threadState: 'open' | 'resolved';
  text: string;
  status: 'ready' | 'pending' | 'confirm-discard';
  mutationsLocked?: boolean;
  validation?: string;
  error?: string;
}>();

const emit = defineEmits<{
  send: [];
  requestDiscard: [];
  confirmDiscard: [];
  keepWriting: [];
  escapeEmpty: [];
  updateText: [text: string];
}>();

const mutationDisabled = computed(() => props.mutationsLocked === true || props.status === 'pending');
const replySupportId = computed(() => `reply-support-${props.threadId}`);
const replyFeedbackId = computed(() => `reply-feedback-${props.threadId}`);
const replyDescribedBy = computed(() => [
  replySupportId.value,
  props.validation !== undefined || props.error !== undefined ? replyFeedbackId.value : undefined,
].filter((value): value is string => value !== undefined).join(' '));

const textareaRef = ref<HTMLTextAreaElement>();

// Disabling a focused textarea moves focus to the document body, so "sending
// a reply keeps focus in the textarea" (29-UI-SPEC.md § Accessibility) is
// only true if the control re-focuses itself once it is re-enabled — on
// both a successful send and a refusal, since both clear `mutationDisabled`.
watch(mutationDisabled, async (disabled, wasDisabled) => {
  if (wasDisabled && !disabled) {
    await nextTick();
    textareaRef.value?.focus();
  }
});

function onKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault();
    emit('send');
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    if (props.text.trim() === '') emit('escapeEmpty');
    else emit('requestDiscard');
  }
}
</script>

<template>
  <section class="conversation-card inline-comment-composer" :class="{ 'conversation-card--busy': status === 'pending' }" :aria-busy="status === 'pending' ? 'true' : undefined">
    <template v-if="status === 'confirm-discard'">
      <footer class="conversation-card__footer inline-comment-composer__confirm">
        <p>Discard this reply? Your text hasn’t been saved.</p>
        <div class="conversation-card__actions">
          <button type="button" class="ui-button" :disabled="mutationDisabled" @click="emit('keepWriting')">Keep writing</button>
          <button type="button" class="ui-button ui-button--destructive" :disabled="mutationDisabled" @click="emit('confirmDiscard')">Discard reply</button>
        </div>
      </footer>
    </template>
    <template v-else>
      <div class="conversation-card__body">
        <textarea
          ref="textareaRef"
          aria-label="Reply to thread"
          :aria-describedby="replyDescribedBy"
          :value="text"
          :disabled="mutationDisabled"
          placeholder="Reply…"
          @input="emit('updateText', ($event.target as HTMLTextAreaElement).value)"
          @keydown="onKeydown"
        />
      </div>
      <div class="conversation-card__support">
        <p :id="replySupportId" class="inline-comment-composer__support">
          {{ threadState === 'resolved' ? 'Replying reopens this thread.' : '⌘Enter to send · Esc to cancel' }}
        </p>
        <div v-if="validation !== undefined || error !== undefined" :id="replyFeedbackId" class="inline-comment-composer__feedback">
          <!-- `.inline-notice` is a `16px minmax(0, 1fr)` grid: text without the
               `.inline-notice__content` wrapper every other consumer pairs with the
               icon is auto-placed into the 16px icon column and wraps one or two
               characters per line. `role="alert"` stays on the notice itself. -->
          <div v-if="validation !== undefined" class="inline-notice inline-notice--error" role="alert">
            <UiIcon name="error" class="inline-notice__icon" />
            <div class="inline-notice__content"><p>{{ validation }}</p></div>
          </div>
          <div v-if="error !== undefined" class="inline-notice inline-notice--error" role="alert">
            <UiIcon name="error" class="inline-notice__icon" />
            <div class="inline-notice__content"><p>{{ error }}</p></div>
          </div>
        </div>
      </div>
      <footer class="conversation-card__footer">
        <div class="conversation-card__actions">
          <button
            type="button"
            class="ui-button ui-button--primary"
            :class="{ 'ui-button--busy': status === 'pending' }"
            :aria-busy="status === 'pending' ? 'true' : undefined"
            :disabled="mutationDisabled"
            @click="emit('send')"
          >
            <span v-if="status === 'pending'" class="ui-spinner" aria-hidden="true" />
            {{ status === 'pending' ? 'Sending reply…' : 'Send reply' }}
          </button>
          <button v-if="text.length > 0" type="button" class="ui-button ui-button--destructive" :disabled="mutationDisabled" @click="emit('requestDiscard')">Discard reply</button>
        </div>
      </footer>
    </template>
  </section>
</template>
