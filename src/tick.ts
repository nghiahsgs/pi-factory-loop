import type { FactoryConfig } from "./config.ts";
import * as gh from "./gh.ts";
import * as tm from "./tmux.ts";
import type { Gate, SessionInfo, SessionSummary, TicketLite, TickDeps } from "./types.ts";
import { checkVersion, defaultFetchText } from "./version.ts";

export type TickReport = {
  gate: Gate;
  ready: number;
  blocked: number;
  started: Array<{ ticketId: string; issue: number; url: string; session: string }>;
  skipped: Array<{ ticketId: string; issue: number; reason: string }>;
  cleaned: Array<{ session: string; reason: string }>;
  working: SessionSummary[];
  staleClaims: Array<{ issue: number; title: string; url: string }>;
  nextInLine: { issue: number; title: string } | null;
  slots: number;
  errors: string[];
};

/** A pane running a shell instead of the agent means the run's process is gone. */
const SHELL_COMMANDS = new Set(["bash", "zsh", "sh", "fish", "dash", "ksh", "nu"]);

/** "INTRA-5 T-14: The name step …" → "INTRA-5-T-14", the session-name convention. */
export function deriveTicketId(title: string, fallback: string): string {
  const head = (title.split(":")[0] ?? title).trim().replace(/\s+/g, "-");
  return /^[A-Za-z0-9_-]+$/.test(head) ? head : fallback;
}

export function findPrNumber(screen: string, repo: string): number | null {
  const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`https://github\\.com/${escaped}/pull/(\\d+)`, "gi");
  let match: RegExpExecArray | null;
  let last: number | null = null;
  while ((match = re.exec(screen)) !== null) last = Number(match[1]);
  return last;
}

/** The video decision is recorded in the PR body: made (a walkthrough video)
 * or decided against ("No walkthrough video …"). */
export function videoDecided(prBody: string): boolean {
  return /walkthrough\s+video/i.test(prBody);
}

export function waveRank(labels: string[], waves: string[]): number {
  for (const label of labels) {
    const i = waves.indexOf(label);
    if (i >= 0) return i;
  }
  return waves.length; // unlabelled tickets sort last
}

export function sortTickets(tickets: TicketLite[], waves: string[]): TicketLite[] {
  return [...tickets].sort((a, b) => {
    const byWave = waveRank(a.labels, waves) - waveRank(b.labels, waves);
    if (byWave !== 0) return byWave;
    return a.createdAt.localeCompare(b.createdAt) || a.number - b.number;
  });
}

