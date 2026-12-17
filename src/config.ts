import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ExecFn } from "./types.ts";

export type FactoryConfig = {
  /** GitHub repository the factory works on, as "owner/name". */
  repo: string;
  /** Label marking a ticket as ready for an agent. */
  readyLabel: string;
  /** Wave labels, lowest priority first; unlabelled tickets sort last. */
  waves: string[];
  /** Model flag handed to the run's agent command. */
  model: string;
  /** The agent binary a run executes inside tmux. */
  agentCommand: string;
  /** Most runs at once. */
  maxRuns: number;
  /** Minutes between scheduled ticks. */
  intervalMinutes: number;
  /** tmux session name prefix. */
  sessionPrefix: string;
  /** The slash prompt a run is started with. */
  implementPrompt: string;
  /** Evidence root: run logs and per-ticket stacks live under here. */
  evidenceDir: string;
  /** Compare the upstream start-factory skill version against pinVersion each tick. */
  versionGate: boolean;
  /** The upstream skill version this loop was ported from. */
  pinVersion: string;
  /** Ask before every kill/claim/spawn (default: AFK, like the skill). */
  confirmWrites: boolean;
  /** Read-only tick: no kills, no claims, no spawns. */
  dryRun: boolean;
  /** gh issue list --limit. */
  ghLimit: number;
};

export const DEFAULT_PIN_VERSION = "0.5.2";

function str(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

function arr(value: unknown): string[] | null {
  return Array.isArray(value) && value.length > 0 && value.every(v => typeof v === "string")
    ? (value as string[])
    : null;
}

export function repoFromRemoteUrl(url: string): string | null {
  const ssh = url.match(/^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?$/);
  const https = url.match(/^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/);
  return ssh?.[1] ?? https?.[1] ?? null;
}

export async function resolveRepo(exec: ExecFn, cwd: string): Promise<string | null> {
  try {
    const res = await exec("git", ["remote", "get-url", "origin"], { cwd, timeout: 5_000 });
    if (res.code !== 0) return null;
    return repoFromRemoteUrl(res.stdout.trim());
  } catch {
    return null;
  }
}

export async function loadConfig(
  cwd: string,
  exec: ExecFn,
  overrides: Partial<FactoryConfig> = {},
): Promise<FactoryConfig> {
  let file: Record<string, unknown> = {};
  try {
    file = JSON.parse(await readFile(path.join(cwd, "factory.json"), "utf8")) as Record<string, unknown>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
  }
  const configured = overrides.repo ?? str(file.repo, "");
  const resolved = configured !== "" ? configured : await resolveRepo(exec, cwd);
  if (!resolved) {
    throw new Error(
      'factory: no repository — set "repo" in factory.json or run inside a GitHub checkout',
    );
  }
  return {
    repo: resolved,
    readyLabel: str(overrides.readyLabel ?? file.readyLabel, "ready-for-agent"),
    waves: arr(overrides.waves ?? file.waves) ?? ["wave-1", "wave-2", "wave-3"],
    model: str(overrides.model ?? file.model, "sonnet"),
    agentCommand: str(overrides.agentCommand ?? file.agentCommand, "claude"),
    maxRuns: num(overrides.maxRuns ?? file.maxRuns, 3),
    intervalMinutes: num(overrides.intervalMinutes ?? file.intervalMinutes, 10),
    sessionPrefix: str(overrides.sessionPrefix ?? file.sessionPrefix, "implement-factory-"),
    implementPrompt: str(overrides.implementPrompt ?? file.implementPrompt, "/implement-factory"),
    evidenceDir: str(
      overrides.evidenceDir ?? file.evidenceDir,
      path.join(os.homedir(), "Desktop", "factory"),
    ),
    versionGate: bool(overrides.versionGate ?? file.versionGate, true),
    pinVersion: str(overrides.pinVersion ?? file.pinVersion, DEFAULT_PIN_VERSION),
    confirmWrites: bool(overrides.confirmWrites ?? file.confirmWrites, false),
    dryRun: bool(overrides.dryRun ?? file.dryRun, false),
    ghLimit: num(overrides.ghLimit ?? file.ghLimit, 200),
  };
}
