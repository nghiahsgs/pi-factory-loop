import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExecFn, SessionInfo } from "./types.ts";

/** Single-quote a value for the sh family: a value in single quotes is literal. */
export function squote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export async function listSessions(exec: ExecFn, namePrefix: string): Promise<string[]> {
  const res = await exec("tmux", ["ls", "-F", "#{session_name}"]);
  if (res.code !== 0) return [];
  return res.stdout
    .split("\n")
    .map(s => s.trim())
    .filter(s => s.startsWith(namePrefix));
}

export function parseDisplayFields(line: string): {
  createdEpochMs: number;
  activityEpochMs: number;
  paneDead: boolean;
  paneCommand: string;
} | null {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 4) return null;
  const created = Number(parts[0]);
  const activity = Number(parts[1]);
  if (!Number.isFinite(created) || !Number.isFinite(activity)) return null;
  return {
    createdEpochMs: created * 1000,
    activityEpochMs: activity * 1000,
    paneDead: parts[2] === "1",
    paneCommand: parts[3] ?? "",
  };
}

export async function sessionInfo(exec: ExecFn, name: string): Promise<SessionInfo | null> {
  const res = await exec("tmux", [
    "display-message",
    "-p",
    "-t",
    name,
    "#{session_created} #{session_activity} #{pane_dead} #{pane_current_command}",
  ]);
  if (res.code !== 0) return null;
  const fields = parseDisplayFields(res.stdout);
  return fields ? { name, ...fields } : null;
}

export async function capturePane(exec: ExecFn, name: string, lines = 200): Promise<string> {
  const res = await exec("tmux", ["capture-pane", "-p", "-t", name, "-S", String(-lines)]);
  return res.code === 0 ? res.stdout : "";
}

export async function hasSession(exec: ExecFn, name: string): Promise<boolean> {
  return (await exec("tmux", ["has-session", "-t", `=${name}`])).code === 0;
}

export async function killSession(exec: ExecFn, name: string): Promise<boolean> {
  return (await exec("tmux", ["kill-session", "-t", `=${name}`])).code === 0;
}

export function buildRunCommand(
  envFile: string,
  agentCommand: string,
  model: string,
  promptWithUrl: string,
): string {
  return `. ${squote(envFile)}; rm -f ${squote(envFile)}; exec ${squote(agentCommand)} --model ${squote(model)} --dangerously-skip-permissions ${squote(promptWithUrl)}`;
}

/** Environment handed to the run through a file: a tmux server already running
 * gives a new session its own (possibly stale) environment, not this one's. */
export function buildEnvFileContents(
  evidenceDir: string,
  forward: Record<string, string | undefined>,
): string {
  let out = `export FACTORY_EVIDENCE_DIR=${squote(evidenceDir)}\n`;
  out += "export ASPIRE_CLI_TELEMETRY_OPTOUT=true\n";
  for (const [name, value] of Object.entries(forward)) {
    out += value !== undefined ? `export ${name}=${squote(value)}\n` : `unset ${name}\n`;
  }
  return out;
}

export const FORWARD_ENV_NAMES = ["GH_TOKEN", "GITHUB_TOKEN", "LINEAR_API_KEY", "FACTORY_STACK_ID"];

export function extraForwardNames(extra: string | undefined): string[] {
  return (extra ?? "")
    .split(/[\s,]+/)
    .filter(s => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s));
}

export type SpawnOptions = {
  session: string;
  repoRoot: string;
  agentCommand: string;
  model: string;
  ticketId: string;
  ticketUrl: string;
  implementPrompt: string;
  evidenceDir: string;
  env: Record<string, string | undefined>;
};

export type SpawnResult =
  | { status: "started"; log: string }
  | { status: "exists" }
  | { status: "error"; message: string };

export async function spawnRun(exec: ExecFn, opts: SpawnOptions): Promise<SpawnResult> {
  if (!/^[A-Za-z0-9_-]+$/.test(opts.ticketId)) {
    return { status: "error", message: `invalid ticket id: ${opts.ticketId}` };
  }
  if (opts.ticketUrl.includes("'") || !opts.ticketUrl.startsWith("http")) {
    return { status: "error", message: "invalid ticket url" };
  }
  if (await hasSession(exec, opts.session)) return { status: "exists" };

  const logDir = path.join(opts.evidenceDir, "logs");
  const log = path.join(logDir, `${opts.session}.log`);
  if (log.includes("'")) return { status: "error", message: "evidence dir holds a single quote" };
  await mkdir(logDir, { recursive: true });

  const envFile = path.join(tmpdir(), `${opts.session}.env.${randomBytes(4).toString("hex")}`);
  if (envFile.includes("'")) return { status: "error", message: "TMPDIR holds a single quote" };

  const forward: Record<string, string | undefined> = {};
  for (const name of FORWARD_ENV_NAMES) forward[name] = opts.env[name];
  for (const name of extraForwardNames(opts.env.FACTORY_FORWARD_ENV)) {
    if (!(name in forward)) forward[name] = opts.env[name];
  }
  forward.FACTORY_STACK_ID = opts.ticketId;
  await writeFile(envFile, buildEnvFileContents(opts.evidenceDir, forward), { mode: 0o600 });

  const command = buildRunCommand(
    envFile,
    opts.agentCommand,
    opts.model,
    `${opts.implementPrompt} ${opts.ticketUrl}`,
  );
  const created = await exec("tmux", [
    "new-session",
    "-d",
    "-s",
    opts.session,
    "-c",
    opts.repoRoot,
    command,
  ]);
  if (created.code !== 0) {
    return { status: "error", message: created.stderr.trim() || `tmux exited ${created.code}` };
  }
  await exec("tmux", ["pipe-pane", "-t", opts.session, "-o", `cat >> ${squote(log)}`]);
  return { status: "started", log };
}
