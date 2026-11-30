import * as vscode from 'vscode'
import * as fs from 'fs'
import * as net from 'net'
import * as path from 'path'
import { spawn } from 'child_process'
import { FrameReader, T, jsonFrame, socketDir, socketPath } from './host/protocol.js'
import type { HostSessionInfo } from './host/protocol.js'
import { loginShell } from './shellEnv.js'

/**
 * The built-in session host: a background daemon (`dist/host-daemon.mjs`) owns
 * every Claude session's pty and tracks its screen with libghostty-vt, while the
 * VS Code terminal runs a thin attach client (`dist/host-client.js`). It does the
 * job tmux does for the default backend, without tmux's own key handling or
 * mouse capture getting in the way.
 *
 * The extension keeps one long-lived control connection to the daemon that is
 * pushed the session list whenever it changes. Everything the rest of the
 * extension asks synchronously ("does this session have a terminal?") reads that
 * cache.
 */

let daemonPath: string | undefined
let clientPath: string | undefined
let ready = false
let disabled = false
let started = false

let control: net.Socket | undefined
let sessions = new Map<string, HostSessionInfo>()
let reconnectTimer: NodeJS.Timeout | undefined
let disposed = false

export function builtinReady(): boolean {
  return !disabled && ready && control !== undefined && !control.destroyed
}

export function disableBuiltin(): void {
  disabled = true
}

/**
 * Both native packages must ship a binary for this platform. libghostty-vt has
 * no Intel-Mac or Windows build and node-pty has no Linux one, which in practice
 * leaves Apple Silicon Macs.
 */
function platformSupported(root: string): boolean {
  const target = `${process.platform}-${process.arch}`
  const modules = path.join(root, 'node_modules')
  return (
    fs.existsSync(path.join(modules, '@coder', 'libghostty-vt-node', 'prebuilds', target)) &&
    fs.existsSync(path.join(modules, 'node-pty', 'prebuilds', target))
  )
}

/** npm drops the exec bit on node-pty's helper, and spawning a pty fails without it. */
function fixSpawnHelper(root: string): void {
  const prebuilds = path.join(root, 'node_modules', 'node-pty', 'prebuilds')
  try {
    for (const dir of fs.readdirSync(prebuilds)) {
      const helper = path.join(prebuilds, dir, 'spawn-helper')
      if (fs.existsSync(helper)) {
        fs.chmodSync(helper, 0o755)
      }
    }
  } catch {
    // no prebuilds (a source build) — nothing to fix
  }
}

/**
 * Locate the daemon bundle and native modules, connect to a running daemon (or
 * start one), and wait for the first session list. Resolves once the backend is
 * usable or has been ruled out; never rejects.
 */
export async function initBuiltin(context: vscode.ExtensionContext): Promise<void> {
  if (started) {
    return
  }
  started = true
  disposed = false
  context.subscriptions.push({ dispose: stopBuiltin })

  const root = context.extensionPath
  const daemon = path.join(root, 'dist', 'host-daemon.mjs')
  const client = path.join(root, 'dist', 'host-client.js')
  if (!fs.existsSync(daemon) || !fs.existsSync(client) || !platformSupported(root)) {
    return
  }
  fixSpawnHelper(root)
  daemonPath = daemon
  clientPath = client

  ready = await connectControl(true)
}

function stopBuiltin(): void {
  disposed = true
  clearTimeout(reconnectTimer)
  control?.destroy()
  control = undefined
}

function startDaemon(): void {
  if (!daemonPath) {
    return
  }
  fs.mkdirSync(socketDir(), { recursive: true, mode: 0o700 })
  // VS Code's own binary doubles as a Node runtime under this flag, so there is
  // no separate Node to find or ship.
  const child = spawn(process.execPath, [daemonPath], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  child.on('error', () => undefined)
  child.unref()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Open the subscription, starting the daemon on the first refusal. */
async function connectControl(startIfMissing: boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 12; attempt++) {
    const sock = await tryConnect()
    if (sock) {
      adoptControl(sock)
      return waitForSessions()
    }
    if (startIfMissing && attempt === 0) {
      startDaemon()
    }
    await sleep(250)
  }
  return false
}

function tryConnect(): Promise<net.Socket | undefined> {
  return new Promise((resolve) => {
    const sock = net.connect(socketPath())
    sock.once('connect', () => resolve(sock))
    sock.once('error', () => {
      sock.destroy()
      resolve(undefined)
    })
  })
}

let firstSessions: (() => void) | undefined

function waitForSessions(): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 3000)
    firstSessions = () => {
      clearTimeout(timer)
      resolve(true)
    }
  })
}

function adoptControl(sock: net.Socket): void {
  control = sock
  const reader = new FrameReader()
  sock.on('data', (chunk) => {
    for (const f of reader.push(chunk)) {
      if (f.type !== T.REPLY) {
        continue
      }
      const msg = JSON.parse(f.payload.toString()) as { type: string; sessions?: HostSessionInfo[] }
      if (msg.type === 'sessions' && msg.sessions) {
        sessions = new Map(msg.sessions.map((s) => [s.id, s]))
        firstSessions?.()
        firstSessions = undefined
      }
    }
  })
  sock.on('error', () => sock.destroy())
  sock.on('close', () => {
    if (control === sock) {
      control = undefined
      sessions = new Map()
      scheduleReconnect()
    }
  })
  sock.write(jsonFrame(T.REQ, { op: 'subscribe' }))
}

/** The daemon exits when idle, or may have crashed: bring it back for the next session. */
function scheduleReconnect(): void {
  if (disposed || disabled || reconnectTimer) {
    return
  }
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = undefined
    if (!disposed) {
      ready = await connectControl(true)
    }
  }, 2000)
}

/** One-shot control request on its own connection; the reply is not needed. */
function request(req: Record<string, unknown>): void {
  const sock = net.connect(socketPath())
  sock.on('connect', () => sock.write(jsonFrame(T.REQ, req)))
  sock.on('data', () => sock.end())
  sock.on('error', () => sock.destroy())
}

export function builtinSessions(): Map<string, HostSessionInfo> {
  return sessions
}

export function builtinHasSession(sessionId: string): boolean {
  return sessions.has(sessionId)
}

export function builtinKillSession(sessionId: string): void {
  sessions.delete(sessionId)
  request({ op: 'kill', id: sessionId })
}

export function builtinSendKeys(sessionId: string, text: string): boolean {
  if (!sessions.has(sessionId)) {
    return false
  }
  request({ op: 'send', id: sessionId, text })
  return true
}

/** What to run in the VS Code terminal so it attaches to (or creates) a session. */
export function builtinLaunch(
  sessionId: string,
  cwd: string,
  claudeCmd: string,
): { shellPath: string; shellArgs: string[]; env: Record<string, string | null> } {
  return {
    shellPath: process.execPath,
    shellArgs: [clientPath ?? '', JSON.stringify({ id: sessionId, cwd, cmd: claudeCmd, shell: loginShell() })],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  }
}
