# Changelog

## 0.4.16

- Resume quietly in the session directory after confirmed retirement of the saved worktree. Unexpectedly unavailable worktrees still warn once.

## 0.4.15

- Resume warns once when the saved worktree is unavailable. Later resumes use the launch directory until you select another worktree.

## 0.4.14

- Resuming restores the worktree display only. Bash commands are no longer rewritten to start in the saved directory; use an explicit `cd` to work there.

## 0.4.13

- Status paths and editor commands keep their existing behavior. Their implementation now shares path formatting and editor-launch logic, with regression tests grouped by behavior.

## 0.4.12

- Fixed the growing status path when repeating a relative `cd` in separate Bash calls ([#65](https://github.com/klondikemarlen/omp-worktree-status/pull/65)).
- Plugin releases now publish automatically when a version bump merges to `main`.

## 0.4.11

- Resume in the last selected worktree after using a non-Git scratch directory or a recovered Verifier checkout. Both still show their live status while in use.

## 0.4.10

- Export a named extension initializer while preserving OMP's default entrypoint.
- Make guard clauses, status branches, and editor-launch calls easier to review without changing behavior.

## 0.4.9

- Render worktree directory and branch context at the active theme's normal text brightness.
- Document extension invariants, terminal QA scenarios, and the GitHub release/install procedure.

## 0.4.8

- Combine duplicate command-directory and worktree-root status paths.

## 0.4.7

- Open the active worktree in a configured merge editor.

## 0.4.6

- Cover stale-session linked-worktree status refreshes.

## 0.4.5

- Run implicit Bash calls in the restored worktree after session resume.

## 0.4.4

- Restore a saved linked-worktree status when an OMP session resumes.

## 0.4.3

- Hide redundant primary worktree status after resumed sessions.

## 0.4.2

- Force GitHub plugin installation during release verification.

## 0.4.1

- Keep worktree status aligned with current branch and session context.

## 0.4.0

- Expose immutable active worktree context to cooperating extensions after successful Bash commands.

## 0.3.1

- Resolve relative Bash tool directories from the session root.

## 0.3.0

- Open active worktree VS Code workspace files in new editor windows.

## 0.2.0

- Add `/open-in-editor` for the active Bash directory, using `$VISUAL` then `$EDITOR`.

## 0.1.0

- Show the latest Bash working directory, Git worktree root, and branch in OMP hook status.
