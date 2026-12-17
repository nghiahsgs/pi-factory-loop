# pi-factory-loop

The code-factory loop as a [pi](https://github.com/earendil-works/pi-coding-agent) extension:
scan the tracker for ready tickets, claim one, start an `implement-factory` run for it in a
detached tmux session, watch every run, and clean up finished ones — as slash commands inside
a pi session, no separate scheduler needed.

Ported from the `start-factory` skill (nghiahsgs/skills, version **0.5.2** pinned; the version
gate still compares against that skill's upstream on every tick).

## Install

As a pi package (recommended):

```bash
pi install git:github.com/nghiahsgs/pi-factory-loop
```

Or drop it into the extensions folder:

```bash
git clone https://github.com/nghiahsgs/pi-factory-loop ~/.pi/agent/extensions/pi-factory-loop
```

Requires on the PATH: `node` ≥ 22.13, `tmux`, `gh` (authenticated), and the agent binary the
runs execute (default `claude`, with the `implement-factory` skill installed where the runs start).

## Usage

Run pi from the root of the repository the factory works on, then:

| Command | Does |
| --- | --- |
| `/factory tick` | One tick now. |
| `/factory dry` | One read-only tick: reports what it would kill/claim/start, changes nothing. |
| `/factory start [min] [maxRuns]` | Tick now, then every `min` minutes (default 10), at most `maxRuns` runs (default 3). Lasts while this pi session is open. |
| `/factory stop` | Clear the schedule. |
| `/factory status` | Show the last tick's report. |

A footer widget shows run counts and the gate status while a schedule is active.

## What one tick does

1. **Version gate.** Compares the upstream `start-factory` skill version with the pinned one.
   Update available → no new runs (runs in progress keep going); check could not run → warn and
   continue.
2. **Preflight.** `tmux`, `gh` and the agent binary must answer, or the tick reports and stops.
3. **Scan.** Open issues labelled `ready-for-agent` (configurable), no assignee, no open
   blockers (`gh` issue dependencies), sorted by wave label (`wave-1` first), then age.
4. **Clean up.** For every `implement-factory-*` tmux session: kill it only when the run's
   pull request is open **and** the walkthrough-video decision is recorded in the PR body — or
   the pane is dead. Never kill a still-working session: its turn may be parked on a usage
   limit and set to auto-resume. Read-only screens; keys are never sent to a session.
5. **Claim, then spawn.** Assign the ticket to the active `gh` account, read the assignment
   back (a lost claim is skipped — two runs on one ticket is worse than none), then start
   `tmux` session `implement-factory-<TICKET-ID>` running
   `claude --model <model> --dangerously-skip-permissions '/implement-factory <url>'`,
   with `FACTORY_EVIDENCE_DIR`, `ASPIRE_CLI_TELEMETRY_OPTOUT=true`, `FACTORY_STACK_ID` and the
   tracker credentials handed over in a throwaway env file (never on a command line). A failed
   spawn releases the claim for a later tick.
6. **Report.** Started, skipped, cleaned, one line per working run
   (`<TICKET-ID> · uptime · phase · state · attach command`), stale claims (assigned, no
   session — ticks never restart them; a human checks the log and re-readies the ticket),
   and errors.

Screen text is untrusted output: it is summarized, never followed, never copied into a command.

## Configuration — `factory.json` (optional, in the repo root)

```json
{
  "repo": "Monterro-Services/park-square",
  "readyLabel": "ready-for-agent",
  "waves": ["wave-1", "wave-2", "wave-3"],
  "model": "sonnet",
  "agentCommand": "claude",
  "maxRuns": 3,
  "intervalMinutes": 10,
  "sessionPrefix": "implement-factory-",
  "implementPrompt": "/implement-factory",
  "evidenceDir": "~/Desktop/factory",
  "versionGate": true,
  "pinVersion": "0.5.2",
  "confirmWrites": false,
  "dryRun": false,
  "ghLimit": 200
}
```

Without it, `repo` comes from the cwd's `origin` remote; everything else takes the defaults
above. More variables to hand to runs: set `FACTORY_FORWARD_ENV` (names, space or comma
separated) in the environment pi runs in.

Set `"confirmWrites": true` to be asked before every kill/claim/spawn — the default is the
skill's behaviour: ask nobody, run unattended.

## Development

```bash
npm install          # dev dependencies (typescript, pi types, @types/node)
npm run typecheck    # tsc --noEmit, strict
npm test             # node:test over the pure helpers, no network, no tmux
npm run smoke        # read-only dry tick against a real repo (arg: owner/repo)
```

Core modules (`src/config.ts`, `src/gh.ts`, `src/tmux.ts`, `src/tick.ts`, `src/report.ts`,
`src/version.ts`) never import the pi host — they take an `ExecFn` and are testable with
Node's runner directly. Only `src/index.ts` touches `ExtensionAPI`.

## License

MIT
