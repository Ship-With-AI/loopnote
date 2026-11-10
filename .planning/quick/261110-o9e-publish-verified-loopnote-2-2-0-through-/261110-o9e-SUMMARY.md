---
phase: quick
plan: 1
task_id: 261110-o9e
status: complete
completed: 2026-11-10T16:30:00+00:00
source_commit: 801b351ab76ef365fa9cf1d00460d92b902c05d1
release_version: 2.2.0
---

# Publish Loopnote 2.2.0 — Verified Release

## Outcome

`@shipwithai/loopnote@2.2.0` published under npm `latest`. It ships quick task 261110-l0w: Markdown opens Rendered by default for artifact reviews, an adjustable reading width (Narrow/Comfortable/Wide/Full, ⌥Z), and a sticky heading outline with a breadcrumb section picker in narrow panes. One trusted-publishing workflow run published the exact approved CI-built archive, with no local publication, rebuild, rerun or publish retry. Native acceptance ran on Darwin ARM64 only; no broader platform matrix or SLSA level is claimed.

## Immutable identity

| Binding | Observed value |
|---|---|
| Source commit | `801b351ab76ef365fa9cf1d00460d92b902c05d1` (`chore(release): 2.2.0 [skip ci]`) |
| CI workflow | `.github/workflows/publish-npm.yml`, `refs/heads/main`, workflow_dispatch |
| Run / attempt | [42851300553](https://github.com/Ship-With-AI/loopnote/actions/runs/42851300553) / 1 |
| Artifact ID | `13781182276` (expires 2027-02-08) |
| Artifact ZIP digest | `sha256:afc7932f6d14ec643a7508bc385931baa258eedbc58c3d46e5b44b09a896fcc8` |
| Archive | `shipwithai-loopnote-2.2.0.tgz` |
| Archive byte length | 3577403 |
| Archive SHA-256 | `befbf9173d10d7458b77486e67d7287d139d20c43deff34d359bc8f086399a3f` |
| Registry SHA-1 | `6d8edcc1418f144a85401bef81b2be5a52d4ceb7` |
| Registry SHA-512 integrity | `sha512-uMc43ta0YdcLpdH3idV5yJbwMfZ+9Nzx4u/S47BC5QG0eRulJtHsQTp3xvKuRwaABcQdI6U0UDyilPaFp+PrYw==` |
| Sealed evidence SHA-256 | `4c98b36f1dc663784f3f37b0c7c5e155f911489dc3a6bff246b957f5bcc6e95e` |

## Execution evidence

1. Preflight: serial Vitest 1001/1002 passed. The one failure, `tests/unit/token-contract.test.ts` › "reloads the virtual token module after styles.css changes in a Vite dev server", passed 10/10 when the file ran alone; it is a file-watcher timing test on a temporary fixture that the release changes do not touch. Node, Vue and test typechecks clean; Deno support tests 21/21.
2. Bumped only the three version fields in package.json/package-lock.json and committed `801b351` with `[skip ci]`. Pushed that literal SHA to main (`1251d66..801b351`, including the 261110-l0w work and its planning records). No workflow run was created for the release SHA, so no Supabase deployment occurred. Work stayed on main; no tag was created.
3. Both temporary transports were absent after the 2.1.0 cleanup. Set `production/LOOPNOTE_RELEASE_SOURCE_SHA` to the release SHA and `production/LOOPNOTE_RELEASE_BUILD_ORIGIN` from the origin derived in memory from `SUPABASE_PROJECT_REF`; its SHA-256 matched the approved `89485617…c6cdf` before it was set. Dispatched publish-npm.yml once.
4. build-candidate (Darwin ARM64) passed source authorization, pinned tools, `npm ci`, the configured producer, the scanner, installed browser/native acceptance, sealing and upload. Downloaded the exact artifact: ZIP SHA-256 equals GitHub's digest; archive hash and length equal the sealed evidence; evidence binds the repository, workflow, ref, source SHA, run and attempt; packed identity is `@shipwithai/loopnote@2.2.0`; LICENSE (`c947d781…`) and THIRD_PARTY_NOTICES (`aa408b6e…`) are byte-identical to 2.1.0; the web bundle contains the Reading width and outline code; no source maps or TypeScript sources.
5. The operator approved those exact bytes and the run's `npm-release` job. The pending deployment was approved via API; the publisher's archive hash/length check, `verify-candidate` and its single `npm publish` all succeeded.
6. The exact-version endpoint returned 404 for about two minutes while npm processed the publish. It was reconciled read-only and never republished; `latest` then resolved to 2.2.0.
7. `verify-npm-release.mjs verify-public` passed. Registry bytes equal the approved archive; signatures/attestation provenance bind source `801b351`, publish-npm.yml, run 42851300553 and attempt 1; a clean global install reports `loopnote --version` = 2.2.0; a literal `npx --yes @shipwithai/loopnote@2.2.0 --version` under separate clean state reports 2.2.0; scratch cleanup completed.
8. After both jobs were terminal (no active publish runs), deleted only `production/LOOPNOTE_RELEASE_SOURCE_SHA` and `production/LOOPNOTE_RELEASE_BUILD_ORIGIN` and confirmed both absent. Other production configuration is unchanged.

## Verification receipt

Public-release verifier: `loopnote.npm-release-verification/v1`, status `passed`; provenance `passed`; consumer cleanup `true`.
