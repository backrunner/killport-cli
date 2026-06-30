import type { Options as BoxenOptions } from 'boxen'
import type { KillResult } from './kill'
import type { PortProcess } from './port'
import process from 'node:process'
import boxen from 'boxen'
import chalk from 'chalk'
import Table from 'cli-table3'

// ────────────────────────────────────────────────────────────────────────────
// Layout helpers
// ────────────────────────────────────────────────────────────────────────────

/** Minimum terminal width we (and cli-table3) should target. */
const MIN_TERM_WIDTH = 60

function termWidth(): number {
  return Math.max(MIN_TERM_WIDTH, process.stdout.columns ?? 80)
}

/** Truncate a string to fit within `max` visible columns, adding an ellipsis. */
function truncate(value: string, max: number): string {
  if (value.length <= max)
    return value
  if (max <= 1)
    return '…'
  return `${value.slice(0, max - 1)}…`
}

/** Word-aware wrap into lines of at most `width` columns. */
function wrap(value: string, width: number): string[] {
  if (width <= 0)
    return [truncate(value, 1)]
  const words = value.split(/\s+/)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    if (line.length === 0) {
      line = word.length > width ? word.slice(0, width) : word
    }
    else if (line.length + 1 + word.length <= width) {
      line += ` ${word}`
    }
    else {
      lines.push(line)
      line = word.length > width ? word.slice(0, width) : word
    }
  }
  if (line.length > 0)
    lines.push(line)
  return lines.length > 0 ? lines : ['']
}

/** A value rendered with a dim dash when missing. */
function orDash(value: string | undefined): string {
  return value !== undefined && value.length > 0 ? value : chalk.dim('—')
}

// ────────────────────────────────────────────────────────────────────────────
// Status icons & color semantics (one source of truth)
// ────────────────────────────────────────────────────────────────────────────

type SemanticColor = 'green' | 'red' | 'yellow' | 'cyan' | 'gray' | 'magenta'

interface StatusVisual {
  icon: string
  color: string
  iconChalk: typeof chalk
}

const STATUS: Record<SemanticColor, StatusVisual> = {
  green: { icon: '✓', color: 'green', iconChalk: chalk.green },
  red: { icon: '✕', color: 'red', iconChalk: chalk.red },
  yellow: { icon: '⚠', color: 'yellow', iconChalk: chalk.yellow },
  cyan: { icon: 'ℹ', color: 'cyan', iconChalk: chalk.cyan },
  gray: { icon: '·', color: 'gray', iconChalk: chalk.gray },
  magenta: { icon: '◆', color: 'magenta', iconChalk: chalk.magenta },
}

/** Build a uniform status panel (rounded box, colored title with icon). */
function panel(color: SemanticColor, title: string, body: string, opts: { dimBorder?: boolean, full?: boolean } = {}): string {
  const v = STATUS[color]
  const titleStr = ` ${v.iconChalk(v.icon)} ${chalk.bold(title)} `
  return boxen(body, {
    title: titleStr,
    titleAlignment: 'left',
    padding: { left: 1, right: 1, top: 0, bottom: 0 },
    margin: 0,
    borderStyle: 'round',
    borderColor: v.color,
    dimBorder: opts.dimBorder,
    fullscreen: opts.full === true ? (w, _h) => [w, _h] : undefined,
  } satisfies BoxenOptions)
}

// ────────────────────────────────────────────────────────────────────────────
// Protocol badges
// ────────────────────────────────────────────────────────────────────────────

/** Color-code a protocol token: TCP=cyan, UDP=magenta (uppercase, padded). */
function protocolBadge(proto: PortProcess['protocol']): string {
  const base = proto.replace(/6$/, '')
  const color = base === 'tcp' ? chalk.cyan : chalk.magenta
  // A pseudo-badge: bracketed, uppercase, padded.
  return color.bold(` ${proto.toUpperCase().padEnd(4)} `)
}

// ────────────────────────────────────────────────────────────────────────────
// Branded header banner
// ────────────────────────────────────────────────────────────────────────────

