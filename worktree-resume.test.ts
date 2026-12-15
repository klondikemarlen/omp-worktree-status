import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import worktreeStatusExtension, {
  type ExtensionContext,
  type ExtensionEvent,
  type ExtensionHandler,
  getActiveWorktreeContext,
} from "./index.ts"

function startSession(cwd: string, entries: unknown[], warnings: string[] = []) {
  const handlers = new Map<ExtensionEvent, ExtensionHandler>()
  const context: ExtensionContext = {
    cwd,
    sessionManager: {
      getHeader: () => null,
      getEntries: () => entries,
      appendCustomEntry(customType, data) {
        entries.push({
          type: "custom",
          customType,
          data,
        })
        return String(entries.length)
      },
    },
    ui: {
      notify(message) {
        warnings.push(message)
      },
      setStatus() {},
      theme: {
        fg: (_color, text) => text,
      },
    },
  }

  worktreeStatusExtension({
    on: (event, handler) => handlers.set(event, handler),
    registerCommand() {},
  })
  handlers.get("session_start")!({}, context)

  return Object.assign(function selectDirectory(directory: string) {
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: directory } }, context)
  }, {
    finishBash(command: string, exitCode: number, output = "") {
      handlers.get("tool_result")!({
        toolName: "bash",
        input: { command },
        content: [{ type: "text", text: output }],
        details: { exitCode },
      }, context)
    },
  })
}

describe("worktree selection across resume", () => {
  let sandbox: string
  let repository: string
  let workingDirectory: string
  let entries: unknown[]

  function git(...args: string[]) {
    execFileSync("git", ["-C", repository, ...args], {
      stdio: "ignore",
    })
  }

  function createDetachedCheckout(handoffId: string) {
    const handoffDirectory = join(sandbox, handoffId)
    const checkout = join(handoffDirectory, "checkout")
    mkdirSync(handoffDirectory)
    writeFileSync(join(handoffDirectory, "handoff.json"), JSON.stringify({
      id: handoffId,
    }))
    git("worktree", "add", "--detach", checkout, "HEAD")
    return checkout
  }

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), "worktree-resume-"))
    repository = join(sandbox, "project")
    workingDirectory = join(sandbox, "feature")
    entries = []
    mkdirSync(repository)
    git("init", "--initial-branch=main")
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "Initial")
    git("worktree", "add", "-b", "feature", workingDirectory)
  })

  afterEach(() => {
    rmSync(sandbox, {
      recursive: true,
      force: true,
    })
  })

  test("when a selected worktree is retired, later resumes do not repeat the fallback warning", () => {
    // Arrange
    const warnings: string[] = []
    const selectDirectory = startSession(repository, entries)
    selectDirectory(workingDirectory)
    git("worktree", "remove", workingDirectory)

    // Act
    startSession(repository, entries, warnings)
    startSession(repository, entries, warnings)

    // Assert
    expect(warnings).toEqual(["Saved worktree is unavailable; using the session directory."])
  })

  test("when Git successfully removes the saved checkout, resume uses the launch directory silently", () => {
    // Arrange
    const warnings: string[] = []
    const selectDirectory = startSession(repository, entries)
    selectDirectory(workingDirectory)

    // Act
    git("worktree", "remove", workingDirectory)
    selectDirectory.finishBash("git worktree remove ../feature", 0)
    startSession(repository, entries, warnings)

    // Assert
    expect(warnings).toEqual([])
  })

  test("when delivery confirms retirement of the saved worktree root, resume clears a saved subdirectory", () => {
    // Arrange
    const warnings: string[] = []
    const directory = join(workingDirectory, "src")
    mkdirSync(directory)
    const selectDirectory = startSession(repository, entries)
    selectDirectory(directory)

    // Act
    git("worktree", "remove", workingDirectory)
    selectDirectory.finishBash("set -e; retire-merged-worktree merge \"$task\" --pr 74", 0, JSON.stringify({
      merge: { state: "merged" },
      worktree: { resource: workingDirectory, status: "removed" },
    }))
    startSession(repository, entries, warnings)

    // Assert
    expect(warnings).toEqual([])
  })

  test("when the delivery helper does not confirm removal, resume still warns about a missing checkout", () => {
    // Arrange
    const warnings: string[] = []
    const selectDirectory = startSession(repository, entries)
    selectDirectory(workingDirectory)

    // Act
    git("worktree", "remove", workingDirectory)
    selectDirectory.finishBash("retire-merged-worktree closeout \"$task\" --pr 74", 0, JSON.stringify({
      merge: { state: "merged" },
      worktree: { resource: workingDirectory, status: "retained" },
    }))
    startSession(repository, entries, warnings)

    // Assert
    expect(warnings).toEqual(["Saved worktree is unavailable; using the session directory."])
  })

  test("when a different worktree is retired, resume preserves the saved checkout", () => {
    // Arrange
    const other = join(sandbox, "feature-other")
    git("worktree", "add", "-b", "other", other)
    const selectDirectory = startSession(repository, entries)
    selectDirectory(workingDirectory)

    // Act
    git("worktree", "remove", other)
    selectDirectory.finishBash("git worktree remove ../feature-other", 0)
    startSession(repository, entries)

    // Assert
    expect(getActiveWorktreeContext()?.directory).toBe(workingDirectory)
  })

  test("when a new worktree is selected after fallback, resume restores the new selection", () => {
    // Arrange
    const nextWorktree = join(sandbox, "next-feature")
    const selectDirectory = startSession(repository, entries)
    selectDirectory(workingDirectory)
    git("worktree", "remove", workingDirectory)
    git("worktree", "add", "-b", "next-feature", nextWorktree)
    const selectAfterFallback = startSession(repository, entries)

    // Act
    selectAfterFallback(nextWorktree)
    startSession(repository, entries)

    // Assert
    expect(getActiveWorktreeContext()?.directory).toBe(nextWorktree)
  })

  test("when Bash visits a non-Git QA directory, resume restores the selected worktree", () => {
    // Arrange
    const scratch = join(sandbox, "qa")
    mkdirSync(scratch)
    const selectDirectory = startSession(repository, entries)
    selectDirectory(workingDirectory)

    // Act
    selectDirectory(scratch)
    startSession(repository, entries)

    // Assert
    expect(getActiveWorktreeContext()?.directory).toBe(workingDirectory)
  })

  test("when a Verifier checkout is released after use, resume restores the selected worktree", () => {
    // Arrange
    const handoffId = randomUUID()
    const pin = `refs/omp-verifier/deliveries/${handoffId}`
    git("update-ref", pin, "HEAD")
    const checkout = createDetachedCheckout(handoffId)
    const subdirectory = join(checkout, "src")
    mkdirSync(subdirectory)
    const selectDirectory = startSession(repository, entries)
    selectDirectory(workingDirectory)

    // Act
    selectDirectory(subdirectory)
    git("worktree", "remove", checkout)
    git("update-ref", "-d", pin)
    startSession(repository, entries)

    // Assert
    expect(getActiveWorktreeContext()?.directory).toBe(workingDirectory)
  })

  test("when a detached checkout resembles a handoff but has no matching pin, resume restores it", () => {
    // Arrange
    const checkout = createDetachedCheckout(randomUUID())
    const selectDirectory = startSession(repository, entries)

    // Act
    selectDirectory(checkout)
    startSession(repository, entries)

    // Assert
    expect(getActiveWorktreeContext()?.directory).toBe(checkout)
  })
})
