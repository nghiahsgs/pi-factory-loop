import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "./config.ts";
import { formatReport } from "./report.ts";
import { runTick } from "./tick.ts";
import type { ExecFn, TickDeps } from "./types.ts";

const WIDGET_ID = "factory-loop";

/**
 * The code-factory loop as pi commands.
 *
 *   /factory tick            one tick now
 *   /factory dry             one read-only tick (no kills, claims or spawns)
 *   /factory start [m] [n]   tick now, then every m minutes, at most n runs
 *   /factory stop            clear the schedule
 *   /factory status          show the last tick's report
 *
 * One tick scans the tracker for ready tickets, kills finished runs (PR open
 * and the video decision recorded — never a still-working run), then claims
 * and spawns up to the run limit, lowest wave first.
 */
export default function factoryLoop(pi: ExtensionAPI) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;
  let lastReport = "";
  let ui: ExtensionUIContext | null = null;

  const exec: ExecFn = (command, args, options) => pi.exec(command, args, options);
  const deps: TickDeps = { exec };

  async function tick(
    cwd: string,
    notify: ExtensionUIContext["notify"],
    overrides: Parameters<typeof loadConfig>[2] = {},
  ): Promise<void> {
    if (ticking) {
      notify("factory: a tick is already running", "warning");
      return;
    }
    ticking = true;
    try {
      const config = await loadConfig(cwd, exec, overrides);
      const report = await runTick(deps, config, cwd);
      lastReport = formatReport(report);
      notify(lastReport, report.errors.length > 0 ? "warning" : "info");
      ui?.setWidget(WIDGET_ID, [
        `factory: ${report.working.length} working · ${report.slots} free · gate ${report.gate.status} · ticked ${new Date().toLocaleTimeString()}`,
      ]);
    } catch (e) {
      notify(`factory: tick failed — ${e instanceof Error ? e.message : String(e)}`, "error");
    } finally {
      ticking = false;
    }
  }

  pi.registerCommand("factory", {
    description:
      "Code-factory loop: scan ready tickets, claim and spawn runs, clean up finished ones",
    getArgumentCompletions: (prefix: string) => {
      const subs = ["tick", "start", "stop", "status", "dry"].filter(s => s.startsWith(prefix));
      return subs.length > 0 ? subs.map(value => ({ value, label: value })) : null;
    },
    handler: async (args, ctx) => {
      ui = ctx.ui;
      const parts = args.trim().split(/\s+/).filter(Boolean);
      const sub = parts[0] ?? "tick";
      const cwd = ctx.cwd ?? process.cwd();
      switch (sub) {
        case "tick":
          await tick(cwd, ctx.ui.notify);
          break;
        case "dry":
          await tick(cwd, ctx.ui.notify, { dryRun: true });
          break;
        case "start": {
          const minutes = Number(parts[1]);
          const maxRuns = Number(parts[2]);
          const config = await loadConfig(cwd, exec, {
            intervalMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : undefined,
            maxRuns: Number.isFinite(maxRuns) && maxRuns > 0 ? maxRuns : undefined,
          });
          if (timer) clearInterval(timer);
          timer = setInterval(() => {
            if (ui) void tick(cwd, ui.notify);
          }, config.intervalMinutes * 60_000);
          await tick(cwd, ctx.ui.notify);
          ctx.ui.notify(
            `factory: scheduled every ${config.intervalMinutes} min, limit ${config.maxRuns} runs — /factory stop ends it (this session only)`,
            "info",
          );
          break;
        }
        case "stop":
          if (timer) {
            clearInterval(timer);
            timer = null;
            ui?.setWidget(WIDGET_ID, undefined);
            ctx.ui.notify("factory: schedule stopped", "info");
          } else {
            ctx.ui.notify("factory: nothing scheduled", "info");
          }
          break;
        case "status":
          ctx.ui.notify(lastReport || "factory: no tick yet — run /factory tick", "info");
          break;
        default:
          ctx.ui.notify(
            "factory: usage /factory tick | start [minutes] [maxRuns] | stop | status | dry",
            "warning",
          );
      }
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    ui = ctx.ui;
  });

  pi.on("session_shutdown", async () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  });
}
