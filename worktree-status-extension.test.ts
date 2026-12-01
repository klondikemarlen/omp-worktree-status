import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import worktreeStatusExtension, {
  type ExtensionContext,
  type ExtensionEvent,
  type ExtensionHandler,
  getActiveWorktreeContext,
} from "./index.ts"

function createSession(cwd: string, entries: unknown[] = []) {
  const handlers = new Map<ExtensionEvent, ExtensionHandler>()
  const statuses: Array<string | undefined> = []
  const notifications: string[] = []
  const context: ExtensionContext = {
    cwd,
    sessionManager: {
      getHeader: () => null,
      getEntries: () => entries,
      appendCustomEntry(customType, data) {
        entries.push({ type: "custom", customType, data })
        return String(entries.length)
      },
    },
    ui: {
      notify(message) {
        notifications.push(message)
      },
      setStatus(_key, text) {
        statuses.push(text)
      },
      theme: { fg: (_color, text) => text },
    },
  }
  worktreeStatusExtension({
    on: (event, handler) => handlers.set(event, handler),
    registerCommand() {},
  })
  return { handlers, context, statuses, notifications }
}

function git(directory: string, ...args: string[]) {
  execFileSync("git", ["-C", directory, ...args], { stdio: "ignore" })
}

function createLinkedWorktree(sandbox: string) {
  const repository = join(sandbox, "project")
  const linked = join(sandbox, "resumed")
  mkdirSync(repository)
  git(repository, "init", "--initial-branch=main")
  git(repository, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "Initial")
  git(repository, "worktree", "add", "-b", "resumed", linked)
  return { repository, linked }
}

function savedWorktreeEntry(directory: string) {
  return { type: "custom", customType: "worktree-status", data: { directory } }
}

function displayPath(directory: string) {
  const homePrefix = `${homedir()}/`
  return directory.startsWith(homePrefix) ? `~/${directory.slice(homePrefix.length)}` : directory
}

