# Release Procedure

OMP installs this plugin from `main` with `github:klondikemarlen/omp-worktree-status`. A GitHub release records the version and commit; there is no npm publish or build step.

Use the shared feature workflow for issue, meaningful issue-linked branch, draft PR, self-review, QA, and merge. Work in the current checkout unless another location is authorized. This page adds only project-specific checks and distribution details.

## Verify the feature

```sh
bun install --frozen-lockfile
bun run lint
bun test
git diff --check origin/main...HEAD
```

`bun run lint` checks the plugin and tests with the repository's Oxlint correctness rules, without modifying files. No formatter or separate typecheck script is configured.

For status changes, complete the [terminal scenarios](/docs/qa-scenarios/status.md). Record exact observed results and any unavailable terminal-specific checks in the PR body. Keep transient execution logs and self-improvement finding classifications in the issue or PR, not in this knowledge base.

Merge only after actionable review feedback and applicable checks are resolved. Do not change the installed plugin before the implementation has merged.

## Version and distribute

For a plugin release, update `package.json` and add a matching `## X.Y.Z` entry to `CHANGELOG.md` in the implementation PR, before final review. This lets the reviewer compare the notes with the change they describe. Changes that do not ship a new plugin version need no bump.

Merge the verified implementation PR through the normal project review. The [publish workflow](/.github/workflows/release.yml) runs on pushes to `main` that change `package.json`. When the version changes, it tags the pushed commit and publishes that version's changelog entry. There is no second PR, release-only test run, or operator approval. Never move a published tag.

If publication fails after the tag was pushed, rerun the failed Actions run. The workflow can reuse the tag at the original commit and will not replace an existing release.

Read back the remote tag/release and default-branch package version before claiming publication. Do not publish session data or workstation-specific paths in release notes.

## Install and prove the released artifact

```sh
omp plugin uninstall omp-worktree-status
omp plugin install github:klondikemarlen/omp-worktree-status
omp plugin list
```

Verify the installed version equals the released `package.json` version. If the installer resolves stale cached content, use `--force` with the same default-branch reference and verify again; a successful install command alone does not prove the version.

Start a new OMP process with normal plugin discovery. Exercise status brightness, combined root paths, separate subdirectory paths, and both editor command completions. Do not rely on a still-running process or explicitly load the source checkout for release QA.

Update the canonical PR evidence with observed release, install, and fresh-process outcomes. Remove only agent-owned temporary fixtures, and return to clean, synchronized `main`; preserve user-owned branches and worktrees.
