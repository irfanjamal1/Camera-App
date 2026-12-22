// Run the test suite:  npm test            (everything)
//                      npm test -- t8 t9   (only these files)
// Each file runs on its own; screenshots and captures land in test/out/.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const TEST = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(TEST, 'out');
fs.mkdirSync(OUT, { recursive: true });
const all = ['unit.test', 'motion.test', 'smoke', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'];
const pick = process.argv.slice(2).map((a) => a.replace(/\.mjs$/, ''));
const files = pick.length ? all.filter((f) => pick.includes(f)) : all;
let failed = 0;
for (const f of files) {
  const r = spawnSync('node', [path.join(TEST, f + '.mjs')], { cwd: OUT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lines = ((r.stdout || '') + (r.stderr || '')).split('\n');
  const fails = lines.filter((l) => /^\s*FAIL\b/.test(l));
  const last = lines.filter((l) => l.trim()).pop() || '';
  if (r.status !== 0) failed++;
  console.log((r.status === 0 ? 'ok   ' : 'FAIL ') + f.padEnd(12) + last.trim());
  for (const l of fails) console.log('       ' + l.trim());
}
console.log(failed ? `\n${failed} file(s) failed` : '\nall passed');
process.exit(failed ? 1 : 0);
