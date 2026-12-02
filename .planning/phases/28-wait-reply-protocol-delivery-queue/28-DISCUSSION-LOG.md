# Phase 28 - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-02
**Phase:** 28-wait-reply-protocol-delivery-queue
**Mode:** autonomous smart discuss (one batched form covering Phases 27 and 28; recommended options preselected; user accepted all recommendations)

## Phase 27 options

| Question | Selected | Alternatives |
|---|---|---|
| Opt-in shape | top-level `"conversation": true`, schemaVersion 1 | `conversation: {}` object; schemaVersion 2 |
| Agent credential location | `.loopnote/sessions/<id>.json` 0600 descriptor, perms/owner checked, removed at end | skill's private temp dir (request carries path) |
| stderr | URL + session-id hint line | URL only |
| Multi-session | `--session` > `LOOPNOTE_SESSION` > single live; else error listing sessions | flag or single only |
| Phase proof | `/api/agent/*` auth + `GET /api/agent/session` | plus `loopnote sessions` command |

## Phase 28 options

| Question | Selected | Alternatives |
|---|---|---|
| wait default timeout | 90 s (1–600) | 110 s; 30 s |
| Output / exit codes | one JSON object; 0 events/idle, 3 ended, 2 no-session/args, 1 other | NDJSON |
| Event payload | full thread + path + anchor + ±5 lines | delta only |
| Resolve/reopen events | yes, informational | no |
| Delivery ack | ack-by-next-cursor, lastCheckedAt, in memory | on return |
| reply body input | stdin or `--body-file` | also `--body` arg |

---

*Discussion log generated: 2026-12-02*
