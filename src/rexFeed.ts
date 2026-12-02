import * as vscode from 'vscode'
import { openRexSocket } from './rexSocket.js'
import type { RexSocket } from './rexSocket.js'
import { API_REVISION } from './rexTerminal.js'
import type { InspectedSession } from './rex.js'
import { ourWindows, sessionLabels, windowBlock } from './rex.js'
import type { RexProgramStatus } from './rexStatus.js'
import { parseRexRecord } from './rexStatus.js'

const PROGRAM_STATUS = 'com.superlogical.terminal.program_status'

interface Message {
  type?: string
  id?: string
  payload?: unknown
  error?: { message?: string }
}

interface ServerEvent {
  type?: string
  payload?: {
    session_id?: string
    event?: { type?: string; payload?: unknown }
  }
}

interface BlockEvent {
  block_id?: string
  name?: string
  payload?: { id?: string; record?: unknown; ids?: string[] }
}

/**
 * Claude's own status reports for our rex windows, pushed by rex as they
 * arrive. One control connection follows the sessions `rexSessions` lists:
 * it reads each window's `program_status` when it first sees the window, then
 * keeps it current from `program_status_changed`/`program_status_removed`.
 * Reading it spawns nothing, so the monitor can read it on every scan.
 *
 * Any failure drops every record, which leaves rows on the transcript-derived
 * status; `ensure()`, called from the monitor's poll, reconnects.
 */
