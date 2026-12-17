import assert from "node:assert/strict";
import test from "node:test";
import { repoFromRemoteUrl } from "../src/config.ts";
import { parseIssueList } from "../src/gh.ts";
import { deriveTicketId, detectPhase, detectState, findPrNumber, sortTickets, videoDecided, waveRank } from "../src/tick.ts";
import { buildEnvFileContents, buildRunCommand, parseDisplayFields, squote } from "../src/tmux.ts";
import { checkVersion, compareVersions, parseVersion } from "../src/version.ts";
import type { SessionInfo, TicketLite } from "../src/types.ts";

function info(overrides: Partial<SessionInfo> = {}): SessionInfo {
  const now = Date.now();
  return {
    name: "implement-factory-X",
    createdEpochMs: now - 10 * 60_000,
    activityEpochMs: now - 1 * 60_000,
    paneDead: false,
    paneCommand: "claude",
    ...overrides,
  };
}

test("squote wraps a value in literal single quotes", () => {
  assert.equal(squote("plain"), "'plain'");
  assert.equal(squote("it's"), "'it'\\''s'");
});

test("buildRunCommand quotes every part", () => {
  const cmd = buildRunCommand("/tmp/x.env", "claude", "sonnet", "/implement-factory https://github.com/o/r/issues/1");
  assert.equal(
    cmd,
    ". '/tmp/x.env'; rm -f '/tmp/x.env'; exec 'claude' --model 'sonnet' --dangerously-skip-permissions '/implement-factory https://github.com/o/r/issues/1'",
  );
});

test("buildEnvFileContents exports what is set and unsets what is not", () => {
  const out = buildEnvFileContents("/evidence", { GH_TOKEN: "abc", FACTORY_STACK_ID: "T-1", GITHUB_TOKEN: undefined });
  assert.match(out, /export FACTORY_EVIDENCE_DIR='\/evidence'\n/);
  assert.match(out, /export ASPIRE_CLI_TELEMETRY_OPTOUT=true\n/);
  assert.match(out, /export GH_TOKEN='abc'\n/);
  assert.match(out, /export FACTORY_STACK_ID='T-1'\n/);
  assert.match(out, /unset GITHUB_TOKEN\n/);
});

test("parseDisplayFields reads tmux's four fields and refuses garbage", () => {
  const ok = parseDisplayFields("1700000000 1700000060 0 claude");
  assert.ok(ok);
  assert.equal(ok?.paneDead, false);
  assert.equal(ok?.paneCommand, "claude");
  assert.equal(parseDisplayFields("garbage"), null);
  assert.equal(parseDisplayFields("1 2 3"), null);
});

test("parseVersion reads the skill frontmatter", () => {
  assert.equal(parseVersion("---\nname: start-factory\nmetadata:\n  version: 0.5.2\n---"), "0.5.2");
  assert.equal(parseVersion("no version here"), null);
});

test("compareVersions orders numerically", () => {
  assert.equal(compareVersions("0.5.2", "0.5.2"), 0);
  assert.ok(compareVersions("0.5.2", "0.6.0") < 0);
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
});

test("checkVersion maps the four statuses", async () => {
  const pin = "0.5.2";
  const text = (v: string) => `---\nmetadata:\n  version: ${v}\n---\n`;
  assert.equal((await checkVersion(pin, async () => text("0.5.2"))).status, "current");
  assert.equal((await checkVersion(pin, async () => text("0.6.0"))).status, "update_available");
  assert.equal((await checkVersion("0.6.0", async () => text("0.5.2"))).status, "local_newer");
  assert.equal((await checkVersion(pin, async () => { throw new Error("down"); })).status, "unavailable");
});

test("parseIssueList reads gh's JSON shapes", () => {
  const out = parseIssueList(
    JSON.stringify([
      {
        number: 84,
        title: "INTRA-5 T-14: The name step",
        assignees: [{ login: "andie-monterro" }],
        labels: [{ name: "ready-for-agent" }, { name: "wave-2" }],
        createdAt: "2026-12-15T14:20:07Z",
      },
    ]),
  );
  assert.equal(out.length, 1);
  assert.deepEqual(out[0]?.assignees, ["andie-monterro"]);
  assert.deepEqual(out[0]?.labels, ["ready-for-agent", "wave-2"]);
  assert.equal(parseIssueList("not json").length, 0);
});

test("findPrNumber takes the last PR link for this repo only", () => {
  const screen = "see https://github.com/o/r/pull/12 then https://github.com/o/r/pull/13 done";
  assert.equal(findPrNumber(screen, "o/r"), 13);
  assert.equal(findPrNumber("https://github.com/other/repo/pull/99", "o/r"), null);
});

test("videoDecided accepts made or decided-against", () => {
  assert.ok(videoDecided("No walkthrough video: the ticket changes no screen. Decision recorded here."));
  assert.ok(videoDecided("Walkthrough video: https://example.com/v.mp4"));
  assert.equal(videoDecided("All checks green."), false);
});

test("deriveTicketId follows the session-name convention", () => {
  assert.equal(deriveTicketId("INTRA-5 T-14: The name step starts from the address", "84"), "INTRA-5-T-14");
  assert.equal(deriveTicketId("weird title / drops chars", "84"), "84");
});

test("waveRank and sortTickets order lowest wave first, then age", () => {
  const waves = ["wave-1", "wave-2", "wave-3"];
  assert.equal(waveRank(["wave-2"], waves), 1);
  assert.equal(waveRank([], waves), 3);
  const t = (number: number, createdAt: string, labels: string[]): TicketLite => ({
    number,
    title: `T-${number}`,
    assignees: [],
    labels,
    createdAt,
  });
  const sorted = sortTickets(
    [t(3, "2026-01-03", ["wave-2"]), t(1, "2026-01-01", ["wave-1"]), t(4, "2026-01-01", []), t(2, "2026-01-02", ["wave-2"])],
    waves,
  );
  assert.deepEqual(sorted.map(x => x.number), [1, 2, 3, 4]);
});

test("detectPhase picks the last phase marker on the screen", () => {
  assert.equal(detectPhase("building worktree\nrunning playwright round 1"), "playwright");
  assert.equal(detectPhase("nothing recognizable"), "unknown");
  assert.equal(detectPhase("opened https://github.com/o/r/pull/9"), "pull request");
});

test("detectState classifies ended, needs-you, idle and working", () => {
  const now = Date.now();
  const ended = detectState(info({ paneDead: true }), "boom", now);
  assert.match(ended.state, /^ended/);
  const needsYou = detectState(
    info({ activityEpochMs: now - 30 * 60_000 }),
    "Do you want to proceed?\n❯ 1. Yes",
    now,
  );
  assert.equal(needsYou.state, "needs you");
  assert.ok(needsYou.quote?.includes("Yes"));
  const idle = detectState(info({ activityEpochMs: now - 30 * 60_000 }), "all quiet", now);
  assert.match(idle.state, /^idle 3[0-9] min$/);
  const working = detectState(info({ activityEpochMs: now - 60_000 }), "tool call running", now);
  assert.equal(working.state, "working");
});

test("repoFromRemoteUrl parses ssh and https remotes", () => {
  assert.equal(repoFromRemoteUrl("git@github.com:o/r.git"), "o/r");
  assert.equal(repoFromRemoteUrl("https://github.com/o/r.git"), "o/r");
  assert.equal(repoFromRemoteUrl("https://gitlab.com/o/r.git"), null);
});