describe("worktreeStatusExtension", () => {
  let sandbox: string
  let launch: string
  let ptyxisVersion: string | undefined

  beforeEach(() => {
    sandbox = realpathSync(mkdtempSync(join(tmpdir(), "omp-worktree-status-")))
    launch = join(sandbox, "session")
    mkdirSync(launch)
    ptyxisVersion = process.env.PTYXIS_VERSION
    delete process.env.PTYXIS_VERSION
  })

  afterEach(() => {
    if (ptyxisVersion !== undefined) {
      process.env.PTYXIS_VERSION = ptyxisVersion
    }
    rmSync(sandbox, { recursive: true, force: true })
  })

  test("when Bash visits directories from a fresh session, the status line follows the changes without repeating identical text", () => {
    // Arrange
    const { handlers, context, statuses } = createSession(launch)
    const worktree = join(sandbox, "worktree")
    const web = join(launch, "web")
    const api = join(web, "api")
    mkdirSync(worktree)
    mkdirSync(api, { recursive: true })
    handlers.get("session_start")!({}, context)
    const inputs = [
      { command: `cd "${worktree}" && git status` },
      { cwd: "web" },
      { cwd: "web/api" },
      { command: "cd web && git status" },
      { command: "cd web && git status" },
    ]

    // Act
    for (const [index, input] of inputs.entries()) {
      const event = { toolCallId: String(index), toolName: "bash", input }
      const revision = handlers.get("tool_call")!(event, context)
      handlers.get("tool_result")!({ ...event, ...revision }, context)
    }

    // Assert
    expect(statuses).toEqual([
      `cwd: ${displayPath(launch)} · not a Git worktree`,
      `cwd: ${displayPath(worktree)} · not a Git worktree`,
      `cwd: ${displayPath(web)} · not a Git worktree`,
      `cwd: ${displayPath(api)} · not a Git worktree`,
      `cwd: ${displayPath(web)} · not a Git worktree`,
    ])
  })

  test("when Bash stays in a repository whose branch is renamed, the status line shows both branches in order", () => {
    // Arrange
    const repository = join(sandbox, "repository")
    execFileSync("git", ["init", "--initial-branch=first", repository], { stdio: "ignore" })
    const { handlers, context, statuses } = createSession(launch)
    handlers.get("session_start")!({}, context)
    const event = { toolName: "bash", input: { cwd: repository } }
    handlers.get("tool_result")!(event, context)

    // Act
    git(repository, "branch", "-M", "second")
    handlers.get("tool_result")!(event, context)

    // Assert
    expect(statuses).toEqual([
      `cwd: ${displayPath(launch)} · not a Git worktree`,
      `cwd/wt: ${displayPath(repository)} · branch: first`,
      `cwd/wt: ${displayPath(repository)} · branch: second`,
    ])
  })

  test("when Bash stays in a repository whose branch is renamed, the published context reflects the new branch", () => {
    // Arrange
    const repository = join(sandbox, "repository")
    execFileSync("git", ["init", "--initial-branch=first", repository], { stdio: "ignore" })
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)
    const event = { toolName: "bash", input: { cwd: repository } }
    handlers.get("tool_result")!(event, context)

    // Act
    git(repository, "branch", "-M", "second")
    handlers.get("tool_result")!(event, context)

    // Assert
    expect(getActiveWorktreeContext()).toMatchObject({ directory: repository, branch: "second" })
  })

  test("when a session starts without a saved worktree, it publishes the launch directory", () => {
    // Arrange
    const { handlers, context } = createSession(launch)

    // Act
    handlers.get("session_start")!({}, context)

    // Assert
    expect(getActiveWorktreeContext()).toEqual({ directory: launch, linked: false })
  })

  describe.each([
    { condition: "returns an error result", result: { isError: true } },
    { condition: "exits with a nonzero code", result: { details: { exitCode: 1 } } },
    { condition: "is still running asynchronously", result: { details: { async: { state: "running" as const } } } },
    { condition: "fails asynchronously", result: { details: { async: { state: "failed" as const } } } },
  ])("Bash $condition", ({ condition, result }) => {
    test(`when Bash ${condition}, the published context does not move`, () => {
      // Arrange
      const failed = join(sandbox, "failed")
      mkdirSync(failed)
      const { handlers, context } = createSession(launch)
      handlers.get("session_start")!({}, context)

      // Act
      handlers.get("tool_result")!({ toolName: "bash", input: { cwd: failed }, ...result }, context)

      // Assert
      expect(getActiveWorktreeContext()).toEqual({ directory: launch, linked: false })
    })

    test(`when Bash ${condition}, session history retains only the successful worktree selection`, () => {
      // Arrange
      const { repository, linked } = createLinkedWorktree(sandbox)
      const entries: unknown[] = []
      const { handlers, context } = createSession(repository, entries)
      handlers.get("session_start")!({}, context)
      handlers.get("tool_result")!({ toolName: "bash", input: { cwd: linked } }, context)

      // Act
      handlers.get("tool_result")!({ toolName: "bash", input: { cwd: repository }, ...result }, context)
      handlers.get("session_shutdown")!({}, context)

      // Assert
      expect(entries).toEqual([{ type: "custom", customType: "worktree-status", data: { directory: linked } }])
    })
  })

  test("when Bash succeeds in another directory, it publishes that directory", () => {
    // Arrange
    const directory = join(sandbox, "other")
    mkdirSync(directory)
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)

    // Act
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: directory } }, context)

    // Assert
    expect(getActiveWorktreeContext()).toEqual({ directory, linked: false })
  })

  test("when Bash publishes a successful result, consumers get a frozen context", () => {
    // Arrange
    const directory = join(sandbox, "other")
    mkdirSync(directory)
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)

    // Act
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: directory } }, context)

    // Assert
    expect(Object.isFrozen(getActiveWorktreeContext() ?? {})).toBe(true)
  })

  test("when a Bash result has a semicolon-delimited cd, the published context falls back to the launch directory", () => {
    // Arrange
    const directory = join(sandbox, "other")
    mkdirSync(directory)
    const missing = join(sandbox, "missing")
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: directory } }, context)

    // Act
    handlers.get("tool_result")!({ toolName: "bash", input: { command: `cd "${missing}"; true` } }, context)

    // Assert
    expect(getActiveWorktreeContext()).toEqual({ directory: launch, linked: false })
  })

  test("when Bash runs without a cwd or leading cd, the published context returns to the launch directory", () => {
    // Arrange
    const directory = join(sandbox, "other")
    mkdirSync(directory)
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: directory } }, context)

    // Act
    handlers.get("tool_result")!({ toolName: "bash", input: { command: "git status" } }, context)

    // Assert
    expect(getActiveWorktreeContext()).toEqual({ directory: launch, linked: false })
  })

  test("when switching to a session with another launch directory, it publishes the new launch directory", () => {
    // Arrange
    const directory = join(sandbox, "other")
    mkdirSync(directory)
    const nextLaunch = join(sandbox, "next-session")
    mkdirSync(nextLaunch)
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: directory } }, context)

    // Act
    handlers.get("session_switch")!({}, { ...context, cwd: nextLaunch })

    // Assert
    expect(getActiveWorktreeContext()).toEqual({ directory: nextLaunch, linked: false })
  })

  test("when a session shuts down, it unpublishes the active context", () => {
    // Arrange
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)

    // Act
    handlers.get("session_shutdown")!({}, context)

    // Assert
    expect(getActiveWorktreeContext()).toBeUndefined()
  })

  test("when the launch directory is blank, session startup leaves no active context", () => {
    // Arrange
    const { handlers, context } = createSession(launch)
    handlers.get("session_start")!({}, context)

    // Act
    handlers.get("session_start")!({}, { ...context, cwd: " " })

    // Assert
    expect(getActiveWorktreeContext()).toBeUndefined()
  })

  test("when restarting after a successful linked worktree selection, the session restores its full context", () => {
    // Arrange
    const { repository, linked } = createLinkedWorktree(sandbox)
    const entries: unknown[] = []
    const initial = createSession(repository, entries)
    initial.handlers.get("session_start")!({}, initial.context)
    initial.handlers.get("tool_result")!({ toolName: "bash", input: { cwd: linked } }, initial.context)
    initial.handlers.get("session_shutdown")!({}, initial.context)
    const resumed = createSession(repository, entries)

    // Act
    resumed.handlers.get("session_start")!({}, resumed.context)

    // Assert
    expect(getActiveWorktreeContext()).toEqual({
      directory: linked,
      worktree: linked,
      branch: "resumed",
      linked: true,
    })
  })

  test("when starting with a saved linked worktree, the status line displays the restored checkout", () => {
    // Arrange
    const { repository, linked } = createLinkedWorktree(sandbox)
    const { handlers, context, statuses } = createSession(repository, [savedWorktreeEntry(linked)])

    // Act
    handlers.get("session_start")!({}, context)

    // Assert
    expect(statuses.at(-1)).toBe(`cwd/wt: ${displayPath(linked)} · branch: resumed`)
  })

  test("when the saved linked worktree exists, session startup does not warn", () => {
    // Arrange
    const { repository, linked } = createLinkedWorktree(sandbox)
    const { handlers, context, notifications } = createSession(repository, [savedWorktreeEntry(linked)])

    // Act
    handlers.get("session_start")!({}, context)

    // Assert
    expect(notifications).toEqual([])
  })

  test("when Bash succeeds in a worktree after launching from a missing directory, it publishes the worktree context", () => {
    // Arrange
    const { linked } = createLinkedWorktree(sandbox)
    const { handlers, context } = createSession(join(sandbox, "missing"))
    handlers.get("session_start")!({}, context)

    // Act
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: linked } }, context)

    // Assert
    expect(getActiveWorktreeContext()).toMatchObject({
      directory: linked,
      worktree: linked,
      branch: "resumed",
      linked: true,
    })
  })

  test("when Bash succeeds in a worktree after launching from a missing directory, the status line shows the checkout", () => {
    // Arrange
    const { linked } = createLinkedWorktree(sandbox)
    const missing = join(sandbox, "missing")
    const { handlers, context, statuses } = createSession(missing)
    handlers.get("session_start")!({}, context)

    // Act
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: linked } }, context)

    // Assert
    expect(statuses.at(-1)).toBe(`cwd/wt: ${displayPath(linked)} · branch: resumed`)
  })

  test("when launching without a saved worktree from a missing directory, a successful Bash result does not warn", () => {
    // Arrange
    const { linked } = createLinkedWorktree(sandbox)
    const { handlers, context, notifications } = createSession(join(sandbox, "missing"))

    // Act
    handlers.get("session_start")!({}, context)
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: linked } }, context)

    // Assert
    expect(notifications).toEqual([])
  })

  test("when a child session starts with a saved linked worktree, it does not publish the parent selection", () => {
    // Arrange
    const { repository, linked } = createLinkedWorktree(sandbox)
    const { handlers, context } = createSession(repository, [savedWorktreeEntry(linked)])
    context.sessionManager.getHeader = () => ({ parentSession: "parent-session" })

    // Act
    handlers.get("session_start")!({}, context)

    // Assert
    expect(getActiveWorktreeContext()).toBeUndefined()
  })

  test("when a child session starts with a saved linked worktree, it does not warn", () => {
    // Arrange
    const { repository, linked } = createLinkedWorktree(sandbox)
    const { handlers, context, notifications } = createSession(repository, [savedWorktreeEntry(linked)])
    context.sessionManager.getHeader = () => ({ parentSession: "parent-session" })

    // Act
    handlers.get("session_start")!({}, context)

    // Assert
    expect(notifications).toEqual([])
  })

  test("when a saved worktree is unavailable, the session publishes the launch directory", () => {
    // Arrange
    const missing = join(sandbox, "missing")
    const { handlers, context } = createSession(launch, [savedWorktreeEntry(missing)])

    // Act
    handlers.get("session_start")!({}, context)

    // Assert
    expect(getActiveWorktreeContext()).toEqual({ directory: launch, linked: false })
  })

  test("when a saved worktree is unavailable, the session explains the fallback", () => {
    // Arrange
    const missing = join(sandbox, "missing")
    const { handlers, context, notifications } = createSession(launch, [savedWorktreeEntry(missing)])

    // Act
    handlers.get("session_start")!({}, context)

    // Assert
    expect(notifications).toEqual(["Saved worktree is unavailable; using the session directory."])
  })
})