/**
 * A thin branded header: a small wordmark + version + port line, shown once
 * at the start of a run. Uses a rounded box with the magenta accent.
 */
export function renderBanner(opts: { version: string, port: number }): string {
  const wordmark = chalk.magenta.bold('killport')
  const tagline = chalk.gray('find & kill processes bound to a port')
  const portLine = `${chalk.dim('port')} ${chalk.cyan.bold(String(opts.port))} ${chalk.dim('·')} ${chalk.gray(`v${opts.version}`)}`
  const body = `${wordmark}  ${tagline}\n${portLine}`
  return panel('magenta', 'killport', body)
}

// ────────────────────────────────────────────────────────────────────────────
// Process table
// ────────────────────────────────────────────────────────────────────────────

/**
 * Rounded-corner box-drawing chars for cli-table3.
 *  `top`/`bottom` are the horizontal edge chars; `top-mid` etc. are the joins.
 */
const TABLE_CHARS = {
  'top': '─',
  'top-mid': '┬',
  'top-left': '╭',
  'top-right': '╮',
  'bottom': '─',
  'bottom-mid': '┴',
  'bottom-left': '╰',
  'bottom-right': '╯',
  'left': '│',
  'right': '│',
  'mid': '─',
  'mid-mid': '┼',
  'left-mid': '├',
  'right-mid': '┤',
  'middle': '│',
}

/**
 * Render the list of processes as a rounded table with PID, protocol badge,
 * process name, and a truncated command-line/path preview.
 */
export function renderProcessTable(processes: PortProcess[]): string {
  const width = termWidth()
  // Fixed-ish columns: # (3), PID (9), PROTO (8), NAME (varies), CMD (rest)
  const fixed = 3 + 9 + 8
  const nameW = Math.max(12, Math.floor((width - fixed - 4) * 0.32))
  const cmdW = Math.max(20, Math.floor((width - fixed - 4) * 0.68) - 1)

  const table = new Table({
    head: [
      chalk.gray.bold('#'),
      chalk.gray.bold('PID'),
      chalk.gray.bold('PROTO'),
      chalk.gray.bold('NAME'),
      chalk.gray.bold('COMMAND / PATH'),
    ],
    colWidths: [3, 9, 8, nameW, cmdW],
    colAligns: ['right', 'right', 'center', 'left', 'left'],
    chars: TABLE_CHARS,
    style: {
      'head': [],
      'border': ['gray'],
      'padding-left': 1,
      'padding-right': 1,
    },
    wordWrap: false,
  })

  processes.forEach((p, i) => {
    const preview = p.commandLine ?? p.executablePath ?? p.name
    table.push([
      chalk.gray(String(i + 1)),
      chalk.yellow.bold(String(p.pid)),
      protocolBadge(p.protocol),
      chalk.green(truncate(p.name || 'process', nameW - 2)),
      chalk.dim(truncate(preview ?? '', cmdW - 2)),
    ])
  })

  return table.toString()
}

// ────────────────────────────────────────────────────────────────────────────
// Process detail cards
// ────────────────────────────────────────────────────────────────────────────

/** A single key:value row, value wrapped, label right-padded to labelWidth. */
function detailRow(label: string, value: string | undefined, labelWidth: number, valueWidth: number): string {
  const lbl = chalk.cyan.dim(label.padEnd(labelWidth))
  const sep = chalk.gray('│')
  const v = value !== undefined && value.length > 0 ? wrap(value, valueWidth) : [chalk.dim('—')]
  return v.map((l, i) => `${i === 0 ? lbl : ' '.repeat(labelWidth)} ${sep} ${l}`).join('\n')
}

/**
 * Render one process as a detail "card": a rounded box with a left accent bar
 * styling via the title, the process header line, and key/value rows for the
 * richer fields (command line, executable, cwd, user).
 */
