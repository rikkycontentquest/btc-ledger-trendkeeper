// Grid search over strategy params, run in-process for speed.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Bot, DEFAULT_PARAMS } from '../strategy.ts';

const kit = process.argv[2];
const SCALE = 1_000_000_000_000n;
const START = 1_000_000_000_000n;

function load(a) {
  const raw = zlib.gunzipSync(fs.readFileSync(`${kit}/dataset/candles/${a}.ndjson.gz`)).toString();
  const m = new Map();
  for (const l of raw.split('\n')) { if (!l.trim()) continue; const c = JSON.parse(l); m.set(c.t, c); }
  return m;
}
const btc = load('BTC');
const series = { ETH: load('ETH'), SOL: load('SOL'), RAY: load('RAY') };
const steps = [...btc.keys()].sort((x, y) => x - y);

function run(params) {
  const bot = new Bot({ ...DEFAULT_PARAMS, ...params });
  const curve = [START];
  for (const t of steps) {
    const b = btc.get(t);
    for (const a of ['ETH', 'SOL', 'RAY']) {
      const c = series[a].get(t);
      if (!c) continue;
      const open = ((BigInt(c.o) * SCALE) / BigInt(b.o)).toString();
      const close = ((BigInt(c.c) * SCALE) / BigInt(b.c)).toString();
      bot.decide(JSON.stringify({ asset: a, t, open, high: close, low: open, close, volume: '0' }));
    }
    curve.push(bot.ledger.equity());
  }
  const F = bot.ledger.finalize();
  curve.push(F);
  let peak = curve[0], worst = 0n, wE = curve[0], wP = curve[0];
  for (const e of curve) {
    if (e > peak) peak = e;
    const d = ((peak - e) * 1_000_000n) / peak;
    if (d > worst) worst = d;
    if (e * wP < wE * peak) { wE = e; wP = peak; }
  }
  return { F, d: worst, score: (F * wE) / wP, trades: bot.ledger.trades };
}

const results = [];
const fasts = [2, 3, 4, 6, 8];
const slows = [8, 12, 16, 24, 32, 48];
const bands = [500, 1000, 1500, 2000, 3000, 4000, 6000];
const stops = [8000, 15000, 25000, 40000];
const buyPcts = [20, 30, 40];
const cooldowns = [0, 2, 4];
for (const fastN of fasts) for (const slowN of slows) {
  if (slowN <= fastN) continue;
  for (const bandPpm of bands) for (const stopPpm of stops) for (const buyPct of buyPcts) for (const cooldown of cooldowns) for (const trendFilter of [true, false]) {
    const p = { fastN, slowN, bandPpm, stopPpm, buyPct, cooldown, trendFilter };
    const r = run(p);
    if (r.trades === 0) continue;
    results.push({ ...p, final: r.F.toString(), d: Number(r.d), score: r.score.toString(), trades: r.trades });
  }
}
results.sort((x, y) => (BigInt(y.score) > BigInt(x.score) ? 1 : -1));
console.log(JSON.stringify(results.slice(0, 25), null, 1));
