import type { Schemas } from "@/api/client";

type Script = Schemas["SetupScript"];

/** Match pasted commands to the setup scripts this computer may run. One per line, or joined
 *  with && or ;. A leading "cd <folder>" is dropped: the scripts always run in the project. */
export function matchCommands(text: string, scripts: Script[]): { keys: Script["key"][]; unknown: string[] } {
  const keys: Script["key"][] = [];
  const unknown: string[] = [];
  const parts = text.split(/\r?\n|&&|;/).map((p) => p.trim().replace(/^\$\s+/, "")).filter(Boolean);
  for (const p of parts) {
    if (/^cd\s+[\w~/.-]+$/.test(p)) continue;
    const name = p.replace(/^(bash|sh)\s+/, "").replace(/^\.\//, "");
    const hit = scripts.find((s) => s.command.replace(/^\.\//, "") === name);
    if (!hit) unknown.push(p);
    else if (!keys.includes(hit.key)) keys.push(hit.key);
  }
  return { keys, unknown: [...new Set(unknown)] };
}
