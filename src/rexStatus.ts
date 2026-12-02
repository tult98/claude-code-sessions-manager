import type { SessionItem, Status } from './types.js'

/**
 * What Claude reports to rex about itself (OSC 7501), as rex's terminal block
 * method `program_status` and its `program_status_changed` event carry it.
 * Claude reports `idle` at an empty prompt before its first turn, `working`
 * during a turn, `blocked` on a permission prompt, question or folder-trust
 * dialog, `done` once a turn ends (kept until the next turn starts), and
 * `error` on an API error. It clears the record when it exits.
 */
export type RexProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error'

export interface RexProgramStatus {
  state: RexProgramState
  /** For `blocked`: 'permission', 'question' or 'auth'. */
  kind?: string
  msg?: string
  /** When rex received the report (ms). Same machine and clock as Claude's registry stamps. */
  at: number
  /** The terminal's foreground process when the report arrived: the `claude` process itself. */
  ownerPid?: number
  /** That process's name, which for `claude` is its version, as the registry records it. */
  ownerName?: string
}

const STATES = new Set<string>(['idle', 'working', 'done', 'blocked', 'error'])

/** A rex-hosted row's status is Claude's own report, one to one. */
export const REX_STATUS: Record<RexProgramState, Status> = {
  idle: 'idle',
  done: 'ready',
  working: 'working',
  blocked: 'waiting',
  error: 'error',
}

/** A root `program_status` record from Claude, or undefined for anything else. */
export function parseRexRecord(raw: unknown): RexProgramStatus | undefined {
  const r = raw as {
    id?: string
    state?: string
    kind?: string
    msg?: string
    effective_app?: string
    updated_at?: string
    owner?: { pid?: number; name?: string } | null
  }
  if (!r || r.id || r.effective_app !== 'claude-code' || !r.updated_at) {
    return undefined
  }
  const at = Date.parse(r.updated_at)
  if (Number.isNaN(at)) {
    return undefined
  }
  return {
    // rex documents an unknown state as idle.
    state: STATES.has(r.state ?? '') ? (r.state as RexProgramState) : 'idle',
    kind: r.kind,
    msg: r.msg,
    at,
    ownerPid: r.owner?.pid,
    ownerName: r.owner?.name,
  }
}

export type RexDecision =
  /** No report for this row's window: the transcript-derived status stands. */
  | 'no-record'
  /** The report is from another process than the registry's, or from before it started. */
  | 'stale'
  /** The report is the row's status. */
  | 'rex'

/**
 * Whether a rex report is this row's status. It is unless it cannot be from
 * the `claude` process the registry lists for the row: rex compares a record's
 * owner by pid and name because pids are reused, and the registry stamps when
 * the process started. With no registry process to compare against (a
 * "+"-started row, or a `claude` whose registry entry has yet to be seen), the
 * window, found by the launch id in its label, holds the only live report:
 * Claude clears it on exit, and rex drops it once another program has the
 * terminal's foreground.
 */
export function rexDecision(row: SessionItem, rex: RexProgramStatus | undefined): RexDecision {
  if (!rex) {
    return 'no-record'
  }
  if (row.pid === undefined) {
    return 'rex'
  }
  if (
    rex.ownerPid !== row.pid ||
    (rex.ownerName !== undefined && row.liveVersion !== undefined && rex.ownerName !== row.liveVersion) ||
    rex.at < (row.liveStartedAt ?? 0)
  ) {
    return 'stale'
  }
  return 'rex'
}

/**
 * Apply a report to a row in place. The transcript-derived status is kept in
 * `baseStatus` whenever the report changes `status`: rex has each state 20 to
 * 450 ms before the registry, and the transition detector reads only one of
 * the two so no transition is announced twice.
 */
export function applyRexStatus(row: SessionItem, rex: RexProgramStatus | undefined): RexDecision {
  const decision = rexDecision(row, rex)
  if (rex && decision === 'rex') {
    const status = REX_STATUS[rex.state]
    if (status !== row.status) {
      row.baseStatus = row.status
      row.status = status
    }
  }
  return decision
}