export function detectPhase(screen: string): string {
  const marks: Array<[RegExp, string]> = [
    [/version gate/i, "version gate"],
    [/worktree/i, "worktree"],
    [/aspire/i, "aspire"],
    [/bootstrap/i, "bootstrap"],
    [/implement/i, "implement"],
    [/playwright/i, "playwright"],
    [/video/i, "video"],
    [/pull request|github\.com\/\S+\/pull\//i, "pull request"],
  ];
  let phase = "unknown";
  for (const line of screen.split("\n")) {
    for (const [re, name] of marks) if (re.test(line)) phase = name;
  }
  return phase;
}

export function detectState(
  info: SessionInfo,
  screen: string,
  now = Date.now(),
): { state: string; quote?: string } {
  const lines = screen
    .split("\n")
    .map(l => l.trim())
    .filter(Boolean);
  const tail = lines.slice(-12).join("\n");
  if (info.paneDead || SHELL_COMMANDS.has(info.paneCommand)) {
    if (/github\.com\/\S+\/pull\//.test(screen)) return { state: "ended: pull request link on screen" };
    if (/\berror\b|\bfailed\b/i.test(lines.slice(-8).join("\n"))) return { state: "ended: error on screen" };
    return { state: "ended" };
  }
  if (
    /do you want to proceed|would you like|select an option|choose an option|esc to cancel|permission prompt/i.test(
      tail,
    )
  ) {
    const last = lines[lines.length - 1] ?? "";
    return { state: "needs you", quote: last.slice(0, 120) };
  }
  const idleMin = Math.floor((now - info.activityEpochMs) / 60_000);
  if (idleMin >= 15) return { state: `idle ${idleMin} min` };
  return { state: "working" };
}

async function allow(deps: TickDeps, config: FactoryConfig, action: string): Promise<boolean> {
  if (!config.confirmWrites) return true;
  return deps.confirmWrite ? deps.confirmWrite(action) : false;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export function emptyGate(pin: string): Gate {
  return { status: "skipped", local: pin, remote: null };
}

export async function runTick(
  deps: TickDeps,
  config: FactoryConfig,
  cwd: string = process.cwd(),
): Promise<TickReport> {
  const { exec } = deps;
  const errors: string[] = [];
  const report: TickReport = {
    gate: emptyGate(config.pinVersion),
    ready: 0,
    blocked: 0,
    started: [],
    skipped: [],
    cleaned: [],
    working: [],
    staleClaims: [],
    nextInLine: null,
    slots: Math.max(0, config.maxRuns),
    errors,
  };

  // Preflight: the binaries this loop needs.
  const probes: Array<[string, string[]]> = [
    ["tmux", ["-V"]],
    ["gh", ["--version"]],
    [config.agentCommand, ["--version"]],
  ];
  for (const [bin, args] of probes) {
    try {
      const res = await exec(bin, args, { timeout: 15_000 });
      if (res.code !== 0) errors.push(`${bin} is not usable (exit ${res.code})`);
    } catch {
      errors.push(`${bin} is not on the PATH`);
    }
  }
  if (errors.length > 0) return report;

  // 0. Version gate against the upstream skill this loop ports.
  if (config.versionGate) {
    report.gate = await checkVersion(config.pinVersion, deps.fetchText ?? defaultFetchText);
    if (report.gate.status === "update_available") {
      errors.push(
        `upstream start-factory ${report.gate.remote} is newer than pinned ${report.gate.local}: no new runs until the pin is updated`,
      );
    } else if (report.gate.status === "unavailable") {
      errors.push("version gate could not run; continuing");
    }
  }
  const gateBlocksStarts = report.gate.status === "update_available";

  const me = await gh.whoAmI(exec).catch(() => null);
  if (!me) {
    errors.push("gh could not resolve the active account");
    return report;
  }

  // 1. Ready tickets.
  let tickets: TicketLite[] = [];
  try {
    tickets = await gh.listReadyTickets(exec, config.repo, config.readyLabel, config.ghLimit);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
    return report;
  }
  report.ready = tickets.length;

  // 2. Sessions: clean up finished runs, count the still-working ones.
  //    A run is finished when its PR is open AND the video decision is recorded
  //    in the PR body — or its pane is dead. Never kill a still-working run.
  for (const name of await tm.listSessions(exec, config.sessionPrefix)) {
    const info = await tm.sessionInfo(exec, name);
    if (!info) continue;
    const screen = await tm.capturePane(exec, name);
    const state = detectState(info, screen);
    let finished = state.state.startsWith("ended");
    let reason = state.state.replace(/^ended:?\s*/, "pane ended: ") || "pane ended";
    if (!finished) {
      const prNumber = findPrNumber(screen, config.repo);
      if (prNumber !== null) {
        const pr = await gh.viewPullRequest(exec, config.repo, prNumber).catch(() => null);
        if (pr && pr.state === "OPEN" && videoDecided(pr.body)) {
          finished = true;
          reason = `PR #${prNumber} is open and its body records the video decision`;
        }
      }
    }
    if (finished) {
      if (config.dryRun) {
        report.cleaned.push({ session: name, reason: `would kill: ${reason}` });
      } else if (await allow(deps, config, `kill finished session ${name} (${reason})`)) {
        if (await tm.killSession(exec, name)) report.cleaned.push({ session: name, reason });
        else errors.push(`could not kill session ${name}`);
      } else {
        errors.push(`killing ${name} was not confirmed`);
      }
      continue;
    }
    report.working.push({
      name,
      ticketId: name.startsWith(config.sessionPrefix) ? name.slice(config.sessionPrefix.length) : name,
      runningForMin: Math.max(0, Math.round((Date.now() - info.createdEpochMs) / 60_000)),
      idleForMin: Math.max(0, Math.round((Date.now() - info.activityEpochMs) / 60_000)),
      phase: detectPhase(screen),
      state: state.state,
      quote: state.quote,
      attach: `tmux attach -t ${name}`,
    });
  }
  report.slots = Math.max(0, config.maxRuns - report.working.length);

  // Stale claims: ready-labelled tickets assigned to me with no tmux session.
  // Ticks never restart them; a human checks the run's log and re-readies them.
  for (const t of tickets) {
    if (!t.assignees.includes(me)) continue;
    const id = deriveTicketId(t.title, String(t.number));
    if ((await tm.hasSession(exec, config.sessionPrefix + id)) === false) {
      report.staleClaims.push({
        issue: t.number,
        title: t.title,
        url: `https://github.com/${config.repo}/issues/${t.number}`,
      });
    }
  }

  if (gateBlocksStarts) return report;

  // 3. Candidates: unassigned, no open blockers, lowest wave first, then age.
  const unassigned = tickets.filter(t => t.assignees.length === 0);
  const blockers = await mapLimit(unassigned, 8, t =>
    gh.openBlockerCount(exec, config.repo, t.number).catch(() => -1),
  );
  const eligible: TicketLite[] = [];
  for (let i = 0; i < unassigned.length; i++) {
    const b = blockers[i] ?? -1;
    if (b === 0) eligible.push(unassigned[i]);
    else if (b > 0) report.blocked++;
  }
  const ordered = sortTickets(eligible, config.waves);

  for (const t of ordered) {
    if (report.slots <= 0) {
      report.nextInLine = { issue: t.number, title: t.title };
      break;
    }
    const ticketId = deriveTicketId(t.title, String(t.number));
    const url = `https://github.com/${config.repo}/issues/${t.number}`;
    const session = config.sessionPrefix + ticketId;
    const skip = (reason: string) => report.skipped.push({ ticketId, issue: t.number, reason });
    if (!/^[A-Za-z0-9_-]+$/.test(ticketId)) {
      skip("cannot derive a safe ticket id from the title");
      continue;
    }
    if (await tm.hasSession(exec, session)) {
      skip("a session for this ticket already exists");
      continue;
    }
    if (config.dryRun) {
      report.started.push({ ticketId, issue: t.number, url, session });
      report.slots--;
      continue;
    }
    if (!(await allow(deps, config, `claim and start ${ticketId} (${url})`))) {
      skip("not confirmed");
      continue;
    }
    // Claim first, read the claim back: two runs on one ticket is worse than none.
    let claimed = false;
    try {
      claimed = await gh.claimTicket(exec, config.repo, t.number, me);
    } catch (e) {
      errors.push(`claim ${ticketId} failed: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (!claimed) {
      skip("claim lost: read-back shows the ticket is assigned elsewhere");
      continue;
    }
    const spawn = await tm.spawnRun(exec, {
      session,
      repoRoot: cwd,
      agentCommand: config.agentCommand,
      model: config.model,
      ticketId,
      ticketUrl: url,
      implementPrompt: config.implementPrompt,
      evidenceDir: config.evidenceDir,
      env: process.env as Record<string, string | undefined>,
    });
    if (spawn.status === "started") {
      report.started.push({ ticketId, issue: t.number, url, session });
      report.slots--;
    } else if (spawn.status === "exists") {
      skip("a session for this ticket already exists");
    } else {
      errors.push(`spawn ${ticketId} failed: ${spawn.message}`);
      await gh.unclaimTicket(exec, config.repo, t.number).catch(() => {});
      skip("spawn failed — claim released for a later tick");
    }
  }

  return report;
}
