---
phase: quick-261217-osf
plan: 01
type: execute
wave: 1
depends_on: []
files_modified: [src/web/components/DiffWorkspace.vue, src/web/components/RenderedMarkdownView.vue, tests/e2e/conversation-reply.spec.ts, tests/e2e/rendered-markdown-preview.spec.ts]
autonomous: true
requirements: [SHI-112]
---

<objective>Make live conversations usable directly in rendered Markdown without duplicating hidden threads.</objective>

<tasks>
<task type="auto">
  <name>Share the conversation UI between source and preview</name>
  <files>src/web/components/DiffWorkspace.vue, src/web/components/RenderedMarkdownView.vue</files>
  <action>Replace static cards with the existing CommentThread behavior, keep stable identity on live updates, and target focus and navigation at the active view. Preserve side and verified-block placement and the existing comment composer.</action>
  <verify><automated>npm run typecheck:web</automated></verify>
  <done>One active thread per mapped comment with the same actions, reply state and rendering as source.</done>
</task>
<task type="auto">
  <name>Exercise Markdown conversations against the real CLI</name>
  <files>tests/e2e/conversation-reply.spec.ts, tests/e2e/rendered-markdown-preview.spec.ts</files>
  <action>Exercise paragraphs, table rows, incoming agent replies, focused drafts and selection, developer replies and switching views. Check non-conversation preview anchoring.</action>
  <verify><automated>npm run test:browser -- tests/e2e/conversation-reply.spec.ts tests/e2e/rendered-markdown-preview.spec.ts</automated></verify>
  <done>Chromium sees the correct history and a single thread after switching views.</done>
</task>
</tasks>

<threat_model>Reuse the existing hardened message renderer. Keep agent credentials outside the browser and do not change the API.</threat_model>
