import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import worktreeStatusExtension, {
  type ExtensionContext,
  type ExtensionEvent,
  type ExtensionHandler,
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
    nested = join(saved, "docs", "docs")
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
    const revision = handlers.get("tool_call")!(call, context)
    const input = revision?.input ?? call.input
    const output = execFileSync("bash", ["-c", String(input.command)], { cwd: launch, encoding: "utf8" })
    handlers.get("tool_result")!({ ...call, input }, context)
    return output.trim()
  }

  test("when the command already selects the restored directory, repeated calls keep their arguments", () => {
    const command = `cd "${saved}" && pwd`
    const call = { toolCallId: "bash", toolName: "bash", input: { command } }

    const firstRevision = handlers.get("tool_call")!(call, context)
    handlers.get("tool_result")!(call, context)
    const repeatedRevision = handlers.get("tool_call")!(call, context)

    expect([firstRevision, repeatedRevision]).toEqual([undefined, undefined])
  })

  test("an escaped literal selecting the saved directory keeps its original command", () => {
    const escaped = saved.replace(/[ ']/g, "\\$&")
    const call = { toolCallId: "bash", toolName: "bash", input: { command: `cd ${escaped} && pwd` } }

    const revision = handlers.get("tool_call")!(call, context)

    expect(revision).toBeUndefined()
  })

  test("when the leading cd expands PWD, Bash expands it from the restored directory", () => {
    mkdirSync(join(saved, saved), { recursive: true })
    const command = `cd "${saved}/$PWD/.." && pwd`

    expect(runBash(command)).toBe(join(saved, launch))
  })

  test("repeating an absolute directory selection executes in the saved directory", () => {
    const command = `cd "${saved}" && pwd`

    expect([runBash(command), runBash(command)]).toEqual([saved, saved])
  })

  test("an absolute directory selection restores status after visiting a subdirectory", () => {
    runBash("cd docs && pwd")
    runBash(`cd "${saved}" && pwd`)

    expect(getActiveWorktreeContext()?.directory).toBe(saved)
  })

  test("when Bash visits a subdirectory repeatedly, each command starts from the saved directory", () => {
    // Arrange
    const command = "cd docs/docs && pwd"

    // Act
    const firstVisit = runBash(command)
    const repeatedVisit = runBash(command)
    const plainPwd = runBash("pwd")

    // Assert
    expect([firstVisit, repeatedVisit, plainPwd]).toEqual([nested, nested, saved])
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
    const revision = handlers.get("tool_call")!(call, context)

    // Assert
    expect(revision).toBeUndefined()
  })

  test("when a plain Bash call uses the restored directory, session history keeps its original selection", () => {
    // Arrange
    const originalEntries = [...entries]

    // Act
    runBash("pwd")

    // Assert
    expect(entries).toEqual(originalEntries)
  })
})
