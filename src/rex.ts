import * as vscode from 'vscode'
import * as os from 'os'
import * as path from 'path'
import { execFileSync } from 'child_process'
import { findExecutable, loginShell, sq } from './shellEnv.js'
import type { RexBlockRef } from './rexTerminal.js'

/**
 * The rex backend: each open workspace folder is one rex session labelled with
 * the folder's basename, and each Claude session is one window inside it. The
 * VS Code terminal attaches to the window's block (see rexTerminal.ts), and the
 * same window stays visible in the Rex app.
 *
 * Two folders with the same basename share one rex session.
 */

export interface RexTarget {
  /** rex session label. */
  session: string
  /** rex window label, carrying the Claude session id. */
  window: string
}

export interface RexSession {
  attached: boolean
  command: string
}

const UUID_RE = /\[([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\]/

const CALL_TIMEOUT_MS = 5_000

export function rexTarget(sessionId: string, cwd: string): RexTarget {
  return { session: path.basename(cwd), window: `Claude [${sessionId}]` }
}

/** The Claude session id carried by a window label, if it is one of ours. */
export function sessionIdFromWindow(label: string): string | undefined {
  return UUID_RE.exec(label)?.[1].toLowerCase()
}

let binary: string | undefined
let disabled = false
let probed = false

export function rexReady(): boolean {
  return !disabled && binary !== undefined
}

export function disableRex(): void {
  disabled = true
}

/** Resolve the `rex` binary. Never throws; the login-shell fallback is memoized by findExecutable. */
export function initRex(): void {
  if (probed) {
    return
  }
  probed = true
  if (process.platform === 'win32') {
    return
  }
  const found = findExecutable('rex', [
    // The Rex app only puts this on PATH inside its own terminals.
    path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'com.superlogical.rex',
      'RexServer',
      'Versions',
      'Current',
      'Rex Server.app',
      'Contents',
      'MacOS',
      'rex',
    ),
    '/opt/homebrew/bin/rex',
    '/usr/local/bin/rex',
    path.join(os.homedir(), '.local', 'bin', 'rex'),
  ])
  if (found && run(found, ['version'], false) !== undefined) {
    binary = found
  }
}

/**
 * Run rex, swallowing failures. Reads pass `autostart: false` so polling never
 * boots a rex server the user is not running.
 */
function run(bin: string | undefined, args: string[], autostart: boolean): string | undefined {
  if (!bin) {
    return undefined
  }
  try {
    return execFileSync(bin, [`--autostart=${autostart}`, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: CALL_TIMEOUT_MS,
    })
  } catch {
    return undefined
  }
}

function rex(args: string[], autostart = false): string | undefined {
  return run(binary, args, autostart)
}

function json<T>(args: string[], autostart = false): T | undefined {
  const out = rex([...args, '--json'], autostart)
  if (!out) {
    return undefined
  }
  try {
    return JSON.parse(out) as T
  } catch {
    return undefined
  }
}

interface InspectedWindow {
  window_id: string
  label: string
  focused_block_id?: string
  layers?: { blocks?: { block_id: string }[] }[]
}

interface InspectedSession {
  session_id: string
  label: string
  active_window_id?: string
  /** Left out once the session's last window has exited; the empty session lingers. */
  windows?: InspectedWindow[]
}

function inspect(session: string): InspectedSession | undefined {
  return json<InspectedSession>(['session', 'inspect', session])
}

/** Distinct session labels of the open workspace folders. */
function projectLabels(): string[] {
  const folders = vscode.workspace.workspaceFolders ?? []
  return [...new Set(folders.map((f) => path.basename(f.uri.fsPath)))]
}

function foregroundCommand(session: string, window: InspectedWindow): string {
  const block = window.focused_block_id ?? window.layers?.[0]?.blocks?.[0]?.block_id
  if (!block) {
    return ''
  }
  const out = rex(['block', 'call', '-s', session, '-b', block, 'process'])
  try {
    return (JSON.parse(out ?? '{}') as { foreground?: { name?: string } }).foreground?.name ?? ''
  } catch {
    return ''
  }
}

/**
 * Our live Claude windows across the open folders, keyed by Claude session id.
 * `attached` means the window is its session's active one, which keeps the
 * activation reaper away from anything the user may be looking at.
 */
export function rexSessions(): Map<string, RexSession> {
  const result = new Map<string, RexSession>()
  for (const label of projectLabels()) {
    const session = inspect(label)
    for (const window of session?.windows ?? []) {
      const id = sessionIdFromWindow(window.label)
      if (id) {
        result.set(id, {
          attached: window.window_id === session?.active_window_id,
          command: foregroundCommand(label, window),
        })
      }
    }
  }
  return result
}

interface Found {
  session: InspectedSession
  window: InspectedWindow
}

function find(sessionId: string): Found | undefined {
  for (const label of projectLabels()) {
    const session = inspect(label)
    const window = session?.windows?.find((w) => sessionIdFromWindow(w.label) === sessionId)
    if (session && window) {
      return { session, window }
    }
  }
  return undefined
}

export function rexHasSession(sessionId: string): boolean {
  return find(sessionId) !== undefined
}

/** Close the session's window, and the rex session too when it was the last window. */
export function rexKillSession(sessionId: string): void {
  const found = find(sessionId)
  if (!found) {
    return
  }
  if ((found.session.windows?.length ?? 0) <= 1) {
    rex(['session', 'kill', found.session.session_id])
  } else {
    rex(['window', 'close', '-s', found.session.session_id, found.window.window_id])
  }
}

export function rexSendKeys(sessionId: string, text: string): boolean {
  const found = find(sessionId)
  if (!found) {
    return false
  }
  return rex(['send', '-s', found.session.session_id, '-w', found.window.window_id, '--', text]) !== undefined
}

/**
 * The server's Unix socket, from `rex whoami`. Undefined while no server runs,
 * or when the server listens on something other than a Unix socket.
 */
export function rexSocketPath(): string | undefined {
  const endpoint = json<{ endpoint?: string }>(['whoami'])?.endpoint
  if (!endpoint?.startsWith('unix://')) {
    return undefined
  }
  return decodeURIComponent(new URL(endpoint).pathname)
}

/** The session's window and its terminal block, by id, for attaching to it. */
export function rexBlock(sessionId: string): RexBlockRef | undefined {
  const found = find(sessionId)
  const block = found?.window.focused_block_id ?? found?.window.layers?.[0]?.blocks?.[0]?.block_id
  return found && block ? { session: found.session.session_id, block } : undefined
}

/** Runs claude through the login shell, leaving a shell behind when it exits. */
function launchArgv(claudeCmd: string): string[] {
  const shell = loginShell()
  return [shell, '-lic', `${claudeCmd}; exec ${sq(shell)} -l`]
}

/** Make the window its session's active one, which also keeps the activation reaper off it. */
function focus(session: InspectedSession, windowId: string): void {
  rex(['window', 'focus', '-s', session.session_id, windowId])
}

/**
 * Ensure the session's window exists and is its rex session's active window. Creates the
 * project's rex session if needed, otherwise adds a window to it. Idempotent
 * when the window already exists. Throws when rex cannot do it.
 */
export function rexOpen(sessionId: string, cwd: string, claudeCmd: string): void {
  const existing = find(sessionId)
  if (existing) {
    focus(existing.session, existing.window.window_id)
    return
  }

  const target = rexTarget(sessionId, cwd)
  const argv = launchArgv(claudeCmd)
  const created = inspect(target.session)
    ? rex(['window', 'new', target.window, '-s', target.session, '-c', cwd, '--focus=false', '--json', '--', ...argv], true)
    : rex(['new', target.session, '-c', cwd, '--window', target.window, '--json', '--', ...argv], true)
  if (created === undefined) {
    throw new Error(`rex could not start a window in session "${target.session}"`)
  }

  const session = inspect(target.session)
  const window = session?.windows?.find((w) => w.label === target.window)
  if (session && window) {
    focus(session, window.window_id)
  }
}
