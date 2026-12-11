// Offline backtest: replays the practice dataset through the SAME decision
// core as main.ts (Bot in strategy.ts) and prints final BTC, worst drawdown
// and score, so the strategy can be tuned offline.
//
// The kit's dataset holds each asset's own USD (USDC) candles; the graded
// feed quotes them in BTC. This tool merges: for every step where BTC and the
// asset both have a candle, the BTC-quoted open/close is
//   floor(asset_usd * 10^12 / btc_usd)     (pBTC per whole unit)
// with the asset's USD values as given. This mirrors the recorded series'
// definition (asset USD open/close over BTC's USD open/close); the exact
// rounding the house engine uses is not published, so the merge is an
// ASUMSI for tuning only -- the graded entry never sees this file.
//
// Usage: node backtest.ts <kit-dir> [params-json]

import fs from 'node:fs';
import zlib from 'node:zlib';
import { Bot, DEFAULT_PARAMS, type StrategyParams, type Decision } from './strategy.ts';

const SCALE = 1_000_000_000_000n;
const START = 1_000_000_000_000n;

interface RawCandle { t: number; o: string; c: string; }

function loadSeries(kit: string, asset: string): Map<number, RawCandle> {
  const raw = zlib.gunzipSync(fs.readFileSync(`${kit}/dataset/candles/${asset}.ndjson.gz`)).toString();
  const m = new Map<number, RawCandle>();
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    const c = JSON.parse(line) as RawCandle;
    m.set(c.t, c);
  }
  return m;
}

function toLine(asset: string, t: number, a: RawCandle, b: RawCandle): string {
  const open = ((BigInt(a.o) * SCALE) / BigInt(b.o)).toString();
  const close = ((BigInt(a.c) * SCALE) / BigInt(b.c)).toString();
  return JSON.stringify({ asset, t, open, high: close, low: open, close, volume: '0' });
}

interface Result {
  finalBtc: bigint;
  worstDrawdownPpm: bigint;
  score: bigint;
  trades: number;
  steps: number;
}

function run(kit: string, params: StrategyParams): Result {
  const btc = loadSeries(kit, 'BTC');
  const assets = ['ETH', 'SOL', 'RAY'].map((a) => ({ asset: a, series: loadSeries(kit, a) }));
  const steps = [...btc.keys()].sort((x, y) => x - y);

  const bot = new Bot(params);
  const curve: bigint[] = [START];
  for (const t of steps) {
    const b = btc.get(t)!;
    for (const { asset, series } of assets) {
      const a = series.get(t);
      if (a === undefined) continue;
      bot.decide(toLine(asset, t, a, b));
    }
    curve.push(bot.ledger.equity());
  }
  const finalBtc = bot.ledger.finalize();
  curve.push(finalBtc);

  // peak_t over e_0..e_t; w = argmin e_t/peak_t; score = F * e_w / peak_w
  let peak = curve[0];
  let worstPpm = 0n;
  let wE = curve[0];
  let wP = curve[0];
  for (const e of curve) {
    if (e > peak) peak = e;
    const d = ((peak - e) * 1_000_000n) / peak;
    if (d > worstPpm) worstPpm = d;
    // e/peak minimal <=> e*otherPeak <= otherE*peak; track by comparing ratios
    if (e * wP < wE * peak) {
      wE = e;
      wP = peak;
    }
  }
  const score = (finalBtc * wE) / wP;
  return { finalBtc, worstDrawdownPpm: worstPpm, score, trades: bot.ledger.trades, steps: steps.length };
}

function main(): void {
  const kit = process.argv[2];
  if (!kit) {
    console.error('usage: node backtest.ts <kit-dir> [params-json]');
    process.exit(2);
  }
  let params = DEFAULT_PARAMS;
  if (process.argv[3]) params = { ...DEFAULT_PARAMS, ...(JSON.parse(process.argv[3]) as Partial<StrategyParams>) };
  const r = run(kit, params);
  console.log(JSON.stringify({
    params,
    final_pbtc: r.finalBtc.toString(),
    worst_drawdown_ppm: r.worstDrawdownPpm.toString(),
    score_pbtc: r.score.toString(),
    trades: r.trades,
    steps: r.steps,
  }));
}

main();
