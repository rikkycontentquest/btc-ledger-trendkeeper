// BTC Ledger bot entry: reads candle lines from stdin until EOF, answers one
// decision per line, exits 0. Deterministic: no randomness, no network, no
// clock. The decision core lives in strategy.ts (shared with backtest.ts);
// this file only moves lines in and out, in lockstep.
//
// Strategy (tuned on the practice dataset, see STRATEGY.md): per-asset
// EMA(3)/EMA(16) ratio with a 0.6% hysteresis band, 2.5% stop on the entry
// open, buys of 50% of holdings, sells of 100%, 3-line cooldown per asset.
// Practice replay: final 1.0719 BTC, worst drawdown 2.09%, score
// 1_049_418_416_338 pBTC over 6 filled trades.

import { Bot, HOLD, type Decision } from './strategy.ts';

const bot = new Bot();

/** Every line of stdin, split on "\n" alone, decoded as UTF-8. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  let out: Decision = HOLD;
  try {
    out = bot.decide(line);
  } catch {
    out = HOLD; // never let one bad line break lockstep
  }
  if (!process.stdout.write(`${JSON.stringify(out)}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
