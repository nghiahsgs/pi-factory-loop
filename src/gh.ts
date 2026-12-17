import type { ExecFn, TicketLite } from "./types.ts";

export class GhError extends Error {
  readonly code: number;
  readonly stderr: string;
  constructor(code: number, stderr: string) {
    super(`gh exited ${code}: ${stderr.trim().split("\n").slice(-1)[0] ?? ""}`);
    this.code = code;
    this.stderr = stderr;
  }
}

async function gh(exec: ExecFn, args: string[], timeoutMs = 30_000): Promise<string> {
  const res = await exec("gh", args, { timeout: timeoutMs });
  if (res.code !== 0) throw new GhError(res.code, res.stderr);
  return res.stdout;
}

function nameOf(x: unknown, key: string): string {
  if (x && typeof x === "object" && key in x) {
    const v = (x as Record<string, unknown>)[key];
    return typeof v === "string" ? v : "";
  }
  return typeof x === "string" ? x : "";
}

export function parseIssueList(stdout: string): TicketLite[] {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: TicketLite[] = [];
  for (const item of data as unknown[]) {
    const number = Number((item as Record<string, unknown>).number);
    if (!Number.isFinite(number)) continue;
    const rec = item as Record<string, unknown>;
    out.push({
      number,
      title: typeof rec.title === "string" ? rec.title : "",
      assignees: Array.isArray(rec.assignees)
        ? rec.assignees.map(a => nameOf(a, "login")).filter(Boolean)
        : [],
      labels: Array.isArray(rec.labels)
        ? rec.labels.map(l => nameOf(l, "name")).filter(Boolean)
        : [],
      createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
    });
  }
  return out;
}

export function listReadyTickets(
  exec: ExecFn,
  repo: string,
  label: string,
  limit: number,
): Promise<TicketLite[]> {
  return gh(exec, [
    "issue",
    "list",
    "--repo",
    repo,
    "--state",
    "open",
    "--label",
    label,
    "--json",
    "number,title,assignees,labels,createdAt",
    "--limit",
    String(limit),
  ]).then(parseIssueList);
}

/** Open blockers via GitHub's native issue dependencies; 0 means startable. */
export async function openBlockerCount(
  exec: ExecFn,
  repo: string,
  issueNumber: number,
): Promise<number> {
  const out = await gh(exec, [
    "api",
    `repos/${repo}/issues/${issueNumber}`,
    "--jq",
    ".issue_dependencies_summary.blocked_by",
  ]);
  const n = Number(out.trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export async function whoAmI(exec: ExecFn): Promise<string> {
  return (await gh(exec, ["api", "user", "--jq", ".login"])).trim();
}

/** Assign to me, then read the ticket back; the claim only holds if it stuck. */
export async function claimTicket(
  exec: ExecFn,
  repo: string,
  issueNumber: number,
  me: string,
): Promise<boolean> {
  await gh(exec, ["issue", "edit", String(issueNumber), "--repo", repo, "--add-assignee", "@me"]);
  const out = await gh(exec, [
    "issue",
    "view",
    String(issueNumber),
    "--repo",
    repo,
    "--json",
    "assignees",
    "--jq",
    "[.assignees[].login]",
  ]);
  let logins: unknown;
  try {
    logins = JSON.parse(out);
  } catch {
    return false;
  }
  return Array.isArray(logins) && (logins as unknown[]).includes(me);
}

/** Release a claim so a later tick can retry the ticket. */
export async function unclaimTicket(
  exec: ExecFn,
  repo: string,
  issueNumber: number,
): Promise<void> {
  await gh(exec, ["issue", "edit", String(issueNumber), "--repo", repo, "--remove-assignee", "@me"]);
}

export async function viewPullRequest(
  exec: ExecFn,
  repo: string,
  prNumber: number,
): Promise<{ state: string; body: string } | null> {
  try {
    const out = await gh(exec, ["pr", "view", String(prNumber), "--repo", repo, "--json", "state,body"]);
    const parsed = JSON.parse(out) as { state?: unknown; body?: unknown };
    return { state: String(parsed.state ?? ""), body: String(parsed.body ?? "") };
  } catch {
    return null;
  }
}
