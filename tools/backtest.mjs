// Runner for the offline backtest:
//   node tools/backtest.mjs <kit-dir> ['{"fastN":6,...}']
// Spawns backtest.ts (the SAME decision core as main.ts) and prints its JSON
// result, so the strategy can be tuned on the practice dataset.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));
const kit = process.argv[2];
if (!kit) {
  console.error('usage: node tools/backtest.mjs <kit-dir> [params-json]');
  process.exit(2);
}
const args = [`${here}backtest.ts`, kit, ...(process.argv[3] ? [process.argv[3]] : [])];
const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
process.stdout.write(r.stdout);
if (r.stderr) process.stderr.write(r.stderr);
process.exit(r.status ?? 1);
