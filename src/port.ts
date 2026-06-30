import { exec } from 'node:child_process'
import process from 'node:process'
import { promisify } from 'node:util'
import { CommanderError } from 'commander'

const execAsync = promisify(exec)

export interface PortProcess {
  pid: number
  port: number
  protocol: 'tcp' | 'tcp6' | 'udp' | 'udp6'
  /** Short command/image name (e.g. "node", "python3"). Best-effort. */
  name: string
  /** Full command line of the process, when available. */
  commandLine?: string
  /** Absolute path to the process executable, when available. */
  executablePath?: string
  /** Current working directory of the process, when available. */
  cwd?: string
  /** User that owns the process, when available. */
  user?: string
}

const isWindows = process.platform === 'win32'
const isLinux = process.platform === 'linux'
const isMac = process.platform === 'darwin'

function parsePort(value: string): number {
  const numeric = Number(value)
  if (!Number.isInteger(numeric) || numeric <= 0 || numeric > 65535)
    throw new CommanderError(1, 'invalid.port', `Invalid port number: "${value}" — expected an integer in 1..65535.`)
  return numeric
}

export function coercePort(value: string): number {
  return parsePort(value)
}

/**
 * Detect every process that is listening on (or bound to) the given port.
 * Returns one entry per (pid, protocol) pair, so a single process listening
 * on both tcp and tcp6 will appear twice. Each entry is enriched with full
 * command-line, executable path, cwd, and owning user when the platform
 * allows it.
 */
export async function detectProcesses(port: number): Promise<PortProcess[]> {
  const found = isWindows
    ? await detectWindows(port)
    : await detectPosix(port)

  // De-duplicate by pid+protocol, merging richer fields when available.
  const map = new Map<string, PortProcess>()
  for (const p of found) {
    const key = `${p.pid}:${p.protocol}`
    const existing = map.get(key)
    if (!existing) {
      map.set(key, p)
      continue
    }
    map.set(key, {
      ...existing,
      commandLine: p.commandLine ?? existing.commandLine,
      executablePath: p.executablePath ?? existing.executablePath,
      cwd: p.cwd ?? existing.cwd,
      user: p.user ?? existing.user,
      name: p.name || existing.name,
    })
  }
  return [...map.values()].sort((a, b) => a.pid - b.pid)
}

async function detectPosix(port: number): Promise<PortProcess[]> {
  // `lsof -nP -i :PORT` works on both macOS and Linux and gives us the PID,
  // protocol, command and user in one shot. lsof exits with code 1 when there
  // are no matches, so we treat exec rejection as "no listeners" and only fall
  // back to netstat if lsof is genuinely missing.
  let lsofOut = ''
  try {
    const { stdout } = await execAsync(`lsof -nP -i :${port}`, { maxBuffer: 1024 * 1024 })
    lsofOut = stdout
  }
  catch (err: unknown) {
    // Non-zero exit with populated stdout just means "no matches". Only fall
    // through to netstat when lsof produced no output at all (likely missing).
    const e = err as { stdout?: string }
    if (typeof e.stdout === 'string' && e.stdout.trim().length > 0)
      lsofOut = e.stdout
    else if (isLinux)
      return detectLinuxNetstat(port)
    else if (isMac)
      return [] // lsof is the only reliable source on macOS
    else
      return []
  }

  const base = parseLsof(lsofOut, port)
  if (base.length === 0)
    return []
  return enrichPosix(base)
}

