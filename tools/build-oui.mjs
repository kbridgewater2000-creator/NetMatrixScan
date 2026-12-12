// Builds public/oui.txt, a compact IEEE vendor table, from the oui-data package.
// Each line is "<vendor>\t<prefix><prefix>...".
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const data = createRequire(import.meta.url)('oui-data');
const tidy = (s) =>
  s.split('\n')[0]
    .replace(/[,.]?\s+(co|corp|corporation|inc|incorporated|ltd|limited|llc|gmbh|ag|s\.?a|b\.?v|company|technologies|technology|international|electronics|communications|systems)\b\.?,?/gi, ' ')
    .replace(/\s*\(.*?\)/g, ' ').replace(/[\s,.]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 32);
const groups = new Map();
for (const [prefix, raw] of Object.entries(data)) {
  if (!/^[0-9A-F]{6}$/i.test(prefix)) continue;
  const name = tidy(raw) || raw.split('\n')[0].slice(0, 32);
  if (!groups.has(name)) groups.set(name, []);
  groups.get(name).push(prefix.toUpperCase());
}
const out = [...groups].map(([name, p]) => `${name}\t${p.join('')}`).join('\n');
writeFileSync(new URL('../public/oui.txt', import.meta.url), out);
console.log(`${groups.size} vendors, ${(out.length / 1024).toFixed(0)} KB`);
