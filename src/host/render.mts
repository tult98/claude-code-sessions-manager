import type { TerminalSnapshot, SnapshotCell } from '@coder/libghostty-vt-node'

/**
 * Rebuilds a screen from a libghostty snapshot as escape sequences, so a freshly
 * attached terminal shows what the session looks like right now. The binding
 * exposes cell contents, not a serializer, so this is the serializer.
 *
 * Colors come back resolved to `#rrggbb`, so a replayed screen uses truecolor
 * instead of the palette index the program originally asked for; the next time
 * the program repaints, the terminal's own theme applies again.
 */

const ESC = '\x1b'

function rgb(hex: string, base: 38 | 48): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  return m ? `${base};2;${parseInt(m[1], 16)};${parseInt(m[2], 16)};${parseInt(m[3], 16)}` : ''
}

function sgr(cell: SnapshotCell): string {
  const parts: string[] = ['0']
  if (cell.bold) parts.push('1')
  if (cell.faint) parts.push('2')
  if (cell.italic) parts.push('3')
  if (cell.underline) parts.push('4')
  if (cell.inverse) parts.push('7')
  if (cell.invisible) parts.push('8')
  if (cell.strikethrough) parts.push('9')
  if (cell.foreground) parts.push(rgb(cell.foreground, 38))
  if (cell.background) parts.push(rgb(cell.background, 48))
  return `${ESC}[${parts.filter(Boolean).join(';')}m`
}

function isBlank(cell: SnapshotCell): boolean {
  return (cell.text === '' || cell.text === ' ') && !cell.background && !cell.inverse
}

/**
 * @param modeSeq escape sequences that re-enable the private modes the program
 *   had switched on (mouse reporting, bracketed paste, ...), which are terminal
 *   state the snapshot doesn't carry.
 */
export function renderScreen(snap: TerminalSnapshot, modeSeq: string): string {
  let out = `${ESC}[?25l${ESC}[0m`
  if (snap.isAltScreen) {
    out += `${ESC}[?1049h`
  } else if (snap.scrollbackLines && snap.scrollbackLines.length > 0) {
    // Push the history through the terminal so it lands in its scrollback, then
    // flush the viewport clean; the grid below is painted over the blank rows.
    const history = snap.scrollbackLines.slice(-2000).map((l) => l.text.replace(/\s+$/, ''))
    out += `${ESC}[H${ESC}[2J${history.join('\r\n')}\r\n${'\r\n'.repeat(snap.rows)}`
  }
  out += `${ESC}[H${ESC}[2J`

  const rows = new Map<number, SnapshotCell[]>()
  for (const cell of snap.cells ?? []) {
    let row = rows.get(cell.row)
    if (!row) {
      row = []
      rows.set(cell.row, row)
    }
    row.push(cell)
  }

  for (const [r, cells] of [...rows].sort((a, b) => a[0] - b[0])) {
    cells.sort((a, b) => a.col - b.col)
    let end = cells.length
    while (end > 0 && isBlank(cells[end - 1])) {
      end--
    }
    if (end === 0) {
      continue
    }
    out += `${ESC}[${r + 1};1H`
    let col = 0
    let last = ''
    for (let i = 0; i < end; i++) {
      const cell = cells[i]
      if (cell.col > col) {
        out += `${ESC}[${cell.col + 1}G`
      }
      const style = sgr(cell)
      if (style !== last) {
        out += style
        last = style
      }
      out += cell.text === '' ? ' ' : cell.text
      col = cell.col + Math.max(1, cell.width)
    }
    out += `${ESC}[0m`
  }

  out += modeSeq
  out += `${ESC}[${snap.cursorRow + 1};${snap.cursorCol + 1}H`
  out += snap.cursorVisible ? `${ESC}[?25h` : `${ESC}[?25l`
  return out
}

/**
 * Follows the private modes and keyboard-protocol switches in a session's output
 * so they can be re-asserted for a terminal that attaches later.
 */
const TRACKED_MODES = new Set([1, 1000, 1002, 1003, 1004, 1005, 1006, 1015, 1016, 2004])

export class ModeTracker {
  private on = new Set<number>()
  private kitty: number[] = []
  private modifyOther: string | undefined
  /** An escape sequence can straddle two chunks; keep the tail of the last one. */
  private tail = ''

  scan(data: Buffer): void {
    const text = this.tail + data.toString('latin1')
    this.tail = text.slice(-32)
    for (const m of text.matchAll(/\x1b\[\?([0-9;]+)([hl])/g)) {
      for (const part of m[1].split(';')) {
        const mode = Number(part)
        if (TRACKED_MODES.has(mode)) {
          if (m[2] === 'h') this.on.add(mode)
          else this.on.delete(mode)
        }
      }
    }
    for (const m of text.matchAll(/\x1b\[>(\d*)u/g)) {
      this.kitty.push(Number(m[1] || 0))
    }
    for (const m of text.matchAll(/\x1b\[<(\d*)u/g)) {
      const n = Number(m[1] || 1)
      this.kitty.splice(Math.max(0, this.kitty.length - n), n)
    }
    for (const m of text.matchAll(/\x1b\[>4;(\d)m/g)) {
      this.modifyOther = m[1] === '0' ? undefined : m[1]
    }
  }

  sequences(): string {
    let out = ''
    for (const mode of this.on) {
      out += `${ESC}[?${mode}h`
    }
    for (const flags of this.kitty) {
      out += `${ESC}[>${flags}u`
    }
    if (this.modifyOther) {
      out += `${ESC}[>4;${this.modifyOther}m`
    }
    return out
  }
}
