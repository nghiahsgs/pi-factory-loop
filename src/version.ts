import type { Gate } from "./types.ts";

/**
 * The upstream start-factory skill this loop ports. The gate compares its
 * published version against the pinned one: an update stops new runs (runs
 * already in progress keep going), an outage must not block the work.
 */
export const START_FACTORY_SKILL_URL =
  "https://raw.githubusercontent.com/nghiahsgs/skills/main/start-factory/SKILL.md";

export function parseVersion(skillMarkdown: string): string | null {
  const m = skillMarkdown.match(/^[ \t]*version:[ \t]*"?([A-Za-z0-9._-]+)"?[ \t]*$/m);
  return m ? m[1] : null;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(p => Number.parseInt(p, 10) || 0);
  const pb = b.split(".").map(p => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function defaultFetchText(url: string): Promise<string> {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  });
}

export async function checkVersion(
  pin: string,
  fetchText: (url: string) => Promise<string>,
): Promise<Gate> {
  try {
    const remote = parseVersion(await fetchText(START_FACTORY_SKILL_URL));
    if (!remote) return { status: "unavailable", local: pin, remote: null };
    const d = compareVersions(pin, remote);
    return {
      status: d > 0 ? "local_newer" : d < 0 ? "update_available" : "current",
      local: pin,
      remote,
    };
  } catch {
    return { status: "unavailable", local: pin, remote: null };
  }
}
