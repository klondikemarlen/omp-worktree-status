import { execFileSync, spawn } from "node:child_process"
import { accessSync, constants, existsSync, readdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const STATUS_KEY = "worktree-status"
export const ACTIVE_WORKTREE_CONTEXT = Symbol.for("omp-worktree-status.active-worktree-context")

type ToolInput = Record<string, unknown>
type GitRunner = (cwd: string, args: string[]) => string | undefined

export type ExtensionContext = {
  cwd: string
  sessionManager: {
    getHeader(): { parentSession?: unknown } | null
    getEntries?(): unknown[]
    appendCustomEntry?(customType: string, data: Record<string, unknown>): string
  }
  ui: {
    notify(message: string, type?: "info" | "warning" | "error"): void
    setStatus(key: string, text: string | undefined): void
    theme: { fg(color: string, text: string): string }
  }
}

export type ExtensionEvent = "session_start" | "session_switch" | "session_shutdown" | "tool_call" | "tool_result"
type ExtensionEventPayload = {
  toolCallId?: string
  toolName?: string
  input?: ToolInput
  details?: { exitCode?: number; async?: { state?: "running" | "completed" | "failed" } }
  isError?: boolean
}

export type ExtensionHandler = (event: ExtensionEventPayload, ctx: ExtensionContext) => { input: ToolInput } | void
export type CommandHandler = (args: string, ctx: ExtensionContext) => Promise<void>

export type ExtensionApi = {
  on(event: ExtensionEvent, handler: ExtensionHandler): void
  registerCommand(name: string, options: { description?: string; handler: CommandHandler }): void
}

export type WorktreeStatus = {
  directory: string
  worktree?: string
  branch?: string
  linked: boolean
}

export type ActiveWorktreeContext = Readonly<WorktreeStatus>

export function getActiveWorktreeContext(): ActiveWorktreeContext | undefined {
  return (globalThis as Record<symbol, ActiveWorktreeContext | undefined>)[ACTIVE_WORKTREE_CONTEXT]
}

type StatusEnvironment = { PTYXIS_VERSION?: string }

function unquote(directory: string): string | undefined {
  if (directory.startsWith("'") && directory.endsWith("'")) {
    return directory.slice(1, -1)
  }

  if (directory.startsWith('"') && directory.endsWith('"')) {
    return directory.slice(1, -1)
  }

  if (/^[^\s;&|]+$/.test(directory)) {
    return directory
  }
}

function expandHomeDirectory(directory: string): string {
  if (directory === "~" || directory.startsWith("~/")) {
    return `${homedir()}${directory.slice(1)}`
  }

  return directory
}

function literalCommandDirectory(command: string): string | undefined {
  // Accept simple quoted paths or a bare word with backslash escapes.
  // Don't evaluate expansions or normalize ".." to decide if Bash needs a base.
  const match = /^[ \t]*cd(?:[ \t]+--)?[ \t]+(?:'([^']*)'|"([^"$`\\]*)"|((?:[A-Za-z0-9_./:+,@%-]|\\[^\n])+))[ \t]*&&/.exec(command)
  if (!match) return

  return match[1] ?? match[2] ?? match[3].replace(/\\(.)/gs, "$1")
}

