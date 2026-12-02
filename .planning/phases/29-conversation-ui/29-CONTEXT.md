# Phase 29: Conversation UI - Context

**Gathered:** 2026-12-02
**Status:** Ready for planning

<domain>
## Phase Boundary

The developer sees and takes part in live conversations with the agent inside the existing review workbench: replies under each comment in inline Monaco threads and the Comments tab, author and time on every message, live arrival of agent replies, unread state, agent liveness and "waiting for agent" state. Conversation sessions only.

Not in this phase: protocol/server delivery (28), export V7 and the skill (30). Requirements: THREAD-10..THREAD-14, AGENT-10.

</domain>

<decisions>
## Implementation Decisions

### Thread presentation
- **D-01:** GitHub-style stacked list: the original comment first, then replies in order. Each message shows an author label ("You" / "Agent") and a relative time (absolute time on hover/accessible name). Agent messages get a subtle left accent bar using existing semantic tokens — no new colour roles.
- **D-02:** Open threads in conversation sessions end with a "Reply…" composer reusing `CommentComposer.vue` conventions (keyboard save/cancel as today). Developer replies to resolved threads reopen them (Phase 26 D-08) — the UI must reflect the server-returned state.
- **D-03:** Reply bodies render Markdown through the existing hardened `renderMarkdownPreview()` pipeline under the production CSP (THREAD-13); never a new `MarkdownIt()` instance.
- **D-04:** Inline view-zone cards grow with replies via the existing paired-zone resize helper; long conversations stay contained (scroll inside the card past a max height) without overlapping following code.
- **D-05:** A resolved thread that has a reply newer than `resolvedAt` (Phase 26 D-07, derived) shows a "New reply" marker on its collapsed card and in the Comments tab.
- **D-06:** Deleting/editing a thread with replies is refused by the server (`threadHasReplies`); the UI hides Delete/Edit for such threads and offers Resolve, and finishes the Phase 26 restore-notice copy for the Undo race.

### Live updates
- **D-07:** In conversation sessions only, poll the canonical draft (and the Phase 28 liveness/delivery data) every 2 s while the document is visible; merge server state without clobbering an in-progress composer or its focus/selection. Agent replies appear within 5 s (THREAD-12). Non-visible tab: pause polling, refresh immediately on visibility.

### Unread & notification
- **D-08:** When an agent reply lands in a thread the developer is not currently viewing, show unread badges on the file-tree row and in the Comments tab; one polite live-region announcement via the existing single announcement owner. No toast. Unread state is session-scoped (browser memory) and clears when the thread is expanded and on screen, or selected from the Comments tab.

### Agent liveness
- **D-09:** Status bar item: "Agent listening · checked 12 s ago" while a `wait` is in flight or the last check was within 2 minutes; otherwise "Agent not listening (last checked 4 min ago)" / "Agent hasn't connected yet". Text updates without causing per-second announcements.
- **D-10:** Threads whose latest message is developer-authored and that are open show a static "Waiting for agent" label (Phase 28 D-10); the Comments tab can filter to them.

### Non-conversation sessions
- **D-11:** No reply composer, no agent status, no new labels — the workbench is visually and behaviourally identical to 2.2 (existing Playwright suites must pass unchanged).

### Claude's Discretion
- Exact copy within the above meanings, icons, the max inline-card height, filter control placement in the Comments tab — follow DESIGN.md and the UI-SPEC produced for this phase.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/web/components/CommentThread.vue` (inline thread card), `CommentComposer.vue`, `workbench/CommentsTab.vue`, `workbench/StatusBar.vue`, `FileTree.vue`/`FileRow.vue` (badges), `StatusBadge.vue`, `UndoToast.vue`.
- `src/web/model/markdown-preview.ts` (`renderMarkdownPreview`), `src/web/model/review-draft-state.ts` (canonical draft state).
- Paired view-zone resizing (`resizeThreadZoneToContent`) and the single announcement owner pattern (Key Decisions).

### Established Patterns
- Server-returned canonical draft state only; `setInterval` polling gated on visibility (`App.vue:1335-1421`, 30 s today).
- Design tokens in `src/web/styles.css`; DESIGN.md describes workbench composition; sketch findings skill `sketch-findings-loopnote`.

### Integration Points
- `src/web/App.vue` (session kind / conversation flag, polling), `DiffWorkspace.vue` (zones), API client `src/web/api/`.
- Phase 28 server data: delivery/liveness (`lastCheckedAt`, in-flight wait, per-message received/answered).

</code_context>

<specifics>
## Specific Ideas

- Research: Pitfall 9 (Markdown XSS — hardened pipeline only), Pitfall 17 (liveness as "last checked N s ago", not a binary connected flag).
- UI-SPEC required before planning (ui_phase: true); desktop-only scope as in v2.1.

</specifics>

<deferred>
## Deferred Ideas

- Toast with "Go to thread"; chat-bubble layout; replies in non-conversation sessions; REPLY-02 edit/delete own replies.

</deferred>

---

*Phase: 29-conversation-ui*
*Context gathered: 2026-12-02*
