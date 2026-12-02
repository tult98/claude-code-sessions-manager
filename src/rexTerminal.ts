import * as vscode from 'vscode'
import { StringDecoder } from 'string_decoder'
import { openRexSocket } from './rexSocket.js'
import type { RexSocket } from './rexSocket.js'

/**
 * A VS Code terminal attached to one rex block, the way a tmux client attaches
 * to a tmux session: output streams in over a rex data connection, keystrokes
 * and resizes go out over the control connection, and closing the terminal only
 * detaches. The block, and the `claude` inside it, keep running.
 */

export interface RexBlockRef {
  session: string
  block: string
}

export interface RexAttachTarget {
  /** The server's Unix socket path, or undefined while no server is reachable. */
  socketPath(): string | undefined
  /** Where the window's terminal block is now, or undefined if it can't be found. */
  resolve(): RexBlockRef | undefined
}

interface Size {
  columns: number
  rows: number
}

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
}

const API_REVISION = 24
const DATA_PROTOCOL = 'rex.data.terminal.v1'
const STREAM_CLOSED_BLOCK = 4000
const FORMAT_MAX_BYTES = 983_040
const WRITE_CHUNK = 16_384
const SETTLE_TIMEOUT_MS = 1_500
const RECONNECT_DELAY_MS = 1_000
const RECONNECT_ATTEMPTS = 30
const APC_END = Buffer.from('\x1b\\')

/**
 * The screen as escape sequences, with the modes a program turned on (bracketed
 * paste, keyboard protocols, cursor keys), so VS Code's xterm encodes keys the
 * way the program expects. The palette is left out so VS Code's theme stays.
 */
const FORMAT_ARGS = {
  format: 'vt',
  max_bytes: FORMAT_MAX_BYTES,
  extra_charsets: true,
  extra_cursor: true,
  extra_hyperlink: true,
  extra_keyboard: true,
  extra_kitty_keyboard: true,
  extra_modes: true,
  extra_protection: true,
  extra_scrolling_region: true,
  extra_style: true,
  extra_tabstops: true,
}

class LinkError extends Error {
  constructor(
    message: string,
    /** The block is gone for good, so reconnecting is pointless. */
    readonly final = false,
  ) {
    super(message)
  }
}

/** One control connection plus one data connection to the block. */
class Link {
  clientId = ''
  /** Set once the first paint is on screen; failures before that belong to `start`'s caller. */
  ready = false
  owner: string | undefined
  rexSize: Size | undefined
  private control: RexSocket
  private data: RexSocket | undefined
  private pending = new Map<string, Pending>()
  private nextId = 1
  private dead = false
  private welcome: Pending | undefined

