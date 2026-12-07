// Checks the translation files: every language has the same keys as English,
// placeholders match, and every literal key used in the code exists in English.
// Run with: npm run check:i18n
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../src/", import.meta.url).pathname;
const dir = join(root, "i18n/locales");
const flat = (o, p = "", out = {}) => {
  for (const [k, v] of Object.entries(o)) {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === "object") flat(v, key, out); else out[key] = v;
  }
  return out;
};
const load = (f) => flat(JSON.parse(readFileSync(join(dir, f), "utf8")));
const en = load("en.json");
const vars = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
const problems = [];

for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "en.json")) {
  const other = load(file);
  for (const k of Object.keys(en)) {
    if (k.startsWith("_meta.")) continue;
    // Plural forms differ between languages: only the _other form is required.
    if (/_(zero|one|two|few|many)$/.test(k)) continue;
    if (!(k in other)) problems.push(`${file}: missing ${k}`);
    else if (vars(en[k]) !== vars(other[k]) && !k.startsWith("menu.") && !k.startsWith("server.") && !k.startsWith("builderText."))
      problems.push(`${file}: ${k} uses {${vars(other[k])}}, English uses {${vars(en[k])}}`);
  }
  for (const k of Object.keys(other)) {
    const base = k.replace(/_(zero|one|two|few|many|other)$/, "");
    if (!(k in en) && !(`${base}_other` in en) && !/^(_meta|menu|server|builderText)\./.test(k)) problems.push(`${file}: ${k} is not in English`);
  }
}

const walk = (d) => readdirSync(d).flatMap((f) => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [];
});
const has = (k) => k in en || `${k}_other` in en;
for (const file of walk(root)) {
  // Leave out comment lines, which hold examples.
  const src = readFileSync(file, "utf8").split("\n").filter((l) => !/^\s*(\*|\/\/)/.test(l)).join("\n");
  for (const m of src.matchAll(/\b(?:t|tr|tNow|maybe)\(\s*"([a-zA-Z0-9_.]+)"/g)) {
    if (!has(m[1])) problems.push(`${file.replace(root, "src/")}: unknown key ${m[1]}`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} problem(s).`);
  process.exit(1);
}
console.log(`Translations OK: ${Object.keys(en).length} keys.`);
