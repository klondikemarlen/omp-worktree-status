import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import worktreeStatusExtension, {
  type ExtensionContext,
  type ExtensionEvent,
  type ExtensionHandler,
  formatStatus,
  getActiveWorktreeContext,
} from "./index.ts"

describe("Bash after restoring a worktree directory", () => {
  let launch: string
  let saved: string
  let nested: string
  let handlers: Map<ExtensionEvent, ExtensionHandler>
  let context: ExtensionContext
  let entries: unknown[]

  beforeEach(() => {
    launch = mkdtempSync(join(tmpdir(), "omp-resumed-bash-"))
    saved = join(launch, "user's saved worktree")
    nested = join(launch, "docs", "docs")
    mkdirSync(nested, { recursive: true })
    execFileSync("git", ["init", "-q", "-b", "main", saved])

    entries = [{ type: "custom", customType: "worktree-status", data: { directory: saved } }]
    context = {
      cwd: launch,
      sessionManager: {
        getHeader: () => null,
        getEntries: () => entries,
        appendCustomEntry(customType, data) {
          entries.push({ type: "custom", customType, data })
          return String(entries.length)
        },
      },
      ui: { setStatus() {}, notify() {}, theme: { fg: (_color, text) => text } },
    }
    handlers = new Map()
    worktreeStatusExtension({ on: (event, handler) => handlers.set(event, handler), registerCommand() {} })
    handlers.get("session_start")!({}, context)
  })

  afterEach(() => {
    handlers.get("session_shutdown")!({}, context)
    rmSync(launch, { recursive: true, force: true })
  })

  function runBash(command: string) {
    const call = { toolCallId: "bash", toolName: "bash", input: { command } }
    const revision = handlers.get("tool_call")?.(call, context)
    const input = revision?.input ?? call.input
    const cwd = typeof revision?.input.cwd === "string" ? resolve(launch, revision.input.cwd) : launch
    const output = execFileSync("bash", ["-c", String(input.command)], { cwd, encoding: "utf8" })
    handlers.get("tool_result")!({ ...call, input }, context)
    return output.trim()
  }

  test("an explicit cd after resume leaves Bash's previous directory unchanged", () => {
    expect(runBash(`cd "${saved}" && cd - >/dev/null && pwd`)).toBe(launch)
  })

  test("repeating an absolute directory selection executes in the saved directory", () => {
    const command = `cd "${saved}" && pwd`

    expect([runBash(command), runBash(command)]).toEqual([saved, saved])
  })

  test("resume publishes the saved worktree before the first Bash call", () => {
    expect(getActiveWorktreeContext()?.directory).toBe(saved)
  })

  test("an absolute directory selection restores status after visiting a subdirectory", () => {
    const statuses: Array<string | undefined> = []
    context.ui.setStatus = (_key, text) => statuses.push(text)

    runBash("cd docs && pwd")
    runBash(`cd "${saved}" && pwd`)

    expect(statuses).toEqual([
      formatStatus({ directory: join(launch, "docs"), linked: false }, launch, process.env),
      formatStatus({ directory: saved, worktree: saved, branch: "main", linked: false }, launch, process.env),
    ])
  })

  test("when Bash visits a subdirectory repeatedly, each command starts from the launch directory", () => {
    // Arrange
    const command = "cd docs/docs && pwd"

    // Act
    const firstVisit = runBash(command)
    const repeatedVisit = runBash(command)

    // Assert
    expect([firstVisit, repeatedVisit]).toEqual([nested, nested])
  })

  test("a plain Bash call after resume starts in the launch directory", () => {
    expect(runBash("pwd")).toBe(launch)
  })

  test("when a relative directory change is repeated, the published directory matches the actual destination", () => {
    // Arrange
    const command = "cd docs/docs && pwd"
    runBash(command)

    // Act
    runBash(command)

    // Assert
    expect(getActiveWorktreeContext()?.directory).toBe(nested)
  })

  test("when Bash supplies a cwd, restoring the session does not redirect the command", () => {
    // Arrange
    const call = { toolCallId: "explicit", toolName: "bash", input: { command: "pwd", cwd: launch } }

    // Act
    const revision = handlers.get("tool_call")?.(call, context)

    // Assert
    expect(revision).toBeUndefined()
  })

  test("when a plain Bash call visits the launch directory, session history keeps its original selection", () => {
    // Arrange
    const originalEntries = [...entries]

    // Act
    runBash("pwd")

    // Assert
    expect(entries).toEqual(originalEntries)
  })
})
