import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, test } from "bun:test"

import { inspectWorktree } from "./index.ts"

describe("inspectWorktree", () => {
  test("when a directory is inside a linked checkout, the status includes its worktree root and branch", () => {
    // Arrange
    const sandbox = mkdtempSync(join(tmpdir(), "omp-worktree-status-"))

    try {
      const canonicalSandbox = realpathSync(sandbox)
      const repository = join(canonicalSandbox, "wrap")
      const worktree = join(canonicalSandbox, "wrap-issue-438")
      const directory = join(worktree, "api")
      execFileSync("git", ["init", "--initial-branch=main", repository], { stdio: "ignore" })
      execFileSync("git", [
        "-C", repository,
        "-c", "user.name=Test",
        "-c", "user.email=test@example.com",
        "-c", "commit.gpgSign=false",
        "commit", "--allow-empty", "-m", "Initial",
      ], { stdio: "ignore" })
      execFileSync("git", [
        "-C", repository, "worktree", "add", "-b", "issue-438/prevent-stale-uat-back-merge", worktree,
      ], { stdio: "ignore" })
      mkdirSync(directory)

      // Act
      const status = inspectWorktree(directory)

      // Assert
      expect(status).toEqual({
        directory,
        worktree,
        branch: "issue-438/prevent-stale-uat-back-merge",
        linked: true,
      })
    } finally {
      rmSync(sandbox, {
        force: true,
        recursive: true,
      })
    }
  })

  test("when a directory is the primary checkout, it is not reported as linked", () => {
    // Arrange
    const sandbox = mkdtempSync(join(tmpdir(), "omp-worktree-status-"))

    try {
      const project = join(sandbox, "project")
      execFileSync("git", ["init", "--initial-branch=main", project], { stdio: "ignore" })

      // Act
      const status = inspectWorktree(project)

      // Assert
      expect(status.linked).toBe(false)
    } finally {
      rmSync(sandbox, {
        force: true,
        recursive: true,
      })
    }
  })

  test("when the directory is outside Git, the status contains no worktree metadata", () => {
    // Arrange
    const sandbox = mkdtempSync(join(tmpdir(), "omp-worktree-status-"))

    try {
      // Act
      const status = inspectWorktree(sandbox)

      // Assert
      expect(status).toEqual({
        directory: sandbox,
        linked: false,
      })
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })
})
