import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { readFile, watch } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import worktreeStatusExtension, {
  ACTIVE_WORKTREE_CONTEXT,
  type CommandHandler,
  type ExtensionContext,
  type ExtensionEvent,
  type ExtensionHandler,
  openInEditor,
  openInMergeEditor,
} from "./index.ts"

let directory: string
let previousWorktreeContext: PropertyDescriptor | undefined
const previousEnvironment = new Map<string, string | undefined>()

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "omp-editor-launch-")))
  previousWorktreeContext = Object.getOwnPropertyDescriptor(globalThis, ACTIVE_WORKTREE_CONTEXT)
})

afterEach(() => {
  for (const [key, value] of previousEnvironment) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  previousEnvironment.clear()

  if (previousWorktreeContext) {
    Object.defineProperty(globalThis, ACTIVE_WORKTREE_CONTEXT, previousWorktreeContext)
  } else {
    Reflect.deleteProperty(globalThis, ACTIVE_WORKTREE_CONTEXT)
  }

  rmSync(directory, { force: true, recursive: true })
})

function setEnvironment(environment: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(environment)) {
    if (!previousEnvironment.has(key)) {
      previousEnvironment.set(key, process.env[key])
    }

    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
}

function writeRecordingEditor(editor: string) {
  // Rename only after writing every argument so the watcher cannot read a partial list.
  writeFileSync(editor, `#!/bin/sh
printf '%s\\n' "$@" > "$OMP_EDITOR_OUTPUT.tmp"
/bin/mv "$OMP_EDITOR_OUTPUT.tmp" "$OMP_EDITOR_OUTPUT"
`, { mode: 0o755 })
}

async function readLaunchedArguments(output: string) {
  const outputName = basename(output)
  for await (const { filename } of watch(dirname(output), { signal: AbortSignal.timeout(3000) })) {
    if (filename === outputName) {
      return readFile(output, "utf8")
    }
  }

  throw new Error(`Editor did not record its arguments in ${output}.`)
}

function registerEditorCommands() {
  const commands = new Map<string, CommandHandler>()
  const handlers = new Map<ExtensionEvent, ExtensionHandler>()
  worktreeStatusExtension({
    on: (event, handler) => handlers.set(event, handler),
    registerCommand: (name, { handler }) => commands.set(name, handler),
  })
  return { commands, handlers }
}

function editorContext(cwd: string, notify: ExtensionContext["ui"]["notify"] = () => {}): ExtensionContext {
  return {
    cwd,
    sessionManager: { getHeader: () => null },
    ui: {
      notify,
      setStatus() {},
      theme: { fg(_color: string, text: string) { return text } },
    },
  }
}

describe("/open-in-editor", () => {
  test("when Bash visits a different directory, it opens that directory in VISUAL", async () => {
    // Arrange
    const activeDirectory = join(directory, "active-worktree")
    const editor = join(directory, "editor")
    const output = join(directory, "opened-arguments")
    mkdirSync(activeDirectory)
    writeRecordingEditor(editor)
    setEnvironment({ VISUAL: editor, EDITOR: undefined, OMP_EDITOR_OUTPUT: output })
    const context = editorContext(directory)
    const { commands, handlers } = registerEditorCommands()
    handlers.get("tool_result")!({ toolName: "bash", input: { command: `cd "${activeDirectory}" && git status` } }, context)
    const launchedArguments = readLaunchedArguments(output)

    // Act
    await commands.get("open-in-editor")!("", context)
    const args = await launchedArguments

    // Assert
    expect(args).toBe(`${activeDirectory}\n`)
  })

  test("when VS Code opens a nested Git directory, it opens the first root workspace in a new window", async () => {
    // Arrange
    const activeDirectory = join(directory, "nested")
    const editor = join(directory, "code")
    const workspace = join(directory, "project.code-workspace")
    const output = join(directory, "opened-arguments")
    mkdirSync(activeDirectory)
    execFileSync("git", ["init", "-q", directory])
    writeRecordingEditor(editor)
    writeFileSync(join(directory, "z-project.code-workspace"), "{}")
    writeFileSync(workspace, "{}")
    setEnvironment({ VISUAL: editor, OMP_EDITOR_OUTPUT: output })
    const context = editorContext(activeDirectory)
    const { commands, handlers } = registerEditorCommands()
    handlers.get("session_start")!({}, context)
    const launchedArguments = readLaunchedArguments(output)

    // Act
    await commands.get("open-in-editor")!("", context)
    const args = await launchedArguments

    // Assert
    expect(args).toBe(`--new-window\n${workspace}\n`)
  })

  test("when no editor is configured, it tells the user how to configure one", async () => {
    // Arrange
    const notifications: string[] = []
    const context = editorContext(directory, (message) => notifications.push(message))
    setEnvironment({ VISUAL: undefined, EDITOR: undefined })
    const { commands } = registerEditorCommands()

    // Act
    await commands.get("open-in-editor")!("", context)

    // Assert
    expect(notifications).toEqual(["No editor configured. Set $VISUAL or $EDITOR, then run /open-in-editor."])
  })
})

