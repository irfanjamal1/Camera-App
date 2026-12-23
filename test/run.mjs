// Run the test suite:  npm test            (everything)
//                      npm test -- t8 t9   (only these files)
// Two files run at a time, each with a server of its own (TEST_PORT and the port after it), where the computer has the cores
// for it. t9 builds the app anew, so it comes first and by itself. The HEAVY ones never run beside each other. Some checks
// measure time: a file that fails beside another one gets a second try by itself, and that one counts. Screenshots and
// captures land in test/out/, no two files use the same name.
import { execFile, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const TEST = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(TEST, 'out');
const PORT = Number(process.env.TEST_PORT || 8765); // the second file takes the next one
const LIMIT = 15; // minutes for one file; after that it hangs (t9 stops itself before: it has to put the app back)
fs.mkdirSync(OUT, { recursive: true });
const all = ['unit.test', 'motion.test', 'smoke', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12', 't13', 't14', 't15', 't16', 't17', 't18', 't19', 't20', 't21', 't22'];
// 12 megapixel photos and Enhance: a page takes up to 3 GB. Two of these used up all memory of a computer with 20 GB, page file
// included, and os.freemem() does not show that coming.
const HEAVY = ['t7', 't11', 't13', 't14', 't15', 't21'];
const pick = process.argv.slice(2).map((a) => a.replace(/\.mjs$/, ''));
const unknown = pick.filter((f) => !all.includes(f));
if (unknown.length) {
  console.error('Not part of npm test: ' + unknown.join(' ') + '\nThere are: ' + all.join(' '));
  process.exit(2);
}
const files = pick.length ? all.filter((f) => pick.includes(f)) : all;
const running = new Set();
const again = [];
let failed = 0;

/** In a terminal the last line says what is running. */
const print = (text = '') => {
  if (process.stdout.isTTY) process.stdout.write('\r\x1b[K' + (text && text + '\n') + [...running].map((r) => r.f).join(' ') + (running.size ? ' ...' : ''));
  else if (text) console.log(text);
};

async function run(f, port) {
  const me = { f, beside: running.size > 0 };
  for (const other of running) other.beside = true;
  running.add(me);
  print();
  const child = spawn('node', [path.join(TEST, f + '.mjs')], { cwd: OUT, env: { ...process.env, TEST_PORT: port }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', late = '';
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (text) => (out += text));
  const limit = setTimeout(() => {
    late = 'stopped after ' + LIMIT + ' minutes. Its last line: ';
    if (process.platform === 'win32') execFile('taskkill', ['/pid', child.pid, '/t', '/f'], (e) => e && child.kill()); // with its browser and server; or at least the file itself
    else child.kill('SIGKILL');
  }, LIMIT * 60000);
  const code = await new Promise((r) => child.on('close', r));
  clearTimeout(limit);
  running.delete(me);
  const lines = out.split('\n').map((l) => l.trim()).filter((l) => l && !/^(at |Node\.js v)/.test(l));
  const notes = lines.filter((l) => /^(FAIL|skipped)\b/.test(l));
  if (code !== 0 && !notes.some((l) => l.startsWith('FAIL'))) notes.push(...lines.slice(-6, -1)); // it broke off: what led to the last line
  const retry = code !== 0 && me.beside;
  if (retry) again.push(f);
  else if (code !== 0) failed++;
  print([(code === 0 ? 'ok' : retry ? 'again' : 'FAIL').padEnd(6) + f.padEnd(12) + late + (lines.at(-1) || ''), ...notes.map((l) => '       ' + l)].join('\n'));
}

if (files.includes('t9')) await run('t9', PORT);
const heavy = files.filter((f) => HEAVY.includes(f)); // the first lane begins with these, the second one never takes any
const light = files.filter((f) => f !== 't9' && !HEAVY.includes(f));
await Promise.all((os.cpus().length < 4 ? [0] : [0, 1]).map(async (lane) => {
  while (light.length || (!lane && heavy.length)) {
    if (lane && os.freemem() < 2e9) await new Promise((r) => setTimeout(r, 3000));
    else await run((!lane && heavy.shift()) || light.shift(), PORT + lane);
  }
}));
for (const f of again) await run(f, PORT);
console.log(failed ? `\n${failed} file(s) failed` : '\nall passed');
process.exit(failed ? 1 : 0);
