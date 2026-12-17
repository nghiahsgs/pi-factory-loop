/**
 * Read-only smoke test: one dry tick against a real repository.
 * No kills, no claims, no spawns — the report says what a live tick would do.
 *
 *   node --experimental-strip-types scripts/smoke.ts [owner/repo]
 *
 * Without an argument the repo comes from factory.json or the cwd's origin.
 */
import { execFile } from "node:child_process";
import { loadConfig } from "../src/config.ts";
import { formatReport } from "../src/report.ts";
import { runTick } from "../src/tick.ts";
import type { ExecFn } from "../src/types.ts";

const exec: ExecFn = (command, args, options) =>
  new Promise(resolve => {
    execFile(
      command,
      args,
      {
        timeout: options?.timeout ?? 30_000,
        cwd: options?.cwd,
        maxBuffer: 64 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as { code?: unknown }).code === "number"
            ? (err as { code: number }).code
            : err
              ? 1
              : 0;
        resolve({
          stdout: String(stdout),
          stderr: String(stderr),
          code,
          killed: Boolean(err && (err as { killed?: unknown }).killed),
        });
      },
    );
  });

const repoArg = process.argv[2];
const config = await loadConfig(process.cwd(), exec, {
  dryRun: true,
  ...(repoArg ? { repo: repoArg } : {}),
});
const report = await runTick({ exec }, config, process.cwd());
console.log(formatReport(report));
