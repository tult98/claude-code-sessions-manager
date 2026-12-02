import * as net from 'net'
import * as crypto from 'crypto'

/**
 * The smallest WebSocket client rex's API needs: one connection over the
 * server's Unix socket, unfragmented sends, no compression. Node's built-in
 * WebSocket cannot dial a Unix socket without undici, which VS Code doesn't ship.
 */
export interface RexSocket {
  sendText(text: string): void
  sendBinary(data: Buffer): void
  /** Close with a close frame; 1000 tells rex the stream or client is finished. */
  close(code?: number): void
}

export interface RexSocketHandlers {
  open(): void
  message(data: Buffer, binary: boolean): void
  /** Fires once, whether the server closed cleanly (with its code) or the socket dropped (1006). */
  closed(code: number, reason: string): void
}

const OP_CONT = 0x0
const OP_TEXT = 0x1
const OP_BINARY = 0x2
const OP_CLOSE = 0x8
const OP_PING = 0x9
const OP_PONG = 0xa

export function openRexSocket(socketPath: string, path: string, protocol: string, on: RexSocketHandlers): RexSocket {
  const sock = net.connect(socketPath)
  let buf = Buffer.alloc(0)
  let upgraded = false
  let done = false
  let parts: Buffer[] = []
  let partsBinary = false

  const finish = (code: number, reason: string): void => {
    if (!done) {
      done = true
      on.closed(code, reason)
    }
  }

  const send = (op: number, payload: Buffer): void => {
    if (done || !upgraded) {
      return
    }
    const len = payload.length
    const header = Buffer.alloc(len < 126 ? 2 : len < 65536 ? 4 : 10)
    header[0] = 0x80 | op
    if (len < 126) {
      header[1] = 0x80 | len
    } else if (len < 65536) {
      header[1] = 0x80 | 126
      header.writeUInt16BE(len, 2)
    } else {
      header[1] = 0x80 | 127
      header.writeBigUInt64BE(BigInt(len), 2)
    }
    const mask = crypto.randomBytes(4)
    const masked = Buffer.alloc(len)
    for (let i = 0; i < len; i++) {
      masked[i] = payload[i] ^ mask[i & 3]
    }
    sock.write(Buffer.concat([header, mask, masked]))
  }

  const readFrames = (): void => {
    while (buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0
      const op = buf[0] & 0x0f
      let len = buf[1] & 0x7f
      let offset = 2
      if (len === 126) {
        if (buf.length < 4) {
          return
        }
        len = buf.readUInt16BE(2)
        offset = 4
      } else if (len === 127) {
        if (buf.length < 10) {
          return
        }
        len = Number(buf.readBigUInt64BE(2))
        offset = 10
      }
      if (buf.length < offset + len) {
        return
      }
      const payload = Buffer.from(buf.subarray(offset, offset + len))
      buf = buf.subarray(offset + len)

      if (op === OP_PING) {
        send(OP_PONG, payload)
      } else if (op === OP_CLOSE) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005
        send(OP_CLOSE, payload.subarray(0, 2))
        sock.end()
        finish(code, payload.subarray(2).toString('utf8'))
        return
      } else if (op === OP_TEXT || op === OP_BINARY || op === OP_CONT) {
        if (op !== OP_CONT) {
          partsBinary = op === OP_BINARY
        }
        parts.push(payload)
        if (fin) {
          const message = Buffer.concat(parts)
          parts = []
          on.message(message, partsBinary)
        }
      }
    }
  }

  sock.on('connect', () => {
    const key = crypto.randomBytes(16).toString('base64')
    sock.write(
      `GET ${path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: ${protocol}\r\n\r\n`,
    )
  })
  sock.on('data', (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) {
        return
      }
      const status = buf.subarray(0, end).toString('latin1').split('\r\n')[0]
      buf = buf.subarray(end + 4)
      if (!/^HTTP\/1\.1 101 /.test(status)) {
        sock.destroy()
        finish(1006, status)
        return
      }
      upgraded = true
      on.open()
    }
    readFrames()
  })
  sock.on('error', () => sock.destroy())
  sock.on('close', () => finish(1006, 'connection lost'))

  return {
    sendText: (text) => send(OP_TEXT, Buffer.from(text, 'utf8')),
    sendBinary: (data) => send(OP_BINARY, data),
    close: (code = 1000) => {
      const payload = Buffer.alloc(2)
      payload.writeUInt16BE(code)
      send(OP_CLOSE, payload)
      sock.end()
      finish(code, '')
    },
  }
}
