import * as vscode from 'vscode'
import {
  disableRex,
  initRex,
  rexHasSession,
  rexKillSession,
  rexBlock,
  rexOpen,
  rexReady,
  rexSendKeys,
  rexSessions,
  rexSocketPath,
} from './rex.js'
import { RexTerminal } from './rexTerminal.js'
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
 * - `rex`     - a rex window per Claude session, all in one dedicated rex
 *                session, which the VS Code terminal attaches to,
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

/** How the VS Code terminal attaches: a tmux client process, or a pseudoterminal streaming from rex. */
export type LaunchSpec =
  | { shellPath: string | undefined; shellArgs: string[]; env: Record<string, string | null> }
  | { pty: RexTerminal }

type Backend = 'tmux' | 'rex'

function configured(): string {
  return vscode.workspace.getConfiguration('heroCode').get<string>('terminalMultiplexer') ?? 'auto'
}

/** The backend that will host the next session, or undefined for plain terminals. */
function active(): Backend | undefined {
  const mode = configured()
  if (mode === 'rex') {
    return rexReady() ? 'rex' : undefined
  }
  return mode === 'auto' && tmuxReady() ? 'tmux' : undefined
}

/** Whether sessions are hosted in rex windows right now. */
export function rexActive(): boolean {
  return active() === 'rex'
}

export function muxReady(): boolean {
  return active() !== undefined
}

/** Probe and start whichever backend is selected. Safe to call again after a setting change. */
export async function initMux(context: vscode.ExtensionContext): Promise<void> {
  const mode = configured()
  if (mode === 'rex') {
    initRex()
    if (!rexReady()) {
      void vscode.window.showWarningMessage(
        'Claude Code Sessions Manager could not find the rex CLI; using one terminal per session.',
      )
    }
  } else if (mode === 'auto') {
    initTmux(context)
  }
}

/** Demote the selected backend for the rest of the window after it fails at runtime. */
export function disableMux(): void {
  if (configured() === 'rex') {
    disableRex()
  } else {
    disableTmux()
  }
}

export function listSessions(): Map<string, MuxSession> {
  switch (active()) {
    case 'rex':
      return rexSessions()
    case 'tmux':
      return tmuxListSessions()
    default:
      return new Map()
  }
}

export function hasSession(sessionId: string): boolean {
  switch (active()) {
    case 'rex':
      return rexHasSession(sessionId)
    case 'tmux':
      return tmuxHasSession(sessionId)
    default:
      return false
  }
}

export function killSession(sessionId: string): void {
  switch (active()) {
    case 'rex':
      rexKillSession(sessionId)
      break
    case 'tmux':
      tmuxKillSession(sessionId)
      break
  }
}

/** Type `text` into a session without submitting it. */
export function sendKeys(sessionId: string, text: string): boolean {
  switch (active()) {
    case 'rex':
      return rexSendKeys(sessionId, text)
    case 'tmux':
      return tmuxSendKeys(sessionId, text)
    default:
      return false
  }
}

/**
 * How the VS Code terminal should attach to (or create) the session. Under rex
 * this first creates the session's window. Throws when rex cannot.
 */
export function launchSpec(sessionId: string, cwd: string, claudeCmd: string): LaunchSpec {
  if (active() === 'rex') {
    rexOpen(sessionId, cwd, claudeCmd)
    return { pty: new RexTerminal({ socketPath: rexSocketPath, resolve: () => rexBlock(sessionId) }) }
  }
  return { shellPath: tmuxBinary(), shellArgs: attachArgs(sessionId, cwd, claudeCmd), env: terminalEnv() }
}
