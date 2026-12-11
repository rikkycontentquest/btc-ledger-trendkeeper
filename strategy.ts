// Decision core for the BTC Ledger bot. Shared by main.ts (the graded entry)
// and backtest.ts (offline tuning) so both replay the exact same logic.
//
// Everything is exact integers (BigInt): BTC in pBTC (10^-12), prices in pBTC
// per whole unit, quantities in 10^-12 units of the asset. The ledger below is
// a faithful mirror of the house btc-ledger/v1 engine rules.

export const STEP_MS = 15 * 60_000;
const SCALE = 1_000_000_000_000n; // 10^12: pBTC per BTC, and 1e-12 asset units
const FEE_NUM = 9970n; // 0.3% fee: keep 99.70%
const FEE_DEN = 10000n;
const START_BTC = 1_000_000_000_000n;

export const HOLD: Decision = { action: 'hold' };

export type Decision = { action: 'hold' } | { action: 'buy'; pct: number } | { action: 'sell'; pct: number };

export interface StrategyParams {
  fastN: number;       // fast EMA length (in lines of one asset)
  slowN: number;       // slow EMA length
  bandPpm: number;     // hysteresis band around ratio 1.0, parts per million
  stopPpm: number;     // exit stop: close below entry open by this many ppm
  buyPct: number;      // percent of holdings per buy (20..100)
  cooldown: number;    // lines of one asset to wait after a fill before re-ordering
  trendFilter: boolean; // require the deciding candle to close in the trend's direction
}

export const DEFAULT_PARAMS: StrategyParams = {
  fastN: 3,
  slowN: 16,
  bandPpm: 6_000,
  stopPpm: 25_000,
  buyPct: 50,
  cooldown: 3,
  trendFilter: true,
};

/** One parsed candle line; prices are exact BigInt. */
export interface Candle {
  asset: string;
  t: number;
  open: bigint;
  close: bigint;
}