function parseLsof(stdout: string, port: number): PortProcess[] {
  const lines = stdout.split('\n').slice(1)
  const out: PortProcess[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed)
      continue
    // COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME (STATE)
    // node  12345 user 6u IPv6 0x.. 0t0 TCP *:3000 (LISTEN)
    // The NAME column is "<proto> <addr>" and an optional "(STATE)" follows,
    // so column counts vary. Locate the protocol token by value to stay robust.
    const parts = trimmed.split(/\s+/)
    if (parts.length < 9)
      continue
    const command = parts[0]
    const pid = Number(parts[1])
    const user = parts[2]
    if (!Number.isInteger(pid) || pid <= 0)
      continue
    const addressFamily = parts[4].toLowerCase() // ipv4 / ipv6
    const protoIndex = parts.findIndex(
      (t, i) => i >= 7 && /^(?:tcp|tcp6|udp|udp6)$/i.test(t),
    )
    if (protoIndex === -1)
      continue
    const isV6 = addressFamily === 'ipv6' || parts[protoIndex].endsWith('6')
    const base = parts[protoIndex].toLowerCase().replace(/6$/, '')
    const protocol = (isV6 ? `${base}6` : base) as PortProcess['protocol']
    out.push({
      pid,
      port,
      protocol,
      name: command,
      user,
    })
  }
  return out
}

/**
 * Enrich lsof results with full command line, executable path, and cwd using
 * `ps` (command line) plus `readlink /proc/PID/exe` on Linux or `lsof -p PID`
 * on macOS (executable path + cwd in one call).
 */
async function enrichPosix(base: PortProcess[]): Promise<PortProcess[]> {
  const uniquePids = [...new Set(base.map(p => p.pid))]
  if (uniquePids.length === 0)
    return base

  const psInfo = await psDetails(uniquePids)

  return base.map(p => ({
    ...p,
    commandLine: psInfo.get(p.pid)?.commandLine ?? p.commandLine,
    executablePath: psInfo.get(p.pid)?.executablePath ?? p.executablePath,
    cwd: psInfo.get(p.pid)?.cwd ?? p.cwd,
  }))
}

interface PsDetails {
  commandLine?: string
  executablePath?: string
  cwd?: string
}

async function psDetails(pids: number[]): Promise<Map<number, PsDetails>> {
  const map = new Map<number, PsDetails>()
  if (pids.length === 0)
    return map

  // `ps -o args= -p PID` gives the full command line across macOS/Linux/BSD.
  // `ps -o comm= -p PID` gives the executable path (absolute on Linux, may be a
  // basename on macOS — see lsof fallback below for the absolute path there).
  const pidList = pids.join(',')
  try {
    const argsCmd = `ps -o args= -p ${pidList}`
    const { stdout } = await execAsync(argsCmd, { maxBuffer: 1024 * 1024 })
    const lines = stdout.split('\n')
    // ps preserves input PID order, so we zip the lines back to the pids.
    for (let i = 0; i < pids.length; i++) {
      const line = lines[i]?.trim()
      if (line !== undefined && line.length > 0)
        map.set(pids[i], { commandLine: line })
    }
  }
  catch {
    // best-effort
  }

  // Executable path + cwd. On Linux we read /proc/PID/{exe,cwd} (symlinks).
  // On macOS we use `lsof -p PID -aFn` which yields both the ftxt (exe) and
  // fcwd (cwd) file descriptors' paths in a single call.
  if (isLinux) {
    await Promise.all(pids.map(async (pid) => {
      try {
        const exe = await execAsync(`readlink -f /proc/${pid}/exe`, { maxBuffer: 1024 * 1024 })
          .then(r => r.stdout.trim())
          .catch(() => undefined)
        const cwd = await execAsync(`readlink -f /proc/${pid}/cwd`, { maxBuffer: 1024 * 1024 })
          .then(r => r.stdout.trim())
          .catch(() => undefined)
        const existing = map.get(pid) ?? {}
        map.set(pid, {
          ...existing,
          executablePath: exe !== undefined && exe.length > 0 ? exe : existing.executablePath,
          cwd: cwd !== undefined && cwd.length > 0 ? cwd : existing.cwd,
        })
      }
      catch {
        // best-effort
      }
    }))
  }
  else if (isMac) {
    await Promise.all(pids.map(async (pid) => {
      try {
        // `lsof -p PID -aFn` lists fd fields ("ftxt" = executable text segment,
        // "fcwd" = cwd) each followed by an "n<path>" line. We want the path
        // that follows the "ftxt" line (the executable itself).
        const { stdout } = await execAsync(`lsof -p ${pid} -aFn 2>/dev/null`, { maxBuffer: 1024 * 1024 })
        const tokens = stdout.split('\n')
        let exe: string | undefined
        let cwd: string | undefined
        for (let i = 0; i < tokens.length; i++) {
          const tok = tokens[i]
          if (tok === 'ftxt') {
            // There can be several ftxt entries (the main binary, then dyld,
            // then shared libraries). The first one is the main executable.
            if (exe === undefined) {
              const next = tokens[i + 1]
              if (next !== undefined && next.startsWith('n'))
                exe = next.slice(1).trim()
            }
          }
          else if (tok === 'fcwd') {
            const next = tokens[i + 1]
            if (next !== undefined && next.startsWith('n'))
              cwd = next.slice(1).trim()
          }
        }
        const existing = map.get(pid) ?? {}
        if (exe !== undefined && exe.length > 0)
          map.set(pid, { ...existing, executablePath: exe })
        // Stash cwd alongside on the same map entry to avoid a second lsof.
        if (cwd !== undefined && cwd.length > 0)
          map.set(pid, { ...map.get(pid) ?? {}, cwd })
      }
      catch {
        // best-effort
      }
    }))
  }

  return map
}

