/** Writes public/storefront.json: the template's manifest with the builder section from spec.mjs. */
import { readFileSync, writeFileSync } from "node:fs";
import { builder } from "./spec.mjs";

const path = new URL("../public/storefront.json", import.meta.url);
const manifest = JSON.parse(readFileSync(path, "utf8"));
// Starter layouts get fixed block ids, so a shop that hasn't published yet looks the same each time.
for (const preset of builder.presets) {
  let n = 0;
  const tag = (b) => ({ id: `${preset.key.slice(0, 3)}-${++n}`, ...b });
  const l = preset.layout;
  l.top = (l.top ?? []).map(tag);
  l.bottom = (l.bottom ?? []).map(tag);
  l.pages = l.pages.map((p) => ({ ...p, blocks: p.blocks.map(tag) }));
}
manifest.builder = builder;
writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
console.log(`storefront.json: ${builder.blocks.length} blocks, ${builder.presets.length} starters`);
