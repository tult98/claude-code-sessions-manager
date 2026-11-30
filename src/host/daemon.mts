import * as fs from 'fs'
import * as net from 'net'
import nodePty from 'node-pty'
import type { IPty } from 'node-pty'
import { createTerminal } from '@coder/libghostty-vt-node'
import type { GhosttyVtTerminal } from '@coder/libghostty-vt-node'
import { FrameReader, PROTOCOL_VERSION, T, frame, jsonFrame, socketDir, socketPath } from './protocol.js'
import type { Hello, HostSessionInfo } from './protocol.js'
import { ModeTracker, renderScreen } from './render.mjs'

/**
 * The session host: a long-lived background process that owns every Claude
 * session's pty, so a session keeps running when its VS Code terminal is closed
 * or swapped for another. Each pty's output also feeds a libghostty-vt screen, so
 * a terminal that attaches later is handed the current screen, not a blank one.
 *
 * Runs under VS Code's own binary as `ELECTRON_RUN_AS_NODE`, started detached by
 * the extension; it exits once it has hosted nothing for a while.
 */

const SCROLLBACK = 2000
const IDLE_EXIT_MS = 60_000
const COMMAND_POLL_MS = 2_000

interface Session {
  id: string
  pty: IPty
  term: GhosttyVtTerminal
  modes: ModeTracker
  client?: net.Socket
  cols: number
  rows: number
  command: string
}

const sessions = new Map<string, Session>()
const subscribers = new Set<net.Socket>()
let idleTimer: NodeJS.Timeout | undefined

function sq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Refresh and return the pty's foreground process name (empty if the pty is gone). */
function foreground(s: Session): string {
  try {
    s.command = s.pty.process
  } catch {
    s.command = ''
  }
  return s.command
}

function info(): HostSessionInfo[] {
  return [...sessions.values()].map((s) => ({ id: s.id, attached: !!s.client, command: foreground(s) }))
}

function broadcast(): void {
  if (subscribers.size === 0) {
    return
  }
  const msg = jsonFrame(T.REPLY, { type: 'sessions', sessions: info() })
  for (const sub of subscribers) {
    sub.write(msg)
  }
}

function armIdleExit(): void {
  if (sessions.size > 0) {
    clearTimeout(idleTimer)
    idleTimer = undefined
    return
  }
  idleTimer ??= setTimeout(() => {
    if (sessions.size === 0 && subscribers.size === 0) {
      shutdown()
    } else {
      idleTimer = undefined
      armIdleExit()
    }
  }, IDLE_EXIT_MS)
}

function shutdown(): void {
  try {
    fs.unlinkSync(socketPath())
  } catch {
    // already gone
  }
  process.exit(0)
}

