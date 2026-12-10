// Checks docs/areas/*.md: word budget, rule-id uniqueness and prefix, anchors, relative links.
// usage: node docs/adr-migration/checkspecs.mjs   (from the repo root)
import fs from "fs"; import path from "path";
const dir = "docs/areas"; const files = fs.readdirSync(dir).filter(f => f.endsWith(".md") && f !== "README.md");
const ids = new Map(); let bad = 0;
const anchorsOf = f => new Set([...fs.readFileSync(f, "utf8").matchAll(/<a id="([^"]+)"><\/a>/g)].map(m => m[1]));
for (const f of files) {
  const p = path.join(dir, f), t = fs.readFileSync(p, "utf8");
  const w = t.split(/\s+/).filter(Boolean).length;
  if (w > 4000) { console.log(`OVER BUDGET ${f}: ${w}`); bad++; }
  for (const m of t.matchAll(/<a id="([a-z]+)-(\d+)"><\/a>\*\*([A-Z]+)-(\d+)\*\*/g)) {
    const id = `${m[3]}-${m[4]}`;
    if (m[1].toUpperCase() !== m[3] || m[2] !== m[4]) { console.log(`ANCHOR/ID MISMATCH ${f}: ${m[0]}`); bad++; }
    if (ids.has(id)) { console.log(`DUP ${id} in ${f} and ${ids.get(id)}`); bad++; } else ids.set(id, f);
  }
  for (const m of t.matchAll(/\]\(([^)#\s]+)?(#[^)\s]+)?\)/g)) {
    const target = m[1] ? path.normalize(path.join(dir, m[1])) : p;
    if (/^https?:/.test(m[1] || "")) continue;
    if (!fs.existsSync(target)) { console.log(`BROKEN LINK ${f}: ${m[0]}`); bad++; continue; }
    if (m[2] && target.endsWith(".md") && !anchorsOf(target).has(m[2].slice(1))) { console.log(`BROKEN ANCHOR ${f}: ${m[0]}`); bad++; }
  }
  console.log(`${f}: ${w} words`);
}
console.log(bad ? `${bad} problem(s)` : "specs ok");
process.exit(bad ? 1 : 0);
