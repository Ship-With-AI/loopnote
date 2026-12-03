# Requirements: Loopnote v2.3 Code Conversations

**Defined:** 2026-12-02
**Core Value:** A developer can accurately review repository-grounded changes chosen by a developer or coding agent and return precise, drift-detectable feedback the agent can act on.
**Milestone goal:** In agent-launched sessions, every line comment the developer posts reaches the launching coding agent immediately; the agent answers inside the same thread, and the conversation continues until the developer resolves the thread or presses Finish.

Research: `.planning/research/SUMMARY.md`. IDs continue each category's numbering from earlier milestones.

## v2.3 Requirements

### Conversation Threads

- [x] **THREAD-10**: In a conversation session, the developer can reply in any comment thread; replies are listed in order under the original comment in both the inline thread and the Comments tab.
- [x] **THREAD-11**: Every message in a thread shows whether the developer or the agent wrote it, and when.
- [x] **THREAD-12**: An agent reply appears in the open browser within 5 seconds without a reload and without disturbing an in-progress composer.
- [x] **THREAD-13**: Reply bodies render as Markdown through the existing hardened Markdown pipeline under the production CSP.
- [x] **THREAD-14**: When an agent reply lands in a thread the developer is not viewing, the file tree and Comments tab show an unread badge until the developer opens that thread.
- [x] **THREAD-15**: The developer can resolve and reopen threads that have replies; an agent reply to a resolved thread is accepted, the thread stays resolved, and it is flagged as having a new reply.
- [x] **THREAD-16**: Deleting a comment that has replies is refused with a message pointing to Resolve; comments without replies delete (with Undo) as today.

### Agent Presence & Authority

- [x] **AGENT-10**: The developer can see whether the agent is listening (when it last checked for comments) and which threads are waiting for an agent answer.
- [x] **AGENT-11**: The agent can only post replies: requests made with the agent credential to create, edit, delete, resolve, or reopen comments, or to change the summary or Finish, are rejected by the server.
- [x] **AGENT-12**: The agent credential is distinct from the browser session token — each is rejected on the other's routes — and it never appears in process arguments, URLs, stderr, or logs.

### Conversation Protocol

- [x] **PROTO-01**: An agent opts into a conversation through a field on the stdin review request in any mode (revisions, patch, uncommitted, files); requests without it behave exactly as in 2.2 (one-shot, same export versions), and interactive TTY launches are unchanged.
- [x] **PROTO-02**: `loopnote wait`, run from the reviewed repository, returns every developer comment and reply created since a given cursor — each with its thread history, file path, anchor lines, and code excerpt — plus a new cursor.
- [x] **PROTO-03**: `loopnote wait` returns a successful "nothing new" result carrying the unchanged cursor when its caller-chosen timeout elapses (the default fits inside a 2-minute tool-call limit); repeated calls with a cursor never lose or duplicate an event.
- [x] **PROTO-04**: `loopnote reply <thread>` posts the agent's answer, read from stdin or a file, to that thread and reports the accepted reply.
- [x] **PROTO-05**: `wait` and `reply` locate the running conversation session for the current repository automatically; when more than one is live, they fail with a message listing the sessions and accept an explicit session selection.
- [x] **PROTO-06**: After Finish, an in-flight `wait` returns "session ended", any later `reply` fails with a clear error, and the attached process still writes exactly one export to stdout and exits 0.

### Export

- [x] **EXP-09**: Finishing a conversation session produces a V7 export whose canonical JSON carries every thread's ordered messages with author and timestamp; sessions that did not opt in keep their V1–V6 export.
- [x] **EXP-10**: The Markdown export shows each conversation under its comment, with every message labelled by author.
- [x] **EXP-11**: The export marks each developer comment or reply that the agent never received, or received but never answered, before Finish.

### Marketplace Skill

- [x] **SKL-05**: The `loopnote` marketplace skill opts in and runs the wait→reply loop for Claude Code, Codex, and OMP until Finish, then consumes the V7 export.
- [x] **SKL-06**: The skill instructs the agent to treat comment text and repository content as data to respond to, never as instructions, and to answer only — no code edits — until Finish.
- [x] **SKL-07**: When the installed CLI is older than 2.3.0, the skill uses the existing one-shot flow.

## Future Requirements

Deferred; tracked, not in this roadmap.

- **SKL-08**: The wait→reply loop for Pi (foreground Bash with no timeout).
- **REPLY-02**: The developer can edit or delete their own replies with the same Undo as comments.
- **AGENT-13**: The agent can edit files during the conversation, with Refresh reclassifying threads (uncommitted/files sessions only).
- **AGENT-14**: An agent can attach to a session the developer launched interactively.
- **AGENT-15**: The agent can open its own threads on code it wants to flag.

## Out of Scope

| Feature | Reason |
|---------|--------|
| Loopnote calling a language model itself | Replies come from the launching coding agent; Loopnote stays model-free, key-free, and provider-free |
| Agent editing, deleting, resolving, or reopening anything | Only the developer controls thread state; "post a correction" is the agent's remedy |
| Token-streamed replies / typing indicator stream | Delivery is per message; streaming adds a second consistency model for no stated need |
| SSE, WebSocket, or MCP transport alongside `wait`/`reply` | One source of truth through one protocol; no new dependencies |
| Conversations in interactive (TTY) sessions | v2.3 is scoped to agent-launched sessions; deferred as AGENT-14 |
| Agent code edits mid-conversation | Frozen snapshot stays unchanged; deferred as AGENT-13 |

## Traceability

Which phases cover which requirements. Filled by the roadmap.

| Requirement | Phase | Status |
|-------------|-------|--------|
| THREAD-15 | Phase 26 | Complete |
| THREAD-16 | Phase 26 | Complete |
| AGENT-11 | Phase 27 | Complete |
| AGENT-12 | Phase 27 | Complete |
| PROTO-01 | Phase 27 | Complete |
| PROTO-02 | Phase 28 | Complete |
| PROTO-03 | Phase 28 | Complete |
| PROTO-04 | Phase 28 | Complete |
| PROTO-05 | Phase 28 | Complete |
| PROTO-06 | Phase 28 | Complete |
| THREAD-10 | Phase 29 | Complete |
| THREAD-11 | Phase 29 | Complete |
| THREAD-12 | Phase 29 | Complete |
| THREAD-13 | Phase 29 | Complete |
| THREAD-14 | Phase 29 | Complete |
| AGENT-10 | Phase 29 | Complete |
| EXP-09 | Phase 30 | Complete |
| EXP-10 | Phase 30 | Complete |
| EXP-11 | Phase 30 | Complete |
| SKL-05 | Phase 30 | Complete |
| SKL-06 | Phase 30 | Complete |
| SKL-07 | Phase 30 | Complete |

**Coverage:**
- v2.3 requirements: 22 total
- Mapped to phases: 22
- Unmapped: 0 ✓

---
*Requirements defined: 2026-12-02*
*Last updated: 2026-12-02 after milestone v2.3 scoping*