  private marker: Buffer | undefined
  private stream: Buffer = Buffer.alloc(0)
  private phase: 'snapshot' | 'painting' | 'live' | 'settling' = 'snapshot'
  private decoder = new StringDecoder('utf8')
  private painted: Pending | undefined
  /** Output bytes that arrived while the paint was in flight and were thrown away. */
  private dropped = 0
  /** The size the block must come back to, and whether the nudge's smaller size was seen yet. */
  private settleTarget: { size: Size; nudged: boolean } | undefined
  private settleTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private socketPath: string,
    readonly ref: RexBlockRef,
    private on: {
      output(text: string): void
      size(): void
      exited(): void
      lost(error: LinkError): void
    },
  ) {
    this.control = openRexSocket(socketPath, '/api/control', 'rex.control.v1', {
      open: () =>
        this.control.sendText(
          JSON.stringify({
            type: 'hello',
            api_revision: API_REVISION,
            client: { kind: 'other', name: 'Claude Code Sessions Manager' },
          }),
        ),
      message: (raw) => this.onControl(raw.toString('utf8')),
      closed: (code, reason) => this.fail(new LinkError(`rex control connection closed (${code} ${reason})`)),
    })
  }

  async start(dims: Size | undefined): Promise<void> {
    await new Promise((resolve, reject) => (this.welcome = { resolve, reject }))
    await this.call('session.attach', { session_id: this.ref.session })
    await this.claim(dims)
    const { ticket } = (await this.call('data.connect', {
      session_id: this.ref.session,
      block_id: this.ref.block,
      data_ref_id: 'terminal',
      subprotocol: DATA_PROTOCOL,
    })) as { ticket: string }
    await new Promise((resolve, reject) => {
      this.painted = { resolve, reject }
      this.openData(ticket)
    })
  }

  /** Make this client the block's owner, so the terminal takes VS Code's size. */
  async claim(dims: Size | undefined): Promise<void> {
    const result = (await this.call('session.own_block', {
      session_id: this.ref.session,
      block_ids: [this.ref.block],
      mode: 'take',
    })) as { blocks?: { block_id?: string; owner?: string | null }[] }
    this.owner = result.blocks?.find((b) => b.block_id === this.ref.block)?.owner ?? undefined
    this.on.size()
    if (dims) {
      await this.resize(dims)
    }
  }

  ownsBlock(): boolean {
    return this.owner === this.clientId
  }

  resize(dims: Size): Promise<unknown> {
    return this.blockCall('com.superlogical.terminal.resize', { columns: dims.columns, rows: dims.rows })
  }

  write(text: string): Promise<unknown> {
    return this.blockCall('com.superlogical.terminal.write', { data: text })
  }

  /** Detach for good: a 1000 close ends the data stream and this rex client, releasing ownership. */
  close(): void {
    this.dead = true
    clearTimeout(this.settleTimer)
    this.data?.close(1000)
    this.control.close(1000)
  }

  private blockCall(method: string, args: object): Promise<unknown> {
    return this.call(method, { session_id: this.ref.session, block_id: this.ref.block, args })
  }

  private call(method: string, payload: object): Promise<unknown> {
    if (this.dead) {
      return Promise.reject(new LinkError('rex connection closed'))
    }
    const id = String(this.nextId++)
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.control.sendText(JSON.stringify({ type: 'request', id, method, payload }))
    })
  }

  private onControl(raw: string): void {
    let msg: {
      type?: string
      id?: string
      payload?: unknown
      error?: { message: string }
      client?: { id?: string }
    }
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (msg.type === 'welcome') {
      this.clientId = msg.client?.id ?? ''
      this.welcome?.resolve(undefined)
    } else if (msg.type === 'response' && msg.id) {
      const waiter = this.pending.get(msg.id)
      this.pending.delete(msg.id)
      if (msg.error) {
        waiter?.reject(new LinkError(`rex: ${msg.error.message}`))
      } else {
        waiter?.resolve(msg.payload)
      }
    } else if (msg.type === 'event') {
      this.onEvent(msg.payload as { type?: string; payload?: { event?: { type?: string; payload?: unknown } } })
    }
  }

  private onEvent(outer: { type?: string; payload?: { event?: { type?: string; payload?: unknown } } }): void {
    const event = outer.type === 'session_event' ? outer.payload?.event : undefined
    if (event?.type !== 'block_owner_changed') {
      return
    }
    const change = event.payload as { block_id?: string; owner?: string }
    if (change.block_id === this.ref.block) {
      this.owner = change.owner
      this.on.size()
    }
  }

  private openData(ticket: string): void {
    let welcomed = false
    this.data = openRexSocket(this.socketPath, '/api/data', DATA_PROTOCOL, {
      open: () => this.data?.sendBinary(Buffer.concat([Buffer.from([0x01]), Buffer.from(ticket, 'base64url')])),
      message: (chunk) => {
        if (welcomed) {
          this.onStream(chunk)
          return
        }
        if (chunk[0] !== 0x81 || chunk.length < 32) {
          this.fail(new LinkError(`rex refused the data connection (reason ${chunk[1]})`))
          return
        }
        welcomed = true
        this.marker = Buffer.from(`\x1b_rex1;${chunk.readBigUInt64LE(24)};`)
      },
      closed: (code, reason) =>
        this.fail(new LinkError(`rex data connection closed (${code} ${reason})`, code === STREAM_CLOSED_BLOCK)),
    })
  }

  /**
   * The stream opens with a binary Ghostty snapshot that only Ghostty-based
   * emulators can read, ended by rex's first `resize` message. We drop the
   * snapshot and paint the screen from `format` instead. Program output that
   * arrives while that paint is in flight is dropped too, since the painted
   * screen may already hold it and replaying it would draw it twice. Nothing
   * orders the `format` reply against the stream, so some of those bytes may
   * not be in the painted screen; `settle` repairs that.
   */
  private onStream(chunk: Buffer): void {
    const marker = this.marker
    if (!marker) {
      return
    }
    this.stream = this.stream.length ? Buffer.concat([this.stream, chunk]) : chunk
    for (;;) {
      const start = this.stream.indexOf(marker)
      if (start < 0) {
        const keep = this.phase === 'snapshot' ? Math.min(this.stream.length, marker.length - 1) : heldPrefix(this.stream, marker)
        this.emit(this.stream.subarray(0, this.stream.length - keep))
        this.stream = this.stream.subarray(this.stream.length - keep)
        return
      }
      const end = this.stream.indexOf(APC_END, start + marker.length)
      if (end < 0) {
        this.emit(this.stream.subarray(0, start))
        this.stream = this.stream.subarray(start)
        return
      }
      this.emit(this.stream.subarray(0, start))
      const body = this.stream.subarray(start + marker.length, end).toString('utf8')
      this.stream = this.stream.subarray(end + APC_END.length)
      this.onRexMessage(body)
    }
  }

  private emit(bytes: Buffer): void {
    if (this.phase === 'painting') {
      this.dropped += bytes.length
    } else if (this.phase === 'live' && bytes.length) {
      this.on.output(this.decoder.write(bytes))
    }
  }

  private onRexMessage(body: string): void {
    let msg: { type?: string; cols?: number; rows?: number }
    try {
      msg = JSON.parse(body)
    } catch {
      return
    }
    if (msg.type === 'resize' && msg.cols && msg.rows) {
      this.rexSize = { columns: msg.cols, rows: msg.rows }
      this.on.size()
      this.onSettleMarker(this.rexSize)
      if (this.phase === 'snapshot') {
        this.phase = 'painting'
        void this.paint()
      }
    } else if (msg.type === 'child_exited') {
      this.on.exited()
    }
  }

  private async paint(): Promise<void> {
    try {
      let reply = (await this.blockCall('com.superlogical.terminal.format', FORMAT_ARGS)) as {
        content: string
        id?: number
        eof?: boolean
      }
      let screen = reply.content
      const id = reply.id
      while (id !== undefined && reply.eof === false) {
        const part = (await this.blockCall('com.superlogical.terminal.blob_read', {
          id,
          offset: Buffer.byteLength(screen),
          max_bytes: FORMAT_MAX_BYTES,
        })) as { data: string; eof: boolean }
        screen += part.data
        reply = { content: '', eof: part.eof }
      }
      // RIS first: a repaint after a reconnect must not land on top of the old screen.
      this.on.output('\x1bc' + screen)
      this.ready = true
      if (this.dropped > 0 && this.ownsBlock() && this.rexSize) {
        void this.settle(this.rexSize)
      } else {
        this.phase = 'live'
      }
      this.painted?.resolve(undefined)
    } catch (error) {
      this.painted?.reject(error as Error)
    }
  }

  /**
   * Output dropped during the paint may have been newer than the painted
   * screen, which leaves a diff-based program (Claude's TUI repaints only the
   * cells that changed) drawing on top of stale cells for good. Nudge the size
   * and put it back: the program redraws at each size, and the stream's own
   * `resize` messages mark where its output is ordered after the paint. Output
   * is applied from the marker for the original size onward.
   */
  private async settle(size: Size): Promise<void> {
    this.phase = 'settling'
    this.settleTarget = { size, nudged: false }
    this.settleTimer = setTimeout(() => this.endSettle(), SETTLE_TIMEOUT_MS)
    try {
      const nudge = size.columns > 1 ? { columns: size.columns - 1, rows: size.rows } : { columns: size.columns, rows: size.rows - 1 }
      await this.resize(nudge)
      await this.resize(size)
    } catch {
      this.endSettle()
    }
  }

  private onSettleMarker(size: Size): void {
    const target = this.settleTarget
    if (!target) {
      return
    }
    if (size.columns !== target.size.columns || size.rows !== target.size.rows) {
      target.nudged = true
    } else if (target.nudged) {
      this.endSettle()
    }
  }

  private endSettle(): void {
    clearTimeout(this.settleTimer)
    this.settleTarget = undefined
    this.phase = 'live'
  }

  private fail(error: LinkError): void {
    const wasDead = this.dead
    this.dead = true
    clearTimeout(this.settleTimer)
    this.welcome?.reject(error)
    this.painted?.reject(error)
    for (const waiter of this.pending.values()) {
      waiter.reject(error)
    }
    this.pending.clear()
    if (!wasDead) {
      this.data?.close(1000)
      this.control.close(1000)
      this.on.lost(error)
    }
  }
}

