# Architecture and Invariants

The package is a single OMP extension, not a shell or worktree manager. Both package extension declarations load `index.ts`; `.omp-plugin/marketplace.json` supplies discovery metadata. There is no build step or generated runtime artifact.

`worktreeStatusExtension` is the named initializer. The default export references that same function because OMP loads the extension through its default entrypoint; keep both exports aligned when changing initialization.

## Directory selection and Git inspection

`toolDirectory` resolves an explicit Bash `cwd` first, then a reliable leading `cd … &&`. It does not interpret arbitrary shell scripts or persist the shell's internal directory changes. Home-relative and relative paths are resolved before Git inspection.

`inspectWorktree` asks Git for the worktree root, branch, Git directory, and common directory. A different Git directory and common directory identify a linked worktree. Non-Git directories still have valid directory context; detached HEAD has no branch name.

## Extension lifecycle

The extension owns the last displayed text and immutable active directory snapshot. It observes tool results, not execution inputs.

- Session start and switch restore the latest saved selection. If it is unavailable, warn and append a cleared selection (`directory: null`). Later resets use the current launch directory rather than retrying that selection or an older one.
- Child and forked sessions do not restore or publish parent status.
- Resolve each successful Bash selection against the session directory, not the previous display. Restoring a snapshot never changes where a shell command runs.
- Successful Bash results refresh Git metadata even when the directory is unchanged. Errors, nonzero exits, and running or failed async results do not replace active context.
- Only explicitly selected, resumable Git directories are appended to session history. A non-Git directory is displayable but not restorable. A Verifier-recovered worktree is identified by its detached linked `checkout` root next to `handoff.json` and the repository's matching `refs/omp-verifier/deliveries/<handoff-id>` pin. Neither a temporary path nor a detached HEAD alone establishes ownership.
- Shutdown clears the active snapshot and status entry.

The exported getter and global symbol expose the same frozen snapshot to cooperating extensions. This is display context, not authority for another tool's execution directory. Keep this public boundary intact when changing rendering.

## Presentation

`formatStatus` owns plain status content and optional Ptyxis OSC 8 file links. At a worktree root it combines duplicate paths into `cwd/wt`; below it, `cwd` and `wt` remain distinct. A primary worktree matching the session directory is hidden, even on another branch. Linked worktrees retain their context.

The extension applies OMP's `text` foreground color to visible status. This keeps the directory and branch at normal readable brightness while respecting the active theme; do not hard-code white or dim the whole line. The extension clears an omitted status with `undefined`.

OMP owns hook-status placement, truncation, and the built-in footer. This plugin does not replace the built-in session-start directory or branch. The automated test theme returns text unchanged, so tests alone cannot establish contrast; use [terminal QA](/docs/qa-scenarios/status.md).

## Editor actions

`/open-in-editor` targets the active directory, with a worktree-root workspace lookup for supported VS Code-compatible commands. `/open-in-merge-editor` targets the active worktree root and uses its separate merge-editor configuration. Both spawn detached processes and report launch failures through OMP notifications. Color or layout changes must not change editor targeting.

Keep the current single-module layout unless an observed ownership or lifecycle problem justifies extraction. Directory parsing, Git inspection, formatting, and event handling are already separate functions; file size alone is not a reason to split them.
