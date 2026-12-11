// Smoke test: run `node main.ts` on tools/sample.ndjson and assert the entry
// answers exactly one decision line per input line, every answer is a valid
// decision JSON, and it exits 0.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const input = readFileSync(`${root}tools/sample.ndjson`, 'utf8');
const inputLines = input.split('\n').filter((l) => l.length > 0);

const r = spawnSync(process.execPath, [`${root}main.ts`], {
  input,
  encoding: 'utf8',
  timeout: 20_000,
});

if (r.error) throw r.error;
if (r.status !== 0) throw new Error(`exit code ${r.status}, stderr: ${r.stderr.slice(0, 500)}`);

const outLines = r.stdout.split('\n').filter((l) => l.length > 0);
if (outLines.length !== inputLines.length) {
  throw new Error(`expected ${inputLines.length} decision lines, got ${outLines.length}`);
}
for (let i = 0; i < outLines.length; i++) {
  const d = JSON.parse(outLines[i]);
  const ok =
    d.action === 'hold' ||
    ((d.action === 'buy' || d.action === 'sell') && Number.isInteger(d.pct) && d.pct >= 20 && d.pct <= 100);
  if (!ok) throw new Error(`line ${i + 1} is not a valid decision: ${outLines[i]}`);
}
if (r.stderr.length > 0) throw new Error(`stderr not empty: ${r.stderr.slice(0, 200)}`);

console.log(`smoke PASS: ${inputLines.length} lines in, ${outLines.length} decisions out, exit 0, stderr clean`);
console.log(outLines.join('\n'));