/** Bytes at the end of `buf` that could be the start of `marker`, held until the next chunk decides. */
function heldPrefix(buf: Buffer, marker: Buffer): number {
  for (let k = Math.min(buf.length, marker.length - 1); k > 0; k--) {
    if (buf.subarray(buf.length - k).equals(marker.subarray(0, k))) {
      return k
    }
  }
  return 0
}

/** Split without cutting a UTF-16 surrogate pair in half. */
function chunks(text: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    let end = Math.min(i + WRITE_CHUNK, text.length)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) {
      end--
    }
    out.push(text.slice(i, end))
    i = end
  }
  return out
}

const openTerminals = new Set<RexTerminal>()

/**
 * Detach every rex terminal with a clean close. A connection that just drops
 * keeps its rex client, and the block's size with it, for another minute.
 */
export function closeRexTerminals(): void {
  for (const terminal of openTerminals) {
    terminal.close()
  }
}

export class RexTerminal implements vscode.Pseudoterminal {
  private writeEmitter = new vscode.EventEmitter<string>()
  private closeEmitter = new vscode.EventEmitter<number | void>()
  private dimsEmitter = new vscode.EventEmitter<vscode.TerminalDimensions | undefined>()
  readonly onDidWrite = this.writeEmitter.event
  readonly onDidClose = this.closeEmitter.event
  readonly onDidOverrideDimensions = this.dimsEmitter.event

