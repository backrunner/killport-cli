import type { PortProcess } from './port'
import process from 'node:process'
import { checkbox, confirm } from '@inquirer/prompts'
import chalk from 'chalk'
import { Command, CommanderError } from 'commander'
import { name, version } from '../package.json'
import { killAll } from './kill'
import { coercePort, detectProcesses } from './port'
import {
  renderAborted,
  renderBanner,
  renderError,
  renderInfo,
  renderKilledSummary,
  renderNoProcesses,
  renderProcessReport,
} from './ui'

const program = new Command()

program
  .exitOverride()
  .configureOutput({
    // Suppress commander's own error printing; we handle formatting in the
    // top-level catch so the output stays consistent across all failure modes.
    outputError: () => {},
    writeErr: () => {},
  })
  .name(name)
  .description('Find and kill processes bound to a given port.')
  .version(version)
  .argument('<port>', 'TCP/UDP port to inspect', coercePort)
  .option('-a, --kill-all', 'Skip the interactive prompt and kill every process on the port')
  .option('-f, --force', 'Force kill (SIGKILL / taskkill /F). Use with --kill-all for the fastest path.')
  .helpOption('-h, --help', 'Display this help message')

program.action(async (port: number, opts: { killAll: boolean, force: boolean }) => {
  // Branded header, shown once at the start of every real run.
  console.log(renderBanner({ version, port }))
  try {
    await run(port, opts)
  }
  catch (err: unknown) {
    if (err instanceof CommanderError)
      throw err
    if (err instanceof Error && err.name === 'ExitPromptError') {
      console.error(renderAborted())
      process.exit(130)
    }
    const e = err as Error & { code?: string }
    // EPERM on kill: actionable hint about privileges.
    if (e.code === 'EPERM')
      console.error(renderError(e.message ?? String(err), 'try re-running with elevated privileges (e.g. sudo).'))
    else
      console.error(renderError(e.message ?? String(err)))
    process.exit(1)
  }
})

async function run(port: number, opts: { killAll: boolean, force: boolean }): Promise<void> {
  const processes = await detectProcesses(port)

  if (processes.length === 0) {
    console.log(renderNoProcesses(port))
    return
  }

  // Show the report before doing anything destructive.
  console.log(renderProcessReport(port, processes))

  if (opts.killAll) {
    await doKillAll(processes, opts.force, port)
    return
  }

  const selected = await promptSelection(processes)
  if (selected.length === 0) {
    console.log(renderInfo('Nothing selected', chalk.gray('No processes were selected. Exiting.')))
    return
  }

  const confirmed = await confirm({
    message: `${chalk.magenta.bold('killport')} ${chalk.gray('·')} ${chalk.red(`kill ${selected.length} process${selected.length === 1 ? '' : 'es'}?`)}`,
    default: true,
  })
  if (!confirmed) {
    console.log(renderAborted())
    return
  }

  await doKillAll(selected, opts.force, port)
}

async function promptSelection(processes: PortProcess[]): Promise<PortProcess[]> {
  const choices = processes.map((p, i) => {
    const idx = chalk.gray(`#${i + 1}`)
    const name = chalk.green(p.name || 'process')
    const pid = chalk.yellow(`pid ${p.pid}`)
    const proto = chalk.dim.gray(p.protocol)
    const cmd = p.commandLine !== undefined && p.commandLine.length > 0
      ? chalk.dim(` — ${shortPreview(p.commandLine)}`)
      : ''
    return {
      name: `${idx} ${name} ${chalk.dim('·')} ${pid} ${proto}${cmd}`,
      value: p,
      checked: false,
    }
  })

  const picked = await checkbox<PortProcess>({
    message: `${chalk.magenta.bold('killport')} ${chalk.gray('· select processes to kill')}`,
    choices,
    pageSize: 15,
    required: true,
  })

  return picked
}

function shortPreview(value: string): string {
  const max = 60
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

async function doKillAll(processes: PortProcess[], force: boolean, port: number): Promise<void> {
  const uniquePids = new Set(processes.map(p => p.pid))
  const action = force ? 'Force killing' : 'Killing'
  console.log(renderInfo(
    `${action} ${uniquePids.size} process${uniquePids.size === 1 ? '' : 'es'} on port ${port}`,
    chalk.gray(`signal: ${force ? 'SIGKILL' : 'SIGTERM'}`),
  ))

  const results = await killAll(processes, { force })
  console.log(renderKilledSummary(results))

  const fail = results.filter(r => !r.success).length
  if (fail > 0)
    process.exitCode = 1
}

try {
  program.parse()
}
catch (err: unknown) {
  if (err instanceof CommanderError) {
    // `--help` / `--version` use exitCode 0; genuine errors use 1. When a
    // required argument is present, commander prints help and then throws
    // `commander.missingArgument`, so we treat a help/version request as
    // non-fatal even when it surfaces as a missing-argument error.
    const isHelpRequest = err.code === 'commander.help'
      || err.code === 'commander.helpDisplayed'
      || err.code === 'commander.version'
      || (err.code === 'commander.missingArgument'
        && (process.argv.includes('--help') || process.argv.includes('-h')))
    if (!isHelpRequest) {
      const msg = err.message.replace(/^error:\s*/, '')
      // Offer actionable hints for common CLI mistakes.
      const hint = err.code === 'commander.missingArgument'
        ? 'usage: killport <port>  (e.g. killport 3000)'
        : undefined
      console.error(renderError(msg, hint))
    }
    process.exit(isHelpRequest ? 0 : (err.exitCode ?? 1))
  }
  throw err
}