/** Parse one input line into a Candle, or null when it is not a valid line. */
export function parseLine(line: string): Candle | null {
  let c: unknown;
  try {
    c = JSON.parse(line);
  } catch {
    return null;
  }
  if (c === null || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  const { asset, t, open, close } = o;
  if (typeof asset !== 'string' || asset.length === 0) return null;
  if (!Number.isSafeInteger(t) || t <= 0) return null;
  if (typeof open !== 'string' || typeof close !== 'string') return null;
  if (!/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return null;
  return { asset, t, open: BigInt(open), close: BigInt(close) };
}

function value(q: bigint, p: bigint): bigint {
  return (q * p) / SCALE;
}

/** fee-adjusted BTC amount: floor(x * 0.9970) */
function afterFee(x: bigint): bigint {
  return (x * FEE_NUM) / FEE_DEN;
}

interface PendingOrder {
  side: 'buy' | 'sell';
  t: number;          // t of the line the order was decided on
  spend: bigint;      // buy: floor(E * pct / 100) at decision time
  amount: bigint;     // sell: units to sell (>= position means whole position)
}

/** The exact ledger mirror: balances, positions, pending orders, fills. */
export class Ledger {
  btc = START_BTC;
  readonly qty = new Map<string, bigint>();
  readonly latestClose = new Map<string, bigint>();
  private readonly pending = new Map<string, PendingOrder>();
  trades = 0;
  filled = 0; // filled orders of the bot's own (the min-trades bar)

  /** Total holdings E: BTC balance plus positions at latest closes, no fee. */
  equity(): bigint {
    let e = this.btc;
    for (const [a, q] of this.qty) {
      const p = this.latestClose.get(a);
      if (p !== undefined) e += value(q, p);
    }
    return e;
  }

  position(asset: string): bigint {
    return this.qty.get(asset) ?? 0n;
  }

  /** BTC still free after the spend of buys waiting to fill. */
  freeBtc(): bigint {
    let free = this.btc;
    for (const p of this.pending.values()) if (p.side === 'buy') free -= p.spend;
    return free;
  }

  /**
   * Advance the mirror to a new line of `asset` at time `t`: fill that asset's
   * pending order at this line's open when this is the very next step, drop it
   * otherwise (no candle next step, or last step). Returns what happened.
   */
  advance(asset: string, t: number, open: bigint, close: bigint): 'filled-buy' | 'filled-sell' | 'dropped' | null {
    let result: 'filled-buy' | 'filled-sell' | 'dropped' | null = null;
    const p = this.pending.get(asset);
    if (p !== undefined) {
      this.pending.delete(asset);
      if (t === p.t + STEP_MS) {
        if (p.side === 'buy') {
          const units = (afterFee(p.spend) * SCALE) / open;
          if (units > 0n) {
            this.btc -= p.spend;
            this.qty.set(asset, (this.qty.get(asset) ?? 0n) + units);
            this.trades++;
            this.filled++;
            result = 'filled-buy';
          }
        } else {
          const held = this.qty.get(asset) ?? 0n;
          const sold = p.amount >= held ? held : p.amount;
          if (sold > 0n) {
            const proceeds = afterFee(value(sold, open));
            this.btc += proceeds;
            const left = held - sold;
            if (left === 0n) this.qty.delete(asset);
            else this.qty.set(asset, left);
            this.trades++;
            this.filled++;
            result = 'filled-sell';
          }
        }
      } else {
        result = 'dropped';
      }
    }
    this.latestClose.set(asset, close);
    return result;
  }

  /** Queue a buy order (spend computed here, at decision time). */
  queueBuy(asset: string, t: number, pct: number, e: bigint): boolean {
    const spend = (e * BigInt(pct)) / 100n;
    if (spend === 0n) return false;
    if (spend > this.freeBtc()) return false;
    this.pending.set(asset, { side: 'buy', t, spend, amount: 0n });
    return true;
  }

  /** Queue a sell order (amount computed here, at decision time). */
  queueSell(asset: string, t: number, pct: number, e: bigint): boolean {
    const close = this.latestClose.get(asset);
    if (close === undefined) return false;
    const wanted = (afterFee((e * BigInt(pct)) / 100n) * SCALE) / close;
    const held = this.qty.get(asset) ?? 0n;
    if (wanted === 0n || held === 0n) return false;
    const amount = wanted >= held ? held : wanted;
    this.pending.set(asset, { side: 'sell', t, spend: 0n, amount });
    return true;
  }

  /** End of the window: sell every position at its latest close, fee included. */
  finalize(): bigint {
    let f = this.btc;
    for (const [a, q] of this.qty) {
      const p = this.latestClose.get(a);
      if (p !== undefined) f += afterFee(value(q, p));
    }
    return f;
  }
}

/** EMA with alpha = 2/(N+1), kept in exact BigInt (truncating). */
class Ema {
  value: bigint | null = null;
  readonly n: number;
  constructor(n: number) {
    this.n = n;
  }
  update(close: bigint): bigint {
    const alphaNum = 2n;
    const alphaDen = BigInt(this.n) + 1n;
    if (this.value === null) this.value = close;
    else this.value = (close * alphaNum + this.value * (alphaDen - alphaNum)) / alphaDen;
    return this.value;
  }
}

/** Per-asset trend state and the signal built on it. */
class AssetState {
  fast: Ema;
  slow: Ema;
  cooldown = 0;         // lines to wait before this asset may order again
  entryOpen: bigint = 0n; // open the position filled at (stop reference)
  lastT = 0;
  constructor(p: StrategyParams) {
    this.fast = new Ema(p.fastN);
    this.slow = new Ema(p.slowN);
  }
}

export class Strategy {
  private readonly states = new Map<string, AssetState>();
  readonly p: StrategyParams;
  constructor(p: StrategyParams) {
    this.p = p;
  }

  private state(asset: string): AssetState {
    let s = this.states.get(asset);
    if (s === undefined) this.states.set(asset, (s = new AssetState(this.p)));
    return s;
  }

  /**
   * Signal for one line, after the ledger advance: 1 = want long, -1 = want
   * flat. EMA ratio with a hysteresis band; a stop on entry drawdown; a
   * per-asset cooldown against fee churn.
   */
  signal(a: Candle, filled: 'filled-buy' | 'filled-sell' | 'dropped' | null): 1 | -1 | 0 {
    const s = this.state(a.asset);
    if (s.lastT !== 0 && a.t !== s.lastT + STEP_MS) s.cooldown = 0; // gap: no order could have filled
    s.lastT = a.t;
    const f = s.fast.update(a.close);
    const sl = s.slow.update(a.close);
    if (filled === 'filled-buy') s.entryOpen = a.open;
    if (filled === 'filled-sell') s.entryOpen = 0n;
    if (s.cooldown > 0) {
      s.cooldown--;
      return 0;
    }
    const held = s.entryOpen !== 0n;
    if (held) {
      // stop first, then trend flip
      if (a.close * 1_000_000n < s.entryOpen * (1_000_000n - BigInt(this.p.stopPpm))) {
        s.cooldown = this.p.cooldown;
        return -1;
      }
      if (f * 1_000_000n <= sl * (1_000_000n - BigInt(this.p.bandPpm))) {
        s.cooldown = this.p.cooldown;
        return -1;
      }
      return 1;
    }
    const up = f * 1_000_000n >= sl * (1_000_000n + BigInt(this.p.bandPpm));
    if (!up) return -1; // not a candidate: stay flat (no order either way)
    if (this.p.trendFilter && a.close <= a.open) return -1;
    s.cooldown = this.p.cooldown;
    return 1;
  }
}

/** The whole bot: exact ledger mirror + strategy, one decide() per line. */
export class Bot {
  readonly ledger = new Ledger();
  private readonly strategy: Strategy;
  constructor(params: StrategyParams = DEFAULT_PARAMS) {
    this.strategy = new Strategy(params);
  }

  decide(line: string): Decision {
    const a = parseLine(line);
    if (a === null) return HOLD;
    const fill = this.ledger.advance(a.asset, a.t, a.open, a.close);
    const e = this.ledger.equity();
    const sig = this.strategy.signal(a, fill);
    const held = this.ledger.position(a.asset) > 0n;
    if (sig === 1 && !held) {
      if (this.ledger.queueBuy(a.asset, a.t, this.pBuy(), e)) {
        return { action: 'buy', pct: this.pBuy() };
      }
      return HOLD;
    }
    if (sig === -1 && held) {
      if (this.ledger.queueSell(a.asset, a.t, 100, e)) {
        return { action: 'sell', pct: 100 };
      }
      return HOLD;
    }
    return HOLD;
  }

  private pBuy(): number {
    const pct = this.strategy.p.buyPct;
    return Math.max(20, Math.min(100, Math.round(pct)));
  }
}
