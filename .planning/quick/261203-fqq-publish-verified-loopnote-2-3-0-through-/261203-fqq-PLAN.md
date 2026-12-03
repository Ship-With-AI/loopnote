---
phase: quick
plan: 1
type: execute
wave: 1
depends_on: []
files_modified:
  - .planning/STATE.md
  - .planning/PROJECT.md
  - .planning/quick/261203-fqq-publish-verified-loopnote-2-3-0-through-/261203-fqq-SUMMARY.md
autonomous: false
---

# Publish Loopnote 2.3.0 through the verified trusted npm workflow

## Contract

Same procedure as 261107-g4w and 261110-o9e (docs/distribution-operations.md § Phase 5). Work on main in /Users/alessandro/projects/diff-review. Release the closed v2.3 Code Conversations milestone (threaded agent/developer replies, bearer-token session registry, wait/reply long-poll protocol, V7 export) as a minor version. Use the existing workflow and scripts only; no new release framework, dependency change, test repinning, additional marketplace publication, or production Supabase deployment. The version fields were already bumped to 2.3.0 in Phase 30 (`1e491483`); this task pins, dispatches, verifies and records that release only. Exact candidate approval is separate from the operator's general "push and release" request.

<tasks>
<task type="auto">
  <name>Verify the pinned source tree and pin the release transports</name>
  <action>Run serial Vitest, Node/Vue/test typechecks, Deno support tests and a secret scan against the release SHA `bc84c956` (an empty `chore(release): 2.3.0 [skip ci]` commit marking the already-version-bumped tree). Bind `LOOPNOTE_RELEASE_SOURCE_SHA` to that SHA and `LOOPNOTE_RELEASE_BUILD_ORIGIN` to the hash-checked derived origin, then dispatch `publish-npm.yml` once and monitor `build-candidate` only.</action>
  <verify>Gates pass; no Supabase deployment run for the release SHA; candidate artifact downloaded and verified against digest, hashes, identity, evidence bindings, legal bytes and intended web/server code.</verify>
</task>
<task type="checkpoint:human-action" gate="blocking">
  <name>Approve the exact immutable artifact and protected publisher</name>
  <action>Present archive SHA-256, byte length, evidence seal, source SHA, run and attempt; obtain explicit approval; approve only that run's `npm-release` environment via API.</action>
  <verify>Approval comment cites the exact archive/evidence hashes; pending_deployments length returns to 0 after approval.</verify>
</task>
<task type="auto">
  <name>Publish once, independently verify, revoke and record</name>
  <action>Let the protected publisher run once. Run `verify-npm-release.mjs verify-public` for registry bytes, provenance, and isolated global/npx consumers. Remove only `LOOPNOTE_RELEASE_SOURCE_SHA` and `LOOPNOTE_RELEASE_BUILD_ORIGIN` after both jobs are terminal and confirm absence. Record the receipt, STATE.md row and PROJECT.md Published line/Context/Key Decisions; leave ROADMAP.md and the untracked `.planning/phases/`/`.planning/state.json` unchanged.</action>
  <verify>Public verifier status `passed`; transports absent; summary reflects observed outcomes only.</verify>
</task>
</tasks>
