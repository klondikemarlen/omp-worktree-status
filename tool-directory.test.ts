import { homedir } from "node:os"

import { describe, expect, test } from "bun:test"

import { toolDirectory } from "./index.ts"

describe("toolDirectory", () => {
  test("when Bash specifies an explicit cwd and a leading cd, the explicit cwd wins", () => {
    // Arrange
    const input = {
      cwd: "/tmp/worktree",
      command: "cd /ignored && git status",
    }

    // Act
    const directory = toolDirectory(input, "/tmp/session")

    // Assert
    expect(directory).toBe("/tmp/worktree")
  })

  test("when Bash starts with a home-relative cd followed by &&, the resolved directory is returned", () => {
    // Arrange
    const input = {
      command: "cd ~/code/wrap-issue-438 && git status --short",
    }

    // Act
    const directory = toolDirectory(input, "/tmp/session")

    // Assert
    expect(directory).toBe(`${homedir()}/code/wrap-issue-438`)
  })

  test("when Bash starts with a cd followed by a semicolon, no directory is inferred", () => {
    // Arrange
    const input = {
      command: "cd /missing; true",
    }

    // Act
    const directory = toolDirectory(input, "/tmp/session")

    // Assert
    expect(directory).toBeUndefined()
  })
})
