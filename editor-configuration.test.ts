import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { getEditorCommand, getMergeEditorCommand } from "./index.ts"

describe("getEditorCommand", () => {
  test("when VISUAL and EDITOR are set, it uses VISUAL", () => {
    // Arrange
    const environment = { VISUAL: "code", EDITOR: "vim" }

    // Act
    const command = getEditorCommand(environment)

    // Assert
    expect(command).toBe("code")
  })

  test("when only EDITOR is set, it uses EDITOR", () => {
    // Arrange
    const environment = { EDITOR: "vim" }

    // Act
    const command = getEditorCommand(environment)

    // Assert
    expect(command).toBe("vim")
  })

  test("when neither variable is set on Windows, it uses Notepad", () => {
    // Arrange
    const environment = {}

    // Act
    const command = getEditorCommand(environment, "win32")

    // Assert
    expect(command).toBe("notepad")
  })

  test("when neither variable is set on a Unix host, it returns no editor", () => {
    // Arrange
    const environment = {}

    // Act
    const command = getEditorCommand(environment, "linux")

    // Assert
    expect(command).toBeUndefined()
  })
})

describe("getMergeEditorCommand", () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "omp-merge-editor-config-"))
  })

  afterEach(() => {
    rmSync(directory, { force: true, recursive: true })
  })

  test("when MERGE_EDITOR and Git merge.tool are set, it uses MERGE_EDITOR with its arguments", () => {
    // Arrange
    execFileSync("git", ["init", "-q", directory])
    execFileSync("git", ["config", "--local", "merge.tool", "smerge"], { cwd: directory })
    writeFileSync(join(directory, "smerge"), "", { mode: 0o755 })
    const environment = { MERGE_EDITOR: "smerge --new-window", PATH: directory }

    // Act
    const command = getMergeEditorCommand(directory, environment)

    // Assert
    expect(command).toBe("smerge --new-window")
  })

  test("when Git merge.tool is executable on PATH, it uses that tool", () => {
    // Arrange
    execFileSync("git", ["init", "-q", directory])
    execFileSync("git", ["config", "--local", "merge.tool", "smerge"], { cwd: directory })
    writeFileSync(join(directory, "smerge"), "", { mode: 0o755 })
    const environment = { PATH: directory }

    // Act
    const command = getMergeEditorCommand(directory, environment)

    // Assert
    expect(command).toBe("smerge")
  })

  test("when Git merge.tool is missing from PATH, it returns no merge editor", () => {
    // Arrange
    execFileSync("git", ["init", "-q", directory])
    execFileSync("git", ["config", "--local", "merge.tool", "missing-merge-editor"], { cwd: directory })
    const environment = { PATH: directory }

    // Act
    const command = getMergeEditorCommand(directory, environment)

    // Assert
    expect(command).toBeUndefined()
  })
})
