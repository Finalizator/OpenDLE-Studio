// Runs a scenario and reports the memory of the Electron processes it spawns, per process class.
//
//   node tools/automation/memory.mjs tools/automation/run.mjs _real3d --port 3000
//
// Answers `{ peak, samples, series }` where `peak.all` is the largest total PSS in megabytes and
// `series` is the whole run sampled every 250 ms. The peak is the number that matters: a level that
// settles at 1.7 GB after touching 5 GB is one allocation away from being refused by the machine,
// and only this measurement tells the two apart.
import { spawn, execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const known = new Set();
function electronProcesses() {
  let listing = '';
  try { listing = execSync('ps -eo pid=,args=', { encoding: 'utf8', maxBuffer: 8 << 20 }); } catch { return []; }
  const out = [];
  for (const line of listing.split('\n')) {
    const at = line.trim().indexOf(' ');
    if (at < 0) continue;
    const pid = line.trim().slice(0, at), args = line.slice(at).trim();
    if (!args.includes('node_modules/electron/dist/electron')) continue;
    const kind = args.includes('--type=renderer') ? 'renderer'
      : args.includes('--type=gpu-process') ? 'gpu'
        : args.includes('--type=utility') ? 'utility' : 'browser';
    let pss = 0;
    try {
      const match = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+) kB/m);
      pss = match ? Number(match[1]) / 1024 : 0;
    } catch { continue; }
    out.push({ pid, kind, pss });
  }
  return out;
}
for (const process of electronProcesses()) known.add(process.pid);

const child = spawn('node', process.argv.slice(2), { stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', chunk => { output += chunk; });
child.stderr.on('data', chunk => { output += chunk; });
const samples = [];
const timer = setInterval(() => {
  const fresh = electronProcesses().filter(process => !known.has(process.pid));
  if (!fresh.length) return;
  const totals = { renderer: 0, gpu: 0, utility: 0, browser: 0 };
  for (const process of fresh) totals[process.kind] += process.pss;
  samples.push({ at: Date.now(), ...totals, all: fresh.reduce((sum, process) => sum + process.pss, 0) });
}, 250);
child.on('exit', code => {
  clearInterval(timer);
  const first = samples[0]?.at || 0;
  const peak = { all: 0 };
  for (const sample of samples) for (const key of Object.keys(sample)) if (key !== 'at') peak[key] = Math.max(peak[key] || 0, sample[key]);
  console.log(JSON.stringify({ code, peak, samples: samples.length,
    series: samples.map(sample => `${((sample.at - first) / 1000).toFixed(0)}s ${sample.all.toFixed(0)}/r${sample.renderer.toFixed(0)}/g${sample.gpu.toFixed(0)}`) }, null, 1));
  const tail = output.split('\n').filter(line => line.trim()).slice(-12).join('\n').slice(0, 1500);
  if (tail) console.log(tail);
});