function spawnSession(hello: Hello): Session {
  const env: Record<string, string> = { ...hello.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  // The attach client runs under VS Code's binary in node mode; that flag must
  // not leak into the session or an Electron app launched from it would break.
  delete env.ELECTRON_RUN_AS_NODE

  // `-lic` is login + interactive, so the rc files a normal terminal sources are
  // sourced here and `claude` resolves on PATH the same way. When claude exits a
  // live shell stays behind rather than the session vanishing.
  const inner = `${hello.cmd}; exec ${sq(hello.shell)} -l`
  const pty = nodePty.spawn(hello.shell, ['-lic', inner], {
    name: 'xterm-256color',
    cols: hello.cols,
    rows: hello.rows,
    cwd: hello.cwd,
    env,
    encoding: null,
  })
  const term = createTerminal({ cols: hello.cols, rows: hello.rows, scrollbackLimit: SCROLLBACK })
  const session: Session = {
    id: hello.id,
    pty,
    term,
    modes: new ModeTracker(),
    cols: hello.cols,
    rows: hello.rows,
    command: '',
  }

  pty.onData((raw) => {
    const data = typeof raw === 'string' ? Buffer.from(raw) : raw
    term.feed(data)
    session.modes.scan(data)
    session.client?.write(frame(T.DATA, data))
  })
  pty.onExit(({ exitCode }) => {
    sessions.delete(session.id)
    if (session.client) {
      session.client.write(jsonFrame(T.EXIT, { code: exitCode }))
      session.client.end()
    }
    term.dispose()
    broadcast()
    armIdleExit()
  })

  sessions.set(session.id, session)
  clearTimeout(idleTimer)
  idleTimer = undefined
  return session
}

function resize(session: Session, cols: number, rows: number): void {
  if (cols < 1 || rows < 1 || (cols === session.cols && rows === session.rows)) {
    return
  }
  session.cols = cols
  session.rows = rows
  try {
    session.pty.resize(cols, rows)
  } catch {
    // pty already gone
  }
  session.term.resize(cols, rows)
}

function attach(sock: net.Socket, hello: Hello, reader: FrameReader): void {
  let session = sessions.get(hello.id)
  const existing = !!session
  if (!session) {
    try {
      session = spawnSession(hello)
    } catch (err) {
      sock.write(frame(T.ERROR, `could not start session: ${(err as Error).message}`))
      sock.end()
      return
    }
  } else {
    resize(session, hello.cols, hello.rows)
  }

  // One terminal per session: a newer attach replaces the old one, like `tmux -D`.
  const previous = session.client
  session.client = sock
  if (previous && previous !== sock) {
    previous.write(jsonFrame(T.EXIT, { code: 0, replaced: true }))
    previous.end()
  }

  if (existing) {
    const snap = session.term.snapshot({ includeCells: true, includeScrollback: true })
    sock.write(frame(T.DATA, renderScreen(snap, session.modes.sequences())))
  }

  const target = session
  const onFrames = (frames: ReturnType<FrameReader['push']>): void => {
    for (const f of frames) {
      if (f.type === T.DATA) {
        target.pty.write(f.payload)
      } else if (f.type === T.RESIZE) {
        const { cols, rows } = JSON.parse(f.payload.toString()) as { cols: number; rows: number }
        resize(target, cols, rows)
      }
    }
  }
  sock.removeAllListeners('data')
  sock.on('data', (chunk) => onFrames(reader.push(chunk)))
  sock.on('close', () => {
    if (target.client === sock) {
      target.client = undefined
      broadcast()
    }
  })
  broadcast()
}

function handleRequest(sock: net.Socket, req: { op: string; id?: string; text?: string }): void {
  const reply = (value: unknown): void => {
    sock.write(jsonFrame(T.REPLY, value))
  }
  switch (req.op) {
    case 'ping':
      reply({ type: 'pong', version: PROTOCOL_VERSION, pid: process.pid })
      break
    case 'subscribe':
      subscribers.add(sock)
      sock.on('close', () => subscribers.delete(sock))
      reply({ type: 'sessions', sessions: info() })
      break
    case 'list':
      reply({ type: 'sessions', sessions: info() })
      break
    case 'kill': {
      const session = req.id ? sessions.get(req.id) : undefined
      session?.pty.kill()
      reply({ type: 'ok', ok: !!session })
      break
    }
    case 'send': {
      const session = req.id ? sessions.get(req.id) : undefined
      if (session && typeof req.text === 'string') {
        session.pty.write(req.text)
      }
      reply({ type: 'ok', ok: !!session })
      break
    }
    default:
      reply({ type: 'error', error: `unknown op ${req.op}` })
  }
}

function onConnection(sock: net.Socket): void {
  const reader = new FrameReader()
  sock.on('error', () => sock.destroy())
  sock.on('data', (chunk) => {
    for (const f of reader.push(chunk)) {
      if (f.type === T.HELLO) {
        attach(sock, JSON.parse(f.payload.toString()) as Hello, reader)
        return
      }
      if (f.type === T.REQ) {
        handleRequest(sock, JSON.parse(f.payload.toString()))
      }
    }
  })
}

function listen(): void {
  fs.mkdirSync(socketDir(), { recursive: true, mode: 0o700 })
  const path = socketPath()
  const server = net.createServer(onConnection)
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EADDRINUSE') {
      process.exit(1)
    }
    // Something holds the socket: a live daemon means we are redundant, a stale
    // file means we take over.
    const probe = net.connect(path)
    probe.on('connect', () => {
      probe.destroy()
      process.exit(0)
    })
    probe.on('error', () => {
      fs.unlinkSync(path)
      server.listen(path)
    })
  })
  server.listen(path, () => fs.chmodSync(path, 0o600))
}

setInterval(() => {
  if (subscribers.size === 0) {
    return
  }
  let changed = false
  for (const s of sessions.values()) {
    const before = s.command
    if (foreground(s) !== before) {
      changed = true
    }
  }
  if (changed) {
    broadcast()
  }
}, COMMAND_POLL_MS).unref()

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
process.on('uncaughtException', () => {
  // A single bad connection must not take every session down with it.
})
listen()
armIdleExit()