function renderProcessCard(p: PortProcess, index: number, width: number): string {
  const titleIcon = chalk.magenta('●')
  const titleName = chalk.bold.green(p.name || 'process')
  const titleMeta = chalk.gray(`pid ${p.pid} · ${p.protocol}`)
  const title = ` ${titleIcon} ${titleName} ${chalk.dim('—')} ${titleMeta} `

  const innerWidth = width - 4 // box borders + padding
  const labelWidth = 14
  const valueWidth = innerWidth - labelWidth - 3

  const rows: string[] = []
  rows.push(detailRow('command line', p.commandLine, labelWidth, valueWidth))
  rows.push(detailRow('executable', p.executablePath, labelWidth, valueWidth))
  rows.push(detailRow('cwd', p.cwd, labelWidth, valueWidth))
  rows.push(detailRow('user', p.user, labelWidth, valueWidth))

  const body = rows.join('\n')
  return boxen(body, {
    title,
    titleAlignment: 'left',
    padding: { left: 1, right: 1, top: 0, bottom: 0 },
    margin: 0,
    borderStyle: 'round',
    borderColor: 'magenta',
    dimBorder: false,
  } satisfies BoxenOptions)
}

/**
 * Render the full process report: banner-style header line, the table, and a
 * detail card per process. Used to present matches before any destructive
 * action.
 */
export function renderProcessReport(port: number, processes: PortProcess[]): string {
  const width = termWidth()
  const count = processes.length
  const header = `${chalk.magenta.bold('killport')} ${chalk.dim('·')} ${chalk.gray('processes on')} ${chalk.cyan.bold(String(port))} ${chalk.dim('·')} ${chalk.gray(`${count} match${count === 1 ? '' : 'es'}`)}`
  const table = renderProcessTable(processes)

  const cards = processes
    .map((p, i) => renderProcessCard(p, i, width))
    .join('\n')

  return [header, '', table, '', cards].join('\n').trimEnd()
}

// ────────────────────────────────────────────────────────────────────────────
// Status panels: no-processes, kill summary, info, aborted, error
// ────────────────────────────────────────────────────────────────────────────

/** Friendly "no processes" panel. */
export function renderNoProcesses(port: number): string {
  const body = `${chalk.bold.gray('Port')} ${chalk.cyan.bold(String(port))} ${chalk.bold.gray('is free')}\n\n${chalk.gray('No listening processes found.')}`
  return panel('green', 'no processes', body)
}

/** Friendly confirmation that we killed everything (or how many failed). */
export function renderKilledSummary(results: KillResult[]): string {
  const ok = results.filter(r => r.success)
  const fail = results.filter(r => !r.success)
  const allOk = fail.length === 0

  const lines: string[] = []
  for (const r of ok)
    lines.push(`${chalk.green('✓')} killed ${chalk.yellow.bold(`pid ${r.pid}`)}`)
  for (const r of fail)
    lines.push(`${chalk.red('✕')} failed ${chalk.yellow.bold(`pid ${r.pid}`)}${r.error !== undefined && r.error.length > 0 ? chalk.gray(` — ${r.error}`) : ''}`)

  const summary = `${chalk.green.bold(`${ok.length} killed`)}${fail.length > 0 ? `  ${chalk.red.bold(`${fail.length} failed`)}` : ''}`
  const body = [...lines, '', summary].join('\n')
  return panel(allOk ? 'green' : 'yellow', allOk ? 'done' : 'partial failure', body)
}

/** Friendly abort message when the user cancels an interactive prompt. */
export function renderAborted(): string {
  return panel('gray', 'aborted', chalk.gray('Operation cancelled by user.'))
}

/**
 * Friendly, structured error panel. `hint` is an optional actionable message
 * shown below the error (e.g. "run with sudo" or "install lsof").
 */
export function renderError(message: string, hint?: string): string {
  const body = [chalk.red(message)]
  if (hint !== undefined && hint.length > 0)
    body.push('', chalk.dim.yellow(`hint: ${hint}`))
  return panel('red', 'error', body.join('\n'))
}

/** Info panel used for non-fatal notices (e.g. "killing 3 processes…"). */
export function renderInfo(title: string, message: string): string {
  return panel('cyan', title, message)
}

export { orDash, truncate, wrap }