async function detectLinuxNetstat(port: number): Promise<PortProcess[]> {
  try {
    const { stdout } = await execAsync(`netstat -tunlp 2>/dev/null | grep ':${port} '`, { maxBuffer: 1024 * 1024 })
    const base = parseNetstatLinux(stdout, port)
    if (base.length === 0)
      return []
    return await enrichPosix(base)
  }
  catch {
    return []
  }
}

function parseNetstatLinux(stdout: string, port: number): PortProcess[] {
  // Proto Recv-Q Send-Q Local Address Foreign Address State    PID/Program name
  // tcp        0      0 0.0.0.0:3000  0.0.0.0:*     LISTEN   12345/node
  // tcp6       0      0 :::3000       :::*          LISTEN   12346/nginx: master
  // The "PID/Program name" column is the last but can itself contain spaces
  // (e.g. "nginx: master"), so we can't just grab parts[length-1]. Instead we
  // find the token that starts with "<digits>/".
  const out: PortProcess[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed)
      continue
    const parts = trimmed.split(/\s+/)
    if (parts.length < 7)
      continue
    const proto = parts[0].toLowerCase()
    const local = parts[3]
    const match = local.match(/:(\d+)$/)
    if (!match || Number(match[1]) !== port)
      continue
    // Locate the PID/Program token: first token from index 6 matching ^\d+/
    let pidProg: string | undefined
    let pidProgIdx = -1
    for (let i = 6; i < parts.length; i++) {
      if (/^\d+\//.test(parts[i])) {
        pidProg = parts[i]
        pidProgIdx = i
        break
      }
    }
    if (pidProg === undefined)
      continue
    const slash = pidProg.indexOf('/')
    const pidStr = pidProg.slice(0, slash)
    const cmd = pidProg.slice(slash + 1)
    // Re-join any trailing tokens (command args after "name").
    const trailing = pidProgIdx >= 0 ? parts.slice(pidProgIdx + 1).join(' ') : ''
    const fullCmd = [cmd, trailing].filter(s => s.length > 0).join(' ')
    const pid = Number(pidStr)
    if (!Number.isInteger(pid) || pid <= 0)
      continue
    out.push({
      pid,
      port,
      protocol: proto as PortProcess['protocol'],
      name: cmd || 'process',
      commandLine: fullCmd || undefined,
    })
  }
  return out
}

