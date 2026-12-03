---
phase: quick
plan: 1
task_id: 261203-fqq
status: complete
completed: 2026-12-03T00:00:00+00:00
source_commit: bc84c956be548fe9272d788d39a5728434b0a5a8
release_version: 2.3.0
---

# Publish Loopnote 2.3.0 — Verified Release

## Outcome

`@shipwithai/loopnote@2.3.0` published under npm `latest`. It ships the closed v2.3 Code Conversations milestone: threaded agent/developer replies, the agent bearer-token/session-descriptor registry, the cursor-based wait/reply long-poll protocol, and the V7 export. One trusted-publishing workflow run published the exact approved CI-built archive, with no local publication, rebuild, rerun or publish retry. Native acceptance ran on GitHub-hosted Darwin ARM64 only; no broader platform matrix or SLSA level is claimed. The separately maintained marketplace-skill conversation-loop change stays on an unmerged, unpublished branch in its own repository and is not part of this release.

## Immutable identity

| Binding | Observed value |
|---|---|
| Source commit | `bc84c956be548fe9272d788d39a5728434b0a5a8` (`chore(release): 2.3.0 [skip ci]`, empty) |
| CI workflow | `.github/workflows/publish-npm.yml`, `refs/heads/main`, workflow_dispatch |
| Run / attempt | [47082056591](https://github.com/Ship-With-AI/loopnote/actions/runs/47082056591) / 1 |
| Artifact ID | `15708125336` |
| Artifact ZIP digest | `sha256:c3fdfb5138064af43f4a1f31d471b1f6a5b5e3f9f94349eb055613fb98df85de` |
| Archive | `shipwithai-loopnote-2.3.0.tgz` |
| Archive byte length | 3612605 |
| Archive SHA-256 | `95091b48354c47918ae3f7f7afd7182fc4eee7decb5bd2c603ae81e77565af0a` |
| Registry SHA-1 | `41f261482943e56d9387c88acfe7b7d9d13ff7ec` |
| Registry SHA-512 integrity | `sha512-e7oGtrjoY/TUka6L1hn8qRZ3el4ARWFKLNpaSF41wjFJmBdMHGx4HxwDeIe0dDCGVqHOZOnaXreXUPZvO3R1LA==` |
| Sealed evidence SHA-256 | `73dbad97fd8203711c05028051ea58f60181a9bb66583f98603ed5bf71d14247` |

## Execution evidence

1. Gates on `bc84c956`'s tree (identical to prior-candidate `b9e1f2a9` plus the empty release commit): serial Vitest (`--no-file-parallelism`) 114 files / 1365 tests passed; `typecheck:tests`, `typecheck:web` and `tsc --noEmit -p tsconfig.json` all exit 0; Deno support tests (`--allow-env --config supabase/functions/deno.json supabase/functions/tests`) 21/21 passed; `gitleaks git --redact --log-opts=origin/main..HEAD` scanned 147 commits with no leaks. An earlier same-day full Playwright run reported 229/230; the single failure was root-caused to a pre-existing load-dependent test race and fixed test-only in `3b80d428` (20/20 after the fix).
2. Version fields were bumped to 2.3.0 in `1e491483` (Phase 30, task D-10) as part of milestone closeout, not as part of this release step. The release commit `bc84c956` (`chore(release): 2.3.0 [skip ci]`) is an empty commit marking the release source only, pushed `e0f0daed..bc84c956` to main together with tag `v2.3`. No workflow run was created for the release SHA, so no Supabase deployment occurred; Supabase is untouched by the pushed range.
3. Both temporary transports were absent after the 2.2.0 cleanup. Set `production/LOOPNOTE_RELEASE_SOURCE_SHA` to `bc84c956` and `production/LOOPNOTE_RELEASE_BUILD_ORIGIN` to the origin derived in memory from the existing production configuration; its SHA-256 matched the approved `89485617…c6cdf` before it was set (origin value never printed or recorded).
4. Dispatched `publish-npm.yml` once: run `47082056591`, attempt 1; `build-candidate` succeeded.
5. Downloaded the exact artifact `15708125336` (ZIP `shipwithai-loopnote-2.3.0.tgz`-producing archive `loopnote-stable-candidate-47082056591-1`): ZIP SHA-256 `c3fdfb5138064af43f4a1f31d471b1f6a5b5e3f9f94349eb055613fb98df85de` equals GitHub's digest. Archive `shipwithai-loopnote-2.3.0.tgz` is 3,612,605 bytes with SHA-256 `95091b48354c47918ae3f7f7afd7182fc4eee7decb5bd2c603ae81e77565af0a`, equal to the sealed evidence's archive hash/length. npm integrity `sha512-e7oGtrjoY/TUka6L1hn8qRZ3el4ARWFKLNpaSF41wjFJmBdMHGx4HxwDeIe0dDCGVqHOZOnaXreXUPZvO3R1LA==`, shasum `41f261482943e56d9387c88acfe7b7d9d13ff7ec`. Sealed evidence SHA-256 `73dbad97fd8203711c05028051ea58f60181a9bb66583f98603ed5bf71d14247`, schema `loopnote.runtime-artifact-evidence/v1`, binds repository `Ship-With-AI/loopnote`, workflow `.github/workflows/publish-npm.yml@refs/heads/main`, source SHA `bc84c956`, run `47082056591`, attempt 1, github-hosted darwin/arm64. Packed identity `@shipwithai/loopnote@2.3.0`; LICENSE (`c947d781…`) and THIRD_PARTY_NOTICES (`aa408b6e…`) are byte-identical to 2.2.0; 158 files, 0 `.map`, 0 `.ts`; the web bundle contains "Send reply" and "Waiting for agent"; the server bundle contains `agent/wait`, `agent/reply`, `conversation/revision` and "Unanswered at Finish".
6. The operator (Alessandro) explicitly approved the exact bytes. Approval was POSTed to the run's `npm-release` environment (id `21638471478`) with a comment citing the archive/evidence hashes; `pending_deployments` length returned to 0.
7. The publish job and the run both completed success. Registry: `npm view @shipwithai/loopnote@2.3.0 version` returns `2.3.0`; dist-tags report `latest: 2.3.0`.
8. `verify-npm-release.mjs verify-public`, run against the evidence/SHA/artifact-ID/digest, reported status `passed`; provenance `passed` (subject sha512 `7bba06b6…752c`); archive SHA-256 match; `consumers.global.version` and `consumers.npx.version` both `2.3.0`; `cleanup.complete` `true`.
9. After confirming 0 in-progress/waiting publish runs, deleted only `production/LOOPNOTE_RELEASE_SOURCE_SHA` and `production/LOOPNOTE_RELEASE_BUILD_ORIGIN` and confirmed both absent from the production environment's variables/secrets listing. Other production configuration is unchanged.
10. The marketplace-skill conversation-loop change (`Ship-With-AI/skills`, branch `loopnote-conversation-loop`, `422b70c`) remains pushed but unmerged, with no marketplace publication; it is tracked separately and is not part of this npm release.

## Verification receipt

Public-release verifier: `loopnote.npm-release-verification/v1`, status `passed`; provenance `passed`; consumer cleanup `true`.
