import * as vscode from 'vscode'
import {
  builtinHasSession,
  builtinKillSession,
  builtinLaunch,
  builtinReady,
  builtinSendKeys,
  builtinSessions,
  disableBuiltin,
  initBuiltin,
} from './builtin.js'
import {
  attachArgs,
  disableTmux,
  hasSession as tmuxHasSession,
  initTmux,
  killSession as tmuxKillSession,
  listSessions as tmuxListSessions,
  sendKeys as tmuxSendKeys,
  terminalEnv,
  tmuxBinary,
  tmuxReady,
} from './tmux.js'

/**
 * One interface over the session backends, chosen by `heroCode.terminalMultiplexer`:
 *
 * - `auto`    — a private tmux server (the default),
 * - `builtin` — the extension's own session host (libghostty-vt + node-pty),
 * - `off`     — neither: one plain integrated terminal per session.
 *
 * The setting is read live, so switching needs no reload. Sessions already
 * running under one backend are not visible to the other and are not migrated.
 */

export interface MuxSession {
  /** Whether a terminal is currently attached to this session. */
  attached: boolean
  /** The pane's foreground process: `node` while Claude runs, a shell once it exits. */
  command: string
}

export interface LaunchSpec {
  shellPath: string | undefined
  shellArgs: string[]
  env: Record<string, string | null>
}

type Backend = 'tmux' | 'builtin'

function configured(): string {
  return vscode.workspace.getConfiguration('heroCode').get<string>('terminalMultiplexer') ?? 'auto'
}

/** The backend that will host the next session, or undefined for plain terminals. */
function active(): Backend | undefined {
  const mode = configured()
  if (mode === 'builtin') {
    return builtinReady() ? 'builtin' : undefined
  }
  return mode === 'auto' && tmuxReady() ? 'tmux' : undefined
}

export function muxReady(): boolean {
  return active() !== undefined
}

/** Probe and start whichever backend is selected. Safe to call again after a setting change. */
export async function initMux(context: vscode.ExtensionContext): Promise<void> {
  const mode = configured()
  if (mode === 'builtin') {
    await initBuiltin(context)
  } else if (mode === 'auto') {
    initTmux(context)
  }
}

/** Demote the selected backend for the rest of the window after it fails at runtime. */
export function disableMux(): void {
  if (configured() === 'builtin') {
    disableBuiltin()
  } else {
    disableTmux()
  }
}

export function listSessions(): Map<string, MuxSession> {
  switch (active()) {
    case 'builtin':
      return new Map(builtinSessions())
    case 'tmux':
      return tmuxListSessions()
    default:
      return new Map()
  }
}

export function hasSession(sessionId: string): boolean {
  switch (active()) {
    case 'builtin':
      return builtinHasSession(sessionId)
    case 'tmux':
      return tmuxHasSession(sessionId)
    default:
      return false
  }
}

export function killSession(sessionId: string): void {
  switch (active()) {
    case 'builtin':
      builtinKillSession(sessionId)
      break
    case 'tmux':
      tmuxKillSession(sessionId)
      break
  }
}

/** Type `text` into a session without submitting it. */
export function sendKeys(sessionId: string, text: string): boolean {
  switch (active()) {
    case 'builtin':
      return builtinSendKeys(sessionId, text)
    case 'tmux':
      return tmuxSendKeys(sessionId, text)
    default:
      return false
  }
}

/** How the VS Code terminal should attach to (or create) the session. */
export function launchSpec(sessionId: string, cwd: string, claudeCmd: string): LaunchSpec {
  if (active() === 'builtin') {
    return builtinLaunch(sessionId, cwd, claudeCmd)
  }
  return { shellPath: tmuxBinary(), shellArgs: attachArgs(sessionId, cwd, claudeCmd), env: terminalEnv() }
}