  private link: Link | undefined
  private dims: Size | undefined
  private overridden = false
  private outbox = ''
  private writing = false
  private closed = false
  private reconnecting = false

  constructor(private target: RexAttachTarget) {}

  open(initial: vscode.TerminalDimensions | undefined): void {
    openTerminals.add(this)
    this.dims = initial
    void this.connect().catch((error: LinkError) => this.end(error.message))
  }

  close(): void {
    openTerminals.delete(this)
    this.closed = true
    this.link?.close()
    this.link = undefined
  }

  handleInput(data: string): void {
    const link = this.link
    if (!link) {
      return
    }
    // Typing here means the user is working in VS Code now, so its size wins
    // over a Rex app that took the block meanwhile.
    if (!link.ownsBlock()) {
      void link.claim(this.dims).catch(() => undefined)
    }
    this.outbox += data
    void this.flush()
  }

  setDimensions(dims: vscode.TerminalDimensions): void {
    if (this.overridden) {
      return
    }
    this.dims = dims
    if (this.link?.ownsBlock()) {
      void this.link.resize(dims).catch(() => undefined)
    }
  }

  private async connect(): Promise<void> {
    const socketPath = this.target.socketPath()
    const ref = this.target.resolve()
    if (!socketPath || !ref) {
      throw new LinkError('The rex window for this session is not running.')
    }
    const link = new Link(socketPath, ref, {
      output: (text) => {
        if (this.link === link) {
          this.writeEmitter.fire(text)
        }
      },
      size: () => this.followSize(link),
      exited: () => this.end(),
      lost: (error) => this.lost(link, error),
    })
    this.link = link
    await link.start(this.dims)
  }

  /**
   * While another client owns the block, the program runs at that client's
   * size; pin VS Code's terminal to it so the screen isn't drawn at the wrong width.
   */
  private followSize(link: Link): void {
    if (this.link !== link) {
      return
    }
    if (!link.ownsBlock() && link.rexSize) {
      this.overridden = true
      this.dimsEmitter.fire(link.rexSize)
    } else if (this.overridden) {
      this.overridden = false
      this.dimsEmitter.fire(undefined)
    }
  }

  private async flush(): Promise<void> {
    if (this.writing) {
      return
    }
    this.writing = true
    // rex runs block methods concurrently, so each write waits for the one
    // before it to keep keystrokes in order.
    while (this.outbox && this.link) {
      const text = this.outbox
      this.outbox = ''
      try {
        for (const part of chunks(text)) {
          await this.link.write(part)
        }
      } catch {
        this.outbox = ''
      }
    }
    this.writing = false
  }

  private lost(link: Link, error: LinkError): void {
    if (this.link !== link || this.closed || !link.ready) {
      return
    }
    this.link = undefined
    if (error.final) {
      this.end()
      return
    }
    void this.reconnect()
  }

  /** Ride out a rex server restart: the restored window may come back under new ids. */
  private async reconnect(): Promise<void> {
    if (this.reconnecting) {
      return
    }
    this.reconnecting = true
    this.writeEmitter.fire('\r\n\x1b[2m[rex connection lost, reconnecting]\x1b[0m')
    let last: LinkError | undefined
    for (let attempt = 0; attempt < RECONNECT_ATTEMPTS && !this.closed; attempt++) {
      await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS))
      if (this.closed) {
        break
      }
      try {
        await this.connect()
        this.reconnecting = false
        return
      } catch (error) {
        last = error as LinkError
        this.link?.close()
        this.link = undefined
      }
    }
    this.reconnecting = false
    this.end(last?.message ?? 'Lost the connection to rex.')
  }

  private end(message?: string): void {
    if (this.closed) {
      return
    }
    if (message) {
      void vscode.window.showWarningMessage(`Claude Code Sessions Manager: ${message}`)
    }
    this.close()
    this.closeEmitter.fire()
  }
}
