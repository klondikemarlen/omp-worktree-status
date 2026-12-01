import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, test } from "bun:test"

import { formatStatus } from "./index.ts"

describe("formatStatus", () => {
  test("when the cwd is below a linked worktree root, the cwd and worktree have separate labels", () => {
    // Arrange
    const status = {
      directory: "/code/wrap-issue-438/api",
      worktree: "/code/wrap-issue-438",
      branch: "issue-438/prevent-stale-uat-back-merge",
      linked: true,
    }

    // Act
    const text = formatStatus(status)

    // Assert
    expect(text).toBe(
      "cwd: /code/wrap-issue-438/api · wt: /code/wrap-issue-438 · branch: issue-438/prevent-stale-uat-back-merge",
    )
  })

  test("when the cwd is the linked worktree root, one label serves both paths", () => {
    // Arrange
    const status = {
      directory: "/code/wrap-issue-438",
      worktree: "/code/wrap-issue-438",
      branch: "issue-438/prevent-stale-uat-back-merge",
      linked: true,
    }

    // Act
    const text = formatStatus(status, "/code/session")

    // Assert
    expect(text).toBe("cwd/wt: /code/wrap-issue-438 · branch: issue-438/prevent-stale-uat-back-merge")
  })

  test("when the normalized session directory is the primary worktree on main, the status is omitted", () => {
    // Arrange
    const status = {
      directory: "/code/project/subdir",
      worktree: "/code/project",
      branch: "main",
      linked: false,
    }

    // Act
    const text = formatStatus(status, "/code/project/../project")

    // Assert
    expect(text).toBe("")
  })

  test("when the session directory is the primary worktree on a feature branch, the status is omitted", () => {
    // Arrange
    const status = {
      directory: "/code/project/subdir",
      worktree: "/code/project",
      branch: "feature",
      linked: false,
    }

    // Act
    const text = formatStatus(status, "/code/project")

    // Assert
    expect(text).toBe("")
  })

  test("when the primary worktree differs from the session directory, the status is shown", () => {
    // Arrange
    const status = {
      directory: "/code/project/subdir",
      worktree: "/code/project",
      branch: "main",
      linked: false,
    }

    // Act
    const text = formatStatus(status, "/code/session")

    // Assert
    expect(text).toBe("cwd: /code/project/subdir · wt: /code/project · branch: main")
  })

  test("when the session directory is a linked worktree, the status is still shown", () => {
    // Arrange
    const status = {
      directory: "/code/project/subdir",
      worktree: "/code/project",
      branch: "main",
      linked: true,
    }

    // Act
    const text = formatStatus(status, "/code/project")

    // Assert
    expect(text).toBe("cwd: /code/project/subdir · wt: /code/project · branch: main")
  })

  test("when the session directory symlinks to the primary worktree, the status is omitted", () => {
    // Arrange
    const sandbox = mkdtempSync(join(tmpdir(), "omp-worktree-status-"))

    try {
      const project = join(sandbox, "project")
      const sessionDirectory = join(sandbox, "project-link")
      mkdirSync(project)
      symlinkSync(project, sessionDirectory, "dir")
      const status = {
        directory: project,
        worktree: project,
        branch: "main",
        linked: false,
      }

      // Act
      const text = formatStatus(status, sessionDirectory)

      // Assert
      expect(text).toBe("")
    } finally {
      rmSync(sandbox, {
        force: true,
        recursive: true,
      })
    }
  })

  test("when both paths are the home directory, the combined path is displayed as a bare tilde", () => {
    // Arrange
    const home = homedir()
    const status = {
      directory: home,
      worktree: home,
      branch: "feature",
      linked: false,
    }

    // Act
    const text = formatStatus(status, "/tmp/session")

    // Assert
    expect(text).toBe("cwd/wt: ~ · branch: feature")
  })

  test("when the worktree root is inside the home directory, the combined path starts with ~/", () => {
    // Arrange
    const project = join(homedir(), "code", "project")
    const status = {
      directory: project,
      worktree: project,
      branch: "feature",
      linked: false,
    }

    // Act
    const text = formatStatus(status, "/tmp/session")

    // Assert
    expect(text).toBe("cwd/wt: ~/code/project · branch: feature")
  })

  test("when a path only shares a prefix with the home directory, it stays absolute", () => {
    // Arrange
    const home = homedir()
    const project = `${home}-other/project`
    const status = {
      directory: project,
      worktree: project,
      branch: "feature",
      linked: false,
    }

    // Act
    const text = formatStatus(status, "/tmp/session")

    // Assert
    expect(text).toBe(`cwd/wt: ${home}-other/project · branch: feature`)
  })

  test("when Ptyxis displays distinct cwd and worktree paths, each path links to its encoded file URL", () => {
    // Arrange
    const status = {
      directory: "/tmp/project with spaces",
      worktree: "/tmp/worktree#one",
      branch: "feature",
      linked: false,
    }
    const environment = {
      PTYXIS_VERSION: "48.0",
    }

    // Act
    const text = formatStatus(status, status.directory, environment)

    // Assert
    expect(text).toBe(
      "cwd: \u001B]8;;file:///tmp/project%20with%20spaces\u001B\\/tmp/project with spaces\u001B]8;;\u001B\\"
      + " · wt: \u001B]8;;file:///tmp/worktree%23one\u001B\\/tmp/worktree#one\u001B]8;;\u001B\\"
      + " · branch: feature",
    )
  })

  test("when a terminal other than Ptyxis displays distinct paths, both labels and the branch remain plain text", () => {
    // Arrange
    const status = {
      directory: "/tmp/project with spaces",
      worktree: "/tmp/worktree#one",
      branch: "feature",
      linked: false,
    }

    // Act
    const text = formatStatus(status, status.directory, {})

    // Assert
    expect(text).toBe("cwd: /tmp/project with spaces · wt: /tmp/worktree#one · branch: feature")
  })

  test("when Ptyxis displays the worktree root as the cwd, the combined path has one file URL", () => {
    // Arrange
    const status = {
      directory: "/tmp/worktree#one",
      worktree: "/tmp/worktree#one",
      branch: "feature",
      linked: false,
    }
    const environment = {
      PTYXIS_VERSION: "48.0",
    }

    // Act
    const text = formatStatus(status, "/tmp/session", environment)

    // Assert
    expect(text).toBe("cwd/wt: \u001B]8;;file:///tmp/worktree%23one\u001B\\/tmp/worktree#one\u001B]8;;\u001B\\ · branch: feature")
  })
})
