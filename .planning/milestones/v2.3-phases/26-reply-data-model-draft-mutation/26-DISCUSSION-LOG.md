# Phase 26: Reply Data Model & Draft Mutation - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-02
**Phase:** 26-reply-data-model-draft-mutation
**Areas discussed:** Reply record, Resolved threads, Delete & edit with replies, Phase scope & compatibility
**Mode:** autonomous smart discuss (single batched form; recommended options preselected)

---

## Reply record

| Option | Description | Selected |
|--------|-------------|----------|
| Caller-supplied `reply_<uuid>` | Mirrors commentId; idempotent retries | ✓ |
| Server-generated ID | | |

| Option | Description | Selected |
|--------|-------------|----------|
| Same limits as comments (100 000 chars, non-blank) | | ✓ |
| Smaller cap (20 000) | | |

| Option | Description | Selected |
|--------|-------------|----------|
| 500 replies per thread | Guards runaway agent loops | ✓ |
| No cap | | |

## Resolved threads

| Option | Description | Selected |
|--------|-------------|----------|
| Derived "new reply" flag (reply newer than resolvedAt) | No stored field | ✓ |
| Stored `newReplyAfterResolve` | | |

| Option | Description | Selected |
|--------|-------------|----------|
| Developer reply auto-reopens | | ✓ |
| Stays resolved (GitHub) | | |
| Rejected until reopened | | |

## Delete & edit with replies

| Option | Description | Selected |
|--------|-------------|----------|
| New failure kind `threadHasReplies` | Exact "Resolve instead" UI | ✓ |
| Reuse `illegalTransition` | | |

| Option | Description | Selected |
|--------|-------------|----------|
| Refuse delayed delete, restore comment with notice | Keeps client-side Undo | ✓ |
| Immediate server delete + Undo re-add | Changes existing semantics | |

| Option | Description | Selected |
|--------|-------------|----------|
| Block edit once replies exist | | ✓ |
| Allow, mark edited, not redelivered | | |
| Allow and redeliver as edit event | | |

## Phase scope & compatibility

| Option | Description | Selected |
|--------|-------------|----------|
| Contracts + mutation + developer route (gated until Phase 27) | | ✓ |
| Contracts + mutation only | | |

| Option | Description | Selected |
|--------|-------------|----------|
| Omit empty `replies` (byte-identical drafts/exports) | | ✓ |
| Always write `replies: []` | | |

**User's choice:** all recommended options accepted.

## Claude's Discretion

- Failure-kind names for the reply cap and "conversation not enabled".
- Where reply invariants are validated (schema superRefine vs mutation function).

## Deferred Ideas

- REPLY-02 edit/delete own replies; edit re-delivery to agent.

---

*Phase: 26-reply-data-model-draft-mutation*
*Discussion log generated: 2026-12-02*