export class RexStatusFeed implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>()
  readonly onDidChange = this.changed.event

  private socket: RexSocket | undefined
  private welcomed = false
  private disposed = false
  private nextId = 1
  private readonly waiting = new Map<string, (payload: unknown) => void>()
  /** rex session ids followed. */
  private readonly followed = new Set<string>()
  /** block id -> the Claude session id of its window, and the rex session holding it. */
  private readonly blocks = new Map<string, { id: string; session: string }>()
  /** By Claude session id, the launch id a window label carries. */
  private readonly records = new Map<string, RexProgramStatus>()
  /** rex sessions whose view changed while a read of it was in flight. */
  private readonly viewDirty = new Set<string>()
  private readonly viewReading = new Set<string>()

  constructor(
    private readonly enabled: () => boolean,
    private readonly socketPath: () => string | undefined,
  ) {}

  get(sessionId: string): RexProgramStatus | undefined {
    return this.records.get(sessionId)
  }

  /** Connect when the rex backend is active and no connection is up; disconnect when it is not. */
  ensure(): void {
    if (this.disposed) {
      return
    }
    if (!this.enabled()) {
      this.reset()
      return
    }
    if (this.socket) {
      return
    }
    const path = this.socketPath()
    if (!path) {
      return
    }
    const socket = openRexSocket(path, '/api/control', 'rex.control.v1', {
      open: () =>
        socket.sendText(
          JSON.stringify({
            type: 'hello',
            api_revision: API_REVISION,
            client: { kind: 'other', name: 'Claude Code Sessions Manager status' },
          }),
        ),
      message: (raw) => {
        if (this.socket === socket) {
          this.onMessage(raw.toString('utf8'))
        }
      },
      closed: () => {
        if (this.socket === socket) {
          this.reset()
        }
      },
    })
    this.socket = socket
  }

  /** Follow the sessions and windows that match the open folders and the session name setting now. */
  resync(): void {
    if (this.welcomed) {
      void this.followSessions()
      for (const sid of this.followed) {
        void this.readView(sid)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.reset()
    this.changed.dispose()
  }

  private reset(): void {
    const socket = this.socket
    const waiting = [...this.waiting.values()]
    this.socket = undefined
    this.welcomed = false
    this.waiting.clear()
    this.followed.clear()
    this.blocks.clear()
    this.viewDirty.clear()
    this.viewReading.clear()
    socket?.close(1000)
    for (const resolve of waiting) {
      resolve(undefined)
    }
    if (this.records.size) {
      this.records.clear()
      this.changed.fire()
    }
  }

  private request(method: string, payload: object): Promise<unknown> {
    const socket = this.socket
    if (!socket || !this.welcomed) {
      return Promise.resolve(undefined)
    }
    const id = String(this.nextId++)
    return new Promise((resolve) => {
      this.waiting.set(id, resolve)
      socket.sendText(JSON.stringify({ type: 'request', id, method, payload }))
    })
  }

  private onMessage(raw: string): void {
    let msg: Message
    try {
      msg = JSON.parse(raw) as Message
    } catch {
      return
    }
    if (msg.type === 'welcome') {
      this.welcomed = true
      void this.followSessions(true)
    } else if (msg.type === 'response' && msg.id) {
      const resolve = this.waiting.get(msg.id)
      this.waiting.delete(msg.id)
      resolve?.(msg.error ? undefined : msg.payload)
    } else if (msg.type === 'event') {
      this.onEvent(msg.payload as ServerEvent)
    }
  }

  /**
   * Attach to every session to follow that is not followed yet. The first call
   * subscribes with `attach_all` at session scope, which adds session creation
   * and removal only: that is how a dedicated session created after this
   * connection gets followed.
   */
  private async followSessions(first = false): Promise<void> {
    const list = (await this.request(first ? 'session.attach_all' : 'session.list', first ? { event_scope: 'session' } : {})) as
      | { sessions?: { session_id: string; label: string }[] | null }
      | undefined
    const wanted = new Set(sessionLabels())
    for (const s of list?.sessions ?? []) {
      if (wanted.has(s.label) && !this.followed.has(s.session_id)) {
        this.followed.add(s.session_id)
        const attached = (await this.request('session.attach', { session_id: s.session_id })) as
          | { view?: InspectedSession }
          | undefined
        if (attached?.view) {
          await this.applyView(s.session_id, attached.view)
        }
      }
    }
  }

  private onEvent(outer: ServerEvent | undefined): void {
    if (outer?.type === 'session_created') {
      void this.followSessions()
      return
    }
    if (outer?.type === 'session_destroyed') {
      const sid = outer.payload?.session_id
      if (sid && this.followed.delete(sid)) {
        this.dropBlocks(sid, new Set())
      }
      return
    }
    const sid = outer?.type === 'session_event' ? outer.payload?.session_id : undefined
    const event = outer?.payload?.event
    if (!sid || !event || !this.followed.has(sid)) {
      return
    }
    if (event.type === 'session_view_changed') {
      void this.readView(sid)
    } else if (event.type === 'block_event') {
      this.onBlockEvent(event.payload as BlockEvent)
    }
  }

  private onBlockEvent(e: BlockEvent): void {
    const owner = e.block_id ? this.blocks.get(e.block_id) : undefined
    if (!owner) {
      return
    }
    if (e.name === 'program_status_changed' && e.payload?.id === '') {
      this.setRecord(owner.id, parseRexRecord(e.payload.record))
    } else if (e.name === 'program_status_removed' && e.payload?.ids?.includes('')) {
      this.setRecord(owner.id, undefined)
    }
  }

  private setRecord(id: string, record: RexProgramStatus | undefined): void {
    if (!record && !this.records.has(id)) {
      return
    }
    if (record) {
      this.records.set(id, record)
    } else {
      this.records.delete(id)
    }
    this.changed.fire()
  }

  /** Re-read one session's windows, coalescing view changes that land while a read is in flight. */
  private async readView(sid: string): Promise<void> {
    if (this.viewReading.has(sid)) {
      this.viewDirty.add(sid)
      return
    }
    this.viewReading.add(sid)
    try {
      do {
        this.viewDirty.delete(sid)
        const view = (await this.request('session.view', { session_id: sid })) as InspectedSession | undefined
        if (view && this.followed.has(sid)) {
          await this.applyView(sid, view)
        }
      } while (this.viewDirty.has(sid))
    } finally {
      this.viewReading.delete(sid)
    }
  }

  /** Map the session's Claude windows to their blocks and read the status of any block not seen before. */
  private async applyView(sid: string, view: InspectedSession): Promise<void> {
    if (!this.followed.has(sid)) {
      return
    }
    const present = new Set<string>()
    const fresh: { block: string; id: string }[] = []
    for (const [id, window] of ourWindows(view)) {
      const block = windowBlock(window)
      if (!block) {
        continue
      }
      present.add(block)
      const known = this.blocks.get(block)
      if (!known || known.id !== id) {
        if (known) {
          this.setRecord(known.id, undefined)
        }
        this.blocks.set(block, { id, session: sid })
        fresh.push({ block, id })
      }
    }
    this.dropBlocks(sid, present)
    for (const { block, id } of fresh) {
      const reply = (await this.request(PROGRAM_STATUS, { session_id: sid, block_id: block, args: {} })) as
        | { records?: unknown[] }
        | undefined
      // An event may have landed while the read was in flight, and it is newer.
      if (this.blocks.get(block)?.id === id && !this.records.has(id)) {
        const root = reply?.records?.map(parseRexRecord).find((r) => r !== undefined)
        this.setRecord(id, root)
      }
    }
  }

  private dropBlocks(sid: string, keep: Set<string>): void {
    for (const [block, owner] of this.blocks) {
      if (owner.session === sid && !keep.has(block)) {
        this.blocks.delete(block)
        this.setRecord(owner.id, undefined)
      }
    }
  }
}
