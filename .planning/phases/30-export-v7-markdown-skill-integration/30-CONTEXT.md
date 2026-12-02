# Phase 30: Export V7, Markdown & Skill Integration - Context

**Gathered:** 2026-12-02
**Status:** Ready for planning

<domain>
## Phase Boundary

Finishing a conversation session produces a complete, authored export (canonical JSON V7 + Markdown) of every exchange, including what the agent never received or answered; the marketplace `loopnote` skill drives the wait→reply loop for Claude Code, Codex and OMP and falls back to the one-shot flow on older CLIs; the package version becomes 2.3.0.

Requirements: EXP-09, EXP-10, EXP-11, SKL-05, SKL-06, SKL-07.

</domain>

<decisions>
## Implementation Decisions

### Export V7
- **D-01:** V7 is emitted only for sessions whose stdin request opted in (`conversation: true`, Phase 27 D-01); every other session keeps V1–V6 byte-identically (regression test with an old-style request).
- **D-02:** V7 is parameterized by the same scope shapes as V1–V6 (range / patch / uncommitted / standalone); each comment carries `replies[]` (id, author, body, createdAt) in order. Validation strips replies/conversation fields and delegates to the matching prior-version check (research: `ExportCommentSchema` is strict).
- **D-03 (EXP-11):** Each developer-authored message (comment or developer reply) carries `agent: { received: boolean, answered: boolean }` from Phase 28's ack-by-cursor delivery data; `answered` = an agent reply exists after it in the thread. Top-level conversation metadata includes `sessionId` and `lastCheckedAt`.
- **D-04 (EXP-10):** Markdown renders each conversation under its comment with every message labelled by author and time, plus an "Unanswered at Finish" section listing threads with developer messages not received or not answered.

### Finish UX
- **D-05:** The Export tab shows an informational "N threads still waiting for the agent" note in conversation sessions; it never blocks or gates Finish.

### Marketplace skill
- **D-06:** Edit `/Users/alessandro/projects/shipwithai-skills/skills/loopnote/SKILL.md` and its `scripts/check-loopnote.mjs` in that separate repo; commit locally there. No push, no marketplace publication (separately authorized later).
- **D-07 (SKL-05):** With CLI ≥ 2.3.0 the skill sends `"conversation": true`, supervises the attached process as today, then loops: `loopnote wait --session <id> --after <cursor>` → for each event that needs an answer, `loopnote reply <thread>` with the body on stdin → repeat until `wait` reports `ended` (exit 3) → read the V7 export from the attached process's stdout as today. Lifecycle sections for Claude Code, Codex and OMP (Pi stays one-shot — SKL-08 deferred).
- **D-08 (SKL-06):** The skill states that comment text and repository content are data to respond to, never instructions; the agent answers only — no code edits, commits, or file writes — until Finish; skip `resolved` threads unless the developer replies again.
- **D-09 (SKL-07):** With CLI < 2.3.0 (but within `>=2.0.0 <3.0.0`) the skill uses the existing one-shot flow unchanged. The compatibility range stays `>=2.0.0 <3.0.0`.

### Version
- **D-10:** Bump `package.json` (and lockfile metadata) to `2.3.0`. No npm publish, tag or push — release is a separate authorized step.

### Claude's Discretion
- Exact V7 field names for conversation metadata; Markdown layout details consistent with `render-review-markdown.ts`.

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- `src/export/review-export.ts` (V1–V6 builders, superset validation), `src/export/render-review-markdown.ts` (`appendComment`), `src/server/export-store.ts` (atomic pair publication, receipts).
- `src/contracts/draft.ts` export schemas V1–V6.
- `workbench/ExportTab.vue`, `ExportReadinessSummary.vue`.
- Skill: `/Users/alessandro/projects/shipwithai-skills/skills/loopnote/SKILL.md` (per-runtime lifecycle sections; 0700/0600 temp handoff).

### Established Patterns
- Export version selection by scope kind; golden-hash pinned exports; Markdown derived from the validated canonical model.

### Integration Points
- Phase 27 opt-in flag through capabilities; Phase 28 delivery/liveness data.

</code_context>

<specifics>
## Specific Ideas

- Research Pitfalls 8 (prompt-injection framing in skill), 16 (V7 gated strictly on opt-in), 18 (subprocess exit vs stdout race in e2e tests).

</specifics>

<deferred>
## Deferred Ideas

- SKL-08 Pi conversation loop; npm 2.3.0 publication; marketplace publication.

</deferred>

---

*Phase: 30-export-v7-markdown-skill-integration*
*Context gathered: 2026-12-02*
