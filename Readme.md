# killport

> Find and kill processes bound to a port — cross-platform, with a polished TUI.

`killport` inspects a TCP/UDP port, lists every process listening on it (with
full command line, executable path, working directory, and owning user), and
lets you interactively choose which ones to kill — or kill them all in one shot
with a fast flag.

## Features

- **Cross-platform** — macOS, Linux, and Windows. Detection uses `lsof`
  (with a `netstat` fallback on Linux) and `netstat -ano` + `Get-CimInstance`
  on Windows.
- **Rich process info** — for each match it reports PID, protocol, process
  name, the full command line, the absolute executable path, the current
  working directory, and the owning user.
- **Polished TUI** — a branded banner, a rounded-corner process table with
  color-coded protocol badges, per-process detail cards, and consistent
  status panels (`✓` success / `✕` error / `⚠` partial / `ℹ` info / `·` aborted)
  rendered with `boxen` + `cli-table3` + `chalk`.
- **Interactive selection** — an `@inquirer/prompts` checkbox list lets you
  pick which processes to kill (Space toggle, `a` all, `i` invert, Enter
  submit), followed by a Y/n confirmation.
- **Fast path** — `--kill-all` skips the prompt and kills every process on
  the port in one shot; add `-f` for `SIGKILL` / `taskkill /F`.
- **Friendly errors** — invalid ports, missing arguments, permission errors,
  and `Ctrl-C` all render as actionable colored panels (e.g. an `EPERM` kill
  suggests re-running with `sudo`).

## Install

### From npm

```sh
pnpm add -g @backrunner/killport
# or
npm i -g @backrunner/killport
```

### From source

```sh
git clone https://github.com/BackRunner/killport-cli
cd killport-cli
pnpm install
pnpm build
pnpm link --global
```

## Usage

```
killport <port>                # interactive: list + select + confirm + kill
killport <port> -a              # kill all processes on the port (no prompt)
killport <port> --kill-all -f   # force-kill all (SIGKILL / taskkill /F)
killport --help
```

### Examples

List and interactively kill whatever is on port 3000:

```
$ killport 3000
```

Kill everything on port 3000 without prompting:

```
$ killport 3000 --kill-all
```

Force-kill (SIGKILL) everything on port 3000 — the fastest path:

```
$ killport 3000 --kill-all -f
```

### Sample output

```
╭  ◆ killport  ───────────────────────────────────╮
│ killport  find & kill processes bound to a port │
│ port 3000 · v0.1.0                              │
╰─────────────────────────────────────────────────╯
killport · processes on 3000 · 1 match

╭───┬─────────┬────────┬──────────────────┬─────────────────────────────────────╮
│ # │     PID │ PROTO  │ NAME             │ COMMAND / PATH                      │
├───┼─────────┼────────┼──────────────────┼─────────────────────────────────────┤
│ 1 │   94409 │  TCP6  │ node             │ node -e require('net').createServe… │
╰───┴─────────┴────────┴──────────────────┴─────────────────────────────────────╯

╭  ● node — pid 94409 · tcp6  ──────────────────────────────────────────────────╮
│ command line   │ node -e                                                     │
│                │ require('net').createServer().listen(3000,()=>setTimeout(( │
│ executable     │ ~/.nvm/versions/node/v24.11.1/bin/node       │
│ cwd            │ ~/projects/my-app                            │
│ user           │ orchiliao                                                   │
╰──────────────────────────────────────────────────────────────────────────────╯
```

## Build

```sh
pnpm build       # one-shot build → bin/cli.mjs
pnpm watch       # rebuild on change
pnpm lint        # eslint
pnpm lint:fix   # eslint --fix
```

The build emits a single ESM bundle (`bin/cli.mjs`) with all runtime
dependencies externalised, so the published package stays small.

## Platform notes

| Platform | Detection source                         | Enrichment source                                          |
| -------- | ---------------------------------------- | ---------------------------------------------------------- |
| macOS    | `lsof -nP -i :PORT`                      | `ps -o args=` (cmdline), `lsof -p PID -aFn` (exe + cwd)    |
| Linux    | `lsof -nP -i :PORT` (fallback `netstat`) | `ps -o args=` (cmdline), `readlink -f /proc/PID/{exe,cwd}` |
| Windows  | `netstat -ano`                           | `Get-CimInstance Win32_Process` (name, cmdline, exe path)  |

All enrichment is best-effort: if a command fails (permission, missing
binary) the corresponding fields are simply left blank rather than aborting
the run.

## Requirements

- Node.js `>=20.17` (tested on Node 22 / 24).
- `lsof` available on PATH (macOS / Linux). On Linux, `netstat` is used as a
  fallback when `lsof` is missing.
- On Windows, `powershell` is used for process enrichment (ships with every
  modern Windows install).

## License

[MIT](./LICENSE) © BackRunner