function commandDirectory(command: string, cwd: string): string | undefined {
  const directory = command.match(/^\s*cd(?:\s+--)?\s+((?:'[^']*'|"[^"]*"|[^\s;&|]+))\s*&&/)?.[1]
  const parsed = directory && unquote(directory)
  if (!parsed) {
    return undefined
  }

  return resolve(cwd, expandHomeDirectory(parsed))
}

export function toolDirectory(input: ToolInput, sessionCwd: string): string | undefined {
  if (typeof input.cwd === "string" && input.cwd.trim()) {
    const directory = input.cwd.trim()
    const expanded = expandHomeDirectory(directory)
    if (isAbsolute(expanded)) {
      return expanded
    }

    return resolve(sessionCwd, expanded)
  }

  if (typeof input.command === "string") {
    return commandDirectory(input.command, sessionCwd)
  }
}

function runGit(cwd: string, args: string[]): string | undefined {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch {
    return undefined
  }
}

export type EditorEnvironment = { VISUAL?: string; EDITOR?: string }

export function getEditorCommand(
  environment: EditorEnvironment = process.env,
  platform = process.platform,
): string | undefined {
  const configured = environment.VISUAL?.trim() || environment.EDITOR?.trim()
  if (configured) {
    return configured
  }

  if (platform === "win32") {
    return "notepad"
  }
}

export type MergeEditorEnvironment = { MERGE_EDITOR?: string; PATH?: string }

function commandArguments(command: string): string[] {
  return command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((argument) => argument.replace(/^["']|["']$/g, "")) ?? []
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function commandOnPath(command: string, environment: MergeEditorEnvironment): boolean {
  const [executable] = commandArguments(command)
  if (!executable) {
    return false
  }

  if (executable.includes("/") || executable.includes("\\")) {
    return isExecutable(executable)
  }

  const searchPath = environment.PATH ?? process.env.PATH ?? ""
  return searchPath.split(delimiter).some((directory) => isExecutable(join(directory, executable)))
}

export function getMergeEditorCommand(
  directory: string,
  environment: MergeEditorEnvironment = process.env,
  git: GitRunner = runGit,
): string | undefined {
  const configured = environment.MERGE_EDITOR?.trim()
  if (configured) {
    return configured
  }

  const mergeTool = git(directory, ["config", "--get", "merge.tool"])
  if (mergeTool && commandOnPath(mergeTool, environment)) {
    return mergeTool
  }
}

function workspaceFile(directory: string): string | undefined {
  try {
    const workspace = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".code-workspace"))
      .sort((a, b) => a.name.localeCompare(b.name))[0]
    return workspace && join(directory, workspace.name)
  } catch {
    return undefined
  }
}

function launchEditor(editor: string, args: string[], onError?: (error: Error) => void): void {
  const child = spawn(editor, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })

  if (onError) {
    child.once("error", onError)
  }

  child.unref()
}

export function openInEditor(
  editorCommand: string,
  directory: string,
  onError?: (error: Error) => void,
  workspaceDirectory = directory,
): void {
  const [editor, ...args] = commandArguments(editorCommand)
  if (!editor) {
    throw new Error("Editor command is empty.")
  }

  const isCodeEditor = /(?:^|[/\\])(?:code(?:-insiders)?|codium|cursor|windsurf|devin(?:-desktop)?)(?:\.exe)?$/i.test(editor)
  if (isCodeEditor) {
    const target = workspaceFile(workspaceDirectory) ?? directory
    args.push("--new-window", target)
  } else {
    args.push(directory)
  }

  launchEditor(editor, args, onError)
}

export function openInMergeEditor(
  mergeEditorCommand: string,
  directory: string,
  onError?: (error: Error) => void,
): void {
  const [editor, ...args] = commandArguments(mergeEditorCommand)
  if (!editor) {
    throw new Error("Merge editor command is empty.")
  }

  args.push(directory)
  launchEditor(editor, args, onError)
}

export function inspectWorktree(directory: string, git: GitRunner = runGit): WorktreeStatus {
  const worktree = git(directory, ["rev-parse", "--show-toplevel"])
  if (!worktree) {
    return { directory, linked: false }
  }

  const gitDir = git(directory, ["rev-parse", "--absolute-git-dir"])
  const commonDir = git(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
  const branch = git(directory, ["branch", "--show-current"]) || undefined

  return { directory, worktree, branch, linked: Boolean(gitDir && commonDir && gitDir !== commonDir) }
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function isResumableWorktree(status: WorktreeStatus): boolean {
  if (!status.worktree) {
    return false
  }

  if (!status.linked || status.branch || basename(status.worktree) !== "checkout") {
    return true
  }

  const handoffDirectory = dirname(status.worktree)
  if (!existsSync(join(handoffDirectory, "handoff.json"))) {
    return true
  }

  // Verifier pins its recovered checkout in this repository for the life of the handoff.
  const deliveryRef = `refs/omp-verifier/deliveries/${basename(handoffDirectory)}`
  return !runGit(status.worktree, ["show-ref", "--verify", "--hash", deliveryRef])
}

function savedDirectory(entry: unknown): string | undefined {
  if (
    !entry ||
    typeof entry !== "object" ||
    !("type" in entry) ||
    !("customType" in entry) ||
    !("data" in entry) ||
    entry.type !== "custom" ||
    entry.customType !== STATUS_KEY ||
    !entry.data ||
    typeof entry.data !== "object" ||
    !("directory" in entry.data)
  ) {
    return undefined
  }

  const { directory } = entry.data
  if (typeof directory === "string" && directory.trim()) {
    return directory
  }
}

function latestSavedDirectory(entries: readonly unknown[]): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const directory = savedDirectory(entries[index])
    if (directory) {
      return directory
    }
  }

  return undefined
}

function formatStatusPath(path: string, home: string, environment: StatusEnvironment): string {
  let label = path
  if (path === home) {
    label = "~"
  } else if (path.startsWith(`${home}/`)) {
    label = `~/${relative(home, path)}`
  }

  if (!environment.PTYXIS_VERSION) {
    return label
  }

  const url = pathToFileURL(resolve(path)).href
  return `\u001B]8;;${url}\u001B\\${label}\u001B]8;;\u001B\\`
}

export function formatStatus(
  status: WorktreeStatus,
  sessionDirectory = status.directory,
  environment: StatusEnvironment = {},
): string {
  const root = status.worktree && canonicalPath(status.worktree)
  if (root && !status.linked && root === canonicalPath(sessionDirectory)) {
    return ""
  }

  const home = homedir()
  const directoryText = formatStatusPath(status.directory, home, environment)
  const details: string[] = []
  if (root && canonicalPath(status.directory) === root) {
    details.push(`cwd/wt: ${directoryText}`)
  } else {
    details.push(`cwd: ${directoryText}`)
    if (status.worktree) {
      const worktreeText = formatStatusPath(status.worktree, home, environment)
      details.push(`wt: ${worktreeText}`)
    }
  }

  if (status.branch) {
    details.push(`branch: ${status.branch}`)
  } else if (status.worktree) {
    details.push("branch: detached")
  } else {
    details.push("not a Git worktree")
  }

  return details.join(" · ")
}

export function worktreeStatusExtension(pi: ExtensionApi): void {
  let activeText: string | undefined
  let activeContext: ActiveWorktreeContext | undefined
  let sessionDirectory: string | undefined
  let restoredBashDirectory: string | undefined
  const redirectedCalls = new Map<string, { input: ToolInput; directory: string }>()

  Object.defineProperty(globalThis, ACTIVE_WORKTREE_CONTEXT, {
    configurable: true,
    get: () => activeContext,
  })

  const clear = () => {
    restoredBashDirectory = undefined
    redirectedCalls.clear()
    activeContext = undefined
    activeText = undefined
  }

  const update = (ctx: ExtensionContext, status: WorktreeStatus) => {
    const parentSession = ctx.sessionManager.getHeader()?.parentSession
    if (typeof parentSession === "string" && parentSession.length > 0) {
      return
    }

    activeContext = Object.freeze({ ...status })

    const text = formatStatus(status, ctx.cwd, process.env)
    if (text === activeText) {
      return
    }

    activeText = text
    if (!text) {
      ctx.ui.setStatus(STATUS_KEY, undefined)
      return
    }

    ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("text", text))
  }

  const reset = (ctx: ExtensionContext) => {
    clear()
    sessionDirectory = ctx.cwd.trim() || undefined
    const parentSession = ctx.sessionManager.getHeader()?.parentSession
    if (!sessionDirectory || (typeof parentSession === "string" && parentSession.length > 0)) {
      ctx.ui.setStatus(STATUS_KEY, undefined)
      return
    }

    const restoredDirectory = latestSavedDirectory(ctx.sessionManager.getEntries?.() ?? [])
    if (restoredDirectory) {
      const status = existsSync(restoredDirectory) && inspectWorktree(restoredDirectory)
      if (status && status.worktree) {
        restoredBashDirectory = restoredDirectory
        update(ctx, status)
        return
      }

      ctx.ui.notify("Saved worktree is unavailable; using the session directory.", "warning")
    }

    update(ctx, inspectWorktree(sessionDirectory))
  }

  const ensureSession = (ctx: ExtensionContext) => {
    if (sessionDirectory !== (ctx.cwd.trim() || undefined)) {
      reset(ctx)
    }
  }

  pi.registerCommand("open-in-editor", {
    description: "Open the active directory in $VISUAL or $EDITOR.",
    handler: async (_args, ctx) => {
      const editor = getEditorCommand()
      if (!editor) {
        ctx.ui.notify("No editor configured. Set $VISUAL or $EDITOR, then run /open-in-editor.", "error")
        return
      }

      const directory = activeContext?.directory ?? ctx.cwd
      const worktree = inspectWorktree(directory).worktree ?? directory
      const notifyLaunchError = () => {
        ctx.ui.notify(`Could not start ${editor}. Verify $VISUAL or $EDITOR, then try /open-in-editor.`, "error")
      }

      try {
        openInEditor(editor, directory, notifyLaunchError, worktree)
      } catch {
        notifyLaunchError()
      }
    },
  })

  pi.registerCommand("open-in-merge-editor", {
    description: "Open the active worktree in $MERGE_EDITOR or Git merge.tool.",
    handler: async (_args, ctx) => {
      const directory = activeContext?.directory ?? ctx.cwd
      const editor = getMergeEditorCommand(directory)
      if (!editor) {
        ctx.ui.notify("No merge editor configured. Set $MERGE_EDITOR or Git merge.tool, then run /open-in-merge-editor.", "error")
        return
      }

      const worktree = inspectWorktree(directory).worktree ?? directory
      const notifyLaunchError = () => {
        ctx.ui.notify(`Could not start ${editor}. Verify $MERGE_EDITOR or Git merge.tool, then try /open-in-merge-editor.`, "error")
      }

      try {
        openInMergeEditor(editor, worktree, notifyLaunchError)
      } catch {
        notifyLaunchError()
      }
    },
  })

  pi.on("session_start", (_event, ctx) => reset(ctx))
  pi.on("session_switch", (_event, ctx) => reset(ctx))
  pi.on("tool_call", (event, ctx) => {
    ensureSession(ctx)
    if (
      event.toolName !== "bash" ||
      !event.toolCallId ||
      typeof event.input?.command !== "string" ||
      (typeof event.input.cwd === "string" && event.input.cwd.trim()) ||
      !restoredBashDirectory ||
      restoredBashDirectory === ctx.cwd
    ) {
      return
    }

    // Bash starts each call in the session cwd. A literal leading cd selects
    // the restored base without treating a previous command's cd as sticky.
    const quotedDirectory = restoredBashDirectory.replaceAll("'", "'\\''")
    const prefix = `cd '${quotedDirectory}' && `
    const command = event.input.command
    redirectedCalls.set(event.toolCallId, { input: event.input, directory: restoredBashDirectory })
    if (command.startsWith(prefix) || literalCommandDirectory(command) === restoredBashDirectory) {
      return
    }

    return { input: { ...event.input, command: prefix + command } }
  })
  pi.on("tool_result", (event, ctx) => {
    ensureSession(ctx)
    const redirected = event.toolCallId ? redirectedCalls.get(event.toolCallId) : undefined
    if (event.toolCallId) {
      redirectedCalls.delete(event.toolCallId)
    }

    if (
      event.toolName !== "bash" ||
      !event.input ||
      event.isError ||
      event.details?.async?.state === "running" ||
      event.details?.async?.state === "failed" ||
      (event.details?.exitCode !== undefined && event.details.exitCode !== 0)
    ) {
      return
    }

    const selectedDirectory = toolDirectory(redirected?.input ?? event.input, redirected?.directory ?? ctx.cwd)
    const directory = selectedDirectory ?? redirected?.directory ?? ctx.cwd
    if (!directory) {
      return
    }

    const status = inspectWorktree(directory)
    update(ctx, status)

    if (selectedDirectory && isResumableWorktree(status)) {
      ctx.sessionManager.appendCustomEntry?.(STATUS_KEY, {
        directory: selectedDirectory,
      })
    }
  })
  pi.on("session_shutdown", (_event, ctx) => {
    sessionDirectory = undefined
    clear()
    ctx.ui.setStatus(STATUS_KEY, undefined)
  })
}

export default worktreeStatusExtension