describe("openInEditor", () => {
  test("when a VS Code-compatible editor has no workspace file, it opens the directory in a new window", async () => {
    // Arrange
    const editor = join(directory, "devin-desktop")
    const output = join(directory, "opened-arguments")
    writeRecordingEditor(editor)
    setEnvironment({ OMP_EDITOR_OUTPUT: output })
    const launchedArguments = readLaunchedArguments(output)

    // Act
    openInEditor(editor, directory)
    const args = await launchedArguments

    // Assert
    expect(args).toBe(`--new-window\n${directory}\n`)
  })

  test("when the editor path and an argument contain quoted spaces, it launches with the original argument boundaries", async () => {
    // Arrange
    const editor = join(directory, "editor with spaces")
    const output = join(directory, "opened-arguments")
    writeRecordingEditor(editor)
    setEnvironment({ OMP_EDITOR_OUTPUT: output })
    const launchedArguments = readLaunchedArguments(output)

    // Act
    openInEditor(`"${editor}" "--wait for editor"`, directory)
    const args = await launchedArguments

    // Assert
    expect(args).toBe(`--wait for editor\n${directory}\n`)
  })
})

describe("/open-in-merge-editor", () => {
  test("when Bash runs from a nested Git directory, it opens the worktree root in MERGE_EDITOR", async () => {
    // Arrange
    const sessionDirectory = join(directory, "session")
    const worktree = join(directory, "worktree")
    const nestedDirectory = join(worktree, "nested")
    const editor = join(directory, "merge-editor")
    const output = join(directory, "opened-arguments")
    mkdirSync(sessionDirectory)
    mkdirSync(nestedDirectory, { recursive: true })
    execFileSync("git", ["init", "-q", worktree])
    writeRecordingEditor(editor)
    setEnvironment({ MERGE_EDITOR: editor, OMP_EDITOR_OUTPUT: output })
    const context = editorContext(sessionDirectory)
    const { commands, handlers } = registerEditorCommands()
    handlers.get("tool_result")!({ toolName: "bash", input: { cwd: nestedDirectory } }, context)
    const launchedArguments = readLaunchedArguments(output)

    // Act
    await commands.get("open-in-merge-editor")!("", context)
    const args = await launchedArguments

    // Assert
    expect(args).toBe(`${worktree}\n`)
  })

  test("when no merge editor is configured, it tells the user how to configure one", async () => {
    // Arrange
    const notifications: string[] = []
    const context = editorContext(directory, (message) => notifications.push(message))
    setEnvironment({ MERGE_EDITOR: undefined, PATH: "" })
    const { commands } = registerEditorCommands()

    // Act
    await commands.get("open-in-merge-editor")!("", context)

    // Assert
    expect(notifications).toEqual(["No merge editor configured. Set $MERGE_EDITOR or Git merge.tool, then run /open-in-merge-editor."])
  })
})

describe("openInMergeEditor", () => {
  test("when the merge editor command has a quoted path and an argument, it passes the argument before the worktree directory", async () => {
    // Arrange
    const editor = join(directory, "merge editor")
    const output = join(directory, "opened-arguments")
    writeRecordingEditor(editor)
    setEnvironment({ OMP_EDITOR_OUTPUT: output })
    const launchedArguments = readLaunchedArguments(output)

    // Act
    openInMergeEditor(`"${editor}" "--background"`, directory)
    const args = await launchedArguments

    // Assert
    expect(args).toBe(`--background\n${directory}\n`)
  })
})
