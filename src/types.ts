/** Shared types. Core modules never import the pi host — they take an ExecFn. */

export type ExecResult = {
  stdout: string;
  stderr: string;
  code: number;
  killed: boolean;
  truncated?: boolean;
};

export type ExecOptions = { cwd?: string; timeout?: number };

export type ExecFn = (
  command: string,
  args: string[],
  options?: ExecOptions,
) => Promise<ExecResult>;

export type TickDeps = {
  exec: ExecFn;
  /** Fetch a URL's text; defaults to global fetch. Injectable for tests. */
  fetchText?: (url: string) => Promise<string>;
  /** Optional human gate for writes (kills, claims, spawns). */
  confirmWrite?: (action: string) => Promise<boolean>;
};

export type TicketLite = {
  number: number;
  title: string;
  assignees: string[];
  labels: string[];
  createdAt: string;
};

export type SessionInfo = {
  name: string;
  createdEpochMs: number;
  activityEpochMs: number;
  paneDead: boolean;
  paneCommand: string;
};

export type SessionSummary = {
  name: string;
  ticketId: string;
  runningForMin: number;
  idleForMin: number;
  phase: string;
  state: string;
  quote?: string;
  attach: string;
};

export type GateStatus =
  | "current"
  | "local_newer"
  | "update_available"
  | "unavailable"
  | "skipped";

export type Gate = { status: GateStatus; local: string; remote: string | null };
