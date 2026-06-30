import type { PortProcess } from './port'
import { exec } from 'node:child_process'
import process from 'node:process'
import { promisify } from 'node:util'

const execAsync = promisify(exec)

export interface KillResult {
  pid: number
  success: boolean
  /** Optional error message when the kill failed. */
  error?: string
}

export interface KillOptions {
  /**
   * Send SIGKILL / force-terminate instead of a graceful SIGTERM. On Windows
   * this is always the behaviour (taskkill /F), so this flag is a no-op there.
   */
  force?: boolean
  /** Signal name to send on POSIX when not forcing. Defaults to `SIGTERM`. */
  signal?: NodeJS.Signals
}

/**
 * Kill a single PID. Resolves with a KillResult describing the outcome so the
 * caller can report per-process success/failure rather than throwing on the
 * first failure.
 */
export async function killPid(pid: number, opts: KillOptions = {}): Promise<KillResult> {
  if (!Number.isInteger(pid) || pid <= 0)
    return { pid, success: false, error: `invalid pid: ${pid}` }

  if (process.platform === 'win32')
    return killWindows(pid, opts)

  return killPosix(pid, opts)
}

async function killPosix(pid: number, opts: KillOptions): Promise<KillResult> {
  try {
    if (opts.force) {
      process.kill(pid, 'SIGKILL')
    }
    else {
      process.kill(pid, opts.signal ?? 'SIGTERM')
    }
    return { pid, success: true }
  }
  catch (err: unknown) {
    const e = err as NodeJS.ErrnoException
    return {
      pid,
      success: false,
      error: e.code === 'ESRCH'
        ? `process ${pid} not found`
        : e.code === 'EPERM'
          ? `permission denied killing ${pid}`
          : (e.message ?? `failed to kill ${pid}`),
    }
  }
}

async function killWindows(pid: number, opts: KillOptions): Promise<KillResult> {
  // taskkill exits non-zero on failure (e.g. process not found). /T also kills
  // child processes, which matches the user's mental model of "kill whatever
  // is on this port".
  const args = ['/F', '/T', '/PID', String(pid)]
  void opts // /F always force-terminates; signal is ignored on Windows.
  try {
    await execAsync(`taskkill ${args.join(' ')}`, { windowsHide: true })
    return { pid, success: true }
  }
  catch (err: unknown) {
    const e = err as Error
    const msg = e.message.includes('not found') || e.message.includes('128')
      ? `process ${pid} not found`
      : e.message
    return { pid, success: false, error: msg }
  }
}

/** Kill every process in the list, returning a result per PID. */
export async function killAll(
  processes: PortProcess[],
  opts: KillOptions = {},
): Promise<KillResult[]> {
  // De-dupe by PID so we don't signal the same process twice (e.g. tcp + tcp6).
  const seen = new Set<number>()
  const pids = processes
    .map(p => p.pid)
    .filter((pid) => {
      if (seen.has(pid))
        return false
      seen.add(pid)
      return true
    })

  return Promise.all(pids.map(async pid => killPid(pid, opts)))
}
