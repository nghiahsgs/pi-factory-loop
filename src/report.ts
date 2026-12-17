import type { TickReport } from "./tick.ts";
import type { SessionSummary } from "./types.ts";

function fmtDuration(min: number): string {
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}m`;
}

export function formatSessionLine(s: SessionSummary): string {
  const quote = s.quote ? ` — "${s.quote}"` : "";
  return `${s.ticketId} · ${fmtDuration(s.runningForMin)} · ${s.phase} · ${s.state}${quote} · ${s.attach}`;
}

export function formatReport(r: TickReport): string {
  const lines: string[] = [];
  const gate =
    r.gate.status === "current"
      ? `current (pin ${r.gate.local} = upstream ${r.gate.remote})`
      : r.gate.status === "skipped"
        ? `skipped (pin ${r.gate.local})`
        : r.gate.status === "unavailable"
          ? "unavailable — continuing"
          : r.gate.status === "local_newer"
            ? `pin ${r.gate.local} newer than upstream ${r.gate.remote}`
            : `UPDATE AVAILABLE: upstream ${r.gate.remote} > pin ${r.gate.local} — no new runs`;
  lines.push(`factory tick · gate: ${gate}`);
  for (const c of r.cleaned) lines.push(`cleaned: ${c.session} — ${c.reason}`);
  if (r.started.length > 0) {
    for (const s of r.started) lines.push(`started: ${s.ticketId} (#${s.issue}) → ${s.session}`);
  } else {
    lines.push(
      `started: none (${r.slots} free slot${r.slots === 1 ? "" : "s"} over ${r.working.length} working run${r.working.length === 1 ? "" : "s"}${r.gate.status === "update_available" ? "; gate blocks starts" : ""})`,
    );
  }
  if (r.nextInLine) lines.push(`next in line: #${r.nextInLine.issue} ${r.nextInLine.title}`);
  if (r.skipped.length > 0) {
    lines.push(`skipped: ${r.skipped.map(s => `${s.ticketId} (${s.reason})`).join("; ")}`);
  }
  lines.push(`working: ${r.working.length}`);
  for (const w of r.working) lines.push(`  ${formatSessionLine(w)}`);
  if (r.staleClaims.length > 0) {
    lines.push(
      `stale claims (assigned, no session): ${r.staleClaims.map(c => `#${c.issue} ${(c.title.split(":")[0] ?? c.title).trim()}`).join(", ")}`,
    );
  }
  if (r.blocked > 0) lines.push(`not eligible (open blockers): ${r.blocked}`);
  for (const e of r.errors) lines.push(`error: ${e}`);
  return lines.join("\n");
}
