import * as net from 'net'
import { FrameReader, T, frame, jsonFrame, socketPath } from './protocol.js'
import type { Hello } from './protocol.js'

/**
 * The process that runs inside the VS Code terminal. It owns no session: it
 * connects to the session host, asks to attach to (or create) one, and shuttles
 * bytes between the terminal and the host. Closing the terminal just drops this
 * connection; the session carries on in the host.
 */

const spec = JSON.parse(process.argv[2] ?? '{}') as Pick<Hello, 'id' | 'cwd' | 'cmd' | 'shell'>

const env: Record<string, string> = {}
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') {
    env[key] = value
  }
}

function size(): { cols: number; rows: number } {
  return { cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 }
}

let rawMode = false
function leave(code: number, message?: string): never {
  if (rawMode) {
    process.stdin.setRawMode(false)
  }
  if (message) {
    process.stderr.write(`\r\n${message}\r\n`)
  }
  process.exit(code)
}

const sock = net.connect(socketPath())
const reader = new FrameReader()

sock.on('connect', () => {
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    rawMode = true
  }
  const hello: Hello = { ...spec, env, ...size() }
  sock.write(jsonFrame(T.HELLO, hello))

  process.stdin.on('data', (chunk: Buffer) => sock.write(frame(T.DATA, chunk)))
  process.stdout.on('resize', () => sock.write(jsonFrame(T.RESIZE, size())))
})

sock.on('data', (chunk) => {
  for (const f of reader.push(chunk)) {
    if (f.type === T.DATA) {
      process.stdout.write(f.payload)
    } else if (f.type === T.EXIT) {
      const { code } = JSON.parse(f.payload.toString()) as { code: number }
      leave(code === 0 ? 0 : code)
    } else if (f.type === T.ERROR) {
      leave(1, f.payload.toString())
    }
  }
})

sock.on('error', (err) => leave(1, `Cannot reach the session host (${err.message}).`))
sock.on('close', () => leave(1, 'Lost connection to the session host.'))