async function detectWindows(port: number): Promise<PortProcess[]> {
  // `netstat -ano` gives us PID + protocol; we then enrich with the image name,
  // full command line, executable path and cwd via WMI/CIM.
  try {
    const { stdout } = await execAsync(`netstat -ano -p tcp -p udp`, { maxBuffer: 1024 * 1024, windowsHide: true })
    const candidates = parseNetstatWindows(stdout, port)
    if (candidates.length === 0)
      return []

    const pids = [...new Set(candidates.map(c => c.pid))]
    const details = await windowsProcessDetails(pids)
    return candidates.map(c => ({
      ...c,
      name: details.get(c.pid)?.name ?? c.name,
      commandLine: details.get(c.pid)?.commandLine ?? c.commandLine,
      executablePath: details.get(c.pid)?.executablePath ?? c.executablePath,
    }))
  }
  catch {
    return []
  }
}

function parseNetstatWindows(stdout: string, port: number): PortProcess[] {
  // Proto  Local Address          Foreign Address        State           PID
  // TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       12345
  // UDP    0.0.0.0:3000           *:*                                    12345
  const out: PortProcess[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed)
      continue
    const parts = trimmed.split(/\s+/)
    if (parts.length < 4)
      continue
    const proto = parts[0].toLowerCase()
    if (proto !== 'tcp' && proto !== 'udp' && proto !== 'tcp6' && proto !== 'udp6')
      continue
    const local = parts[1]
    const match = local.match(/:(\d+)$/)
    if (!match || Number(match[1]) !== port)
      continue
    // PID is the last column.
    const pid = Number(parts[parts.length - 1])
    if (!Number.isInteger(pid) || pid <= 0)
      continue
    out.push({
      pid,
      port,
      protocol: proto,
      name: 'process',
    })
  }
  return out
}

interface WindowsDetails {
  name?: string
  commandLine?: string
  executablePath?: string
}

/**
 * Use PowerShell + Get-CimInstance to fetch Name, CommandLine, ExecutablePath
 * for the given PIDs. PowerShell ships with every modern Windows install and
 * gives us a single structured call (vs. the deprecated `wmic`).
 */
async function windowsProcessDetails(pids: number[]): Promise<Map<number, WindowsDetails>> {
  const map = new Map<number, WindowsDetails>()
  if (pids.length === 0)
    return map

  const filter = pids.map(p => `ProcessId=${p}`).join(' OR ')
  const ps = `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { "$($_.ProcessId)|$($_.Name)|$($_.CommandLine)|$($_.ExecutablePath)" }`
  try {
    const { stdout } = await execAsync(
      `powershell -NoProfile -NonInteractive -Command "${ps.replace(/"/g, '\\"')}"`,
      { maxBuffer: 1024 * 1024, windowsHide: true },
    )
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed)
        continue
      const [pidStr, name, commandLine, executablePath] = trimmed.split('|')
      const pid = Number(pidStr)
      if (!Number.isInteger(pid))
        continue
      map.set(pid, {
        name: name || undefined,
        commandLine: commandLine || undefined,
        executablePath: executablePath || undefined,
      })
    }
  }
  catch {
    // best-effort enrichment; fall back to tasklist for just the image name.
    const names = await windowsImageNames(pids)
    for (const [pid, name] of names)
      map.set(pid, { name })
  }
  return map
}

async function windowsImageNames(pids: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>()
  if (pids.length === 0)
    return map
  try {
    const filters = pids.map(p => `"PID eq ${p}"`).join(' /FI ')
    const { stdout } = await execAsync(
      `tasklist /FI ${filters} /FO CSV /NH`,
      { maxBuffer: 1024 * 1024, windowsHide: true },
    )
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed)
        continue
      // "Image Name","PID","Session Name","Session#","Mem Usage"
      const cols = trimmed.match(/"[^"]*"/g)
      if (!cols || cols.length < 2)
        continue
      const name = cols[0].slice(1, -1)
      const pid = Number(cols[1].slice(1, -1))
      if (Number.isInteger(pid))
        map.set(pid, name)
    }
  }
  catch {
    // ignore - enrichment is best-effort
  }
  return map
}
