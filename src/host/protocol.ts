import * as os from 'os'
import * as path from 'path'

/**
 * Wire format shared by the session host daemon, the attach client that runs
 * inside the VS Code terminal, and the extension's control connection.
 *
 * Every message is one frame: `[type: 1 byte][length: 4 bytes BE][payload]`.
 * Terminal bytes travel as raw payloads; everything else is UTF-8 JSON.
 */
export const T = {
  /** client -> daemon: attach to (or create) a session. JSON `Hello`. */
  HELLO: 0x48,
  /** both ways: raw terminal bytes (stdin going in, pty output coming out). */
  DATA: 0x44,
  /** client -> daemon: JSON `{cols, rows}`. */
  RESIZE: 0x52,
  /** daemon -> client: the session ended or this client was replaced. JSON `{code}`. */
  EXIT: 0x58,
  /** daemon -> client: human-readable failure. UTF-8 text. */
  ERROR: 0x45,
  /** extension -> daemon: control request. JSON `{op, ...}`. */
  REQ: 0x43,
  /** daemon -> extension: control reply or pushed event. JSON. */
  REPLY: 0x4a,
} as const

/** Bump when the frame or message shapes change incompatibly. */
export const PROTOCOL_VERSION = 1

export interface Hello {
  id: string
  cwd: string
  /** The `claude ...` command to run when the session doesn't exist yet. */
  cmd: string
  shell: string
  /** The VS Code terminal's environment, applied only when the session is created. */
  env: Record<string, string>
  cols: number
  rows: number
}

export interface HostSessionInfo {
  id: string
  /** Whether a terminal is currently attached. */
  attached: boolean
  /** The pty's foreground process name: `node` while Claude runs, a shell once it exits. */
  command: string
}

export function frame(type: number, payload: Buffer | string = ''): Buffer {
  const body = typeof payload === 'string' ? Buffer.from(payload) : payload
  const out = Buffer.allocUnsafe(5 + body.length)
  out[0] = type
  out.writeUInt32BE(body.length, 1)
  body.copy(out, 5)
  return out
}

export function jsonFrame(type: number, value: unknown): Buffer {
  return frame(type, JSON.stringify(value))
}

export interface Frame {
  type: number
  payload: Buffer
}

/** Reassembles frames from an arbitrarily chunked byte stream. */
export class FrameReader {
  private buf: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): Frame[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk])
    const frames: Frame[] = []
    while (this.buf.length >= 5) {
      const len = this.buf.readUInt32BE(1)
      if (this.buf.length < 5 + len) {
        break
      }
      frames.push({ type: this.buf[0], payload: this.buf.subarray(5, 5 + len) })
      this.buf = this.buf.subarray(5 + len)
    }
    return frames
  }
}

/**
 * The daemon's unix socket. Kept under `/tmp` rather than `os.tmpdir()` because
 * macOS's per-user temp dir pushes the path toward the ~104 byte `sun_path` limit.
 */
export function socketDir(): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : os.userInfo().username
  return path.join('/tmp', `herocode-${uid}`)
}

export function socketPath(): string {
  return path.join(socketDir(), 'host.sock')
}
