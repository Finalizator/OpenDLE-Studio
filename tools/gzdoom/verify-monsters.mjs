import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readTrace } from './trace.mjs';

const root = resolve(import.meta.dirname, '../..');
const cast = ['ZombieMan', 'ShotgunGuy', 'ChaingunGuy', 'WolfensteinSS', 'DoomImp', 'Demon', 'Spectre',
  'Cacodemon', 'LostSoul', 'HellKnight', 'BaronOfHell', 'Arachnotron', 'Revenant', 'Fatso',
  'Archvile', 'SpiderMastermind', 'Cyberdemon', 'PainElemental'];
const requested = process.argv.slice(2);
for (const name of requested) if (!cast.includes(name)) throw new Error(`Unknown monster: ${name}`);
const scenarios = (requested.length ? requested : cast).flatMap(name => [
  { name: `parity-${name.toLowerCase()}`, map: 'MAP01', angle: 90, spawnDistance: 480, spawnActor: name },
  { name: `arena-${name.toLowerCase()}`, map: 'MAP07', angle: 0, spawnDistance: 320, spawnActor: name,
    playerStart: { x: -480, y: -208 }, playerHealth: 5000, tics: 520 },
]);
if (!requested.length) for (const name of ['actor-shotgun-infighting', 'actor-cyberdemon-infighting',
  'player-walk-monsters', 'player-run']) {
  const entry = JSON.parse(readFileSync(join(import.meta.dirname, `scenarios/${name}.json`), 'utf8'));
  scenarios.push({ ...entry, soloMonsters: Boolean(entry.spawnActor), ...(!entry.spawnActor ? { watch: 'ZombieMan' } : {}) });
}
const directory = mkdtempSync(join(tmpdir(), 'opendle-monsters-'));
let failed = 0;
try {
  for (const entry of scenarios) {
    const scenario = { iwad: 'Projects/Doom2.wad', skill: 3, tics: 260, action: 'aim', face: true,
      spawnFloor: true, soloMonsters: true, traceChildren: entry.spawnActor === 'PainElemental', ...entry };
    const path = join(directory, `${scenario.name}.json`);
    writeFileSync(path, JSON.stringify(scenario));
    const result = spawnSync(process.execPath, ['tools/gzdoom/diff.mjs', path], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '', SDL_VIDEODRIVER: 'offscreen' },
    });
    if (result.error) throw result.error;
    const details = result.stdout.split('\n').filter(line => /divergence|worst delta|^actor /.test(line));
    let activeCombat = true;
    if (result.status === 0 && scenario.playerHealth) {
      const trace = readTrace(join(root, 'logs/gzdoom', `${scenario.name}.trace`));
      activeCombat = trace.samples.some(sample => sample.tag === 'player' && sample.health < scenario.playerHealth) ||
        trace.samples.some(sample => sample.tag === 'second' && sample.health < trace.samples.find(first => first.tag === 'second').health);
      if (!activeCombat) details.push('FAILED: no damage observed; this does not verify combat');
    }
    const passed = result.status === 0 && activeCombat;
    if (!passed) failed++;
    console.log(`${passed ? 'PASS' : 'FAIL'} ${scenario.name}: ${details.join(' | ') || result.stderr.slice(-1000)}`);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log(`${scenarios.length - failed}/${scenarios.length} monster scenarios passed`);
process.exitCode = failed ? 1 : 0;
