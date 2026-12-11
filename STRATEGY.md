# Strategy: EMA ratio trend-follow with an exact ledger mirror

The bot trades ETH, SOL and RAY against BTC on 15-minute candles. It follows
each asset's own trend: it goes long when the asset's short EMA has risen
above its long EMA by more than a hysteresis band, and it exits when the trend
flips or the position falls 2.5% below its entry open. It never shorts, never
leverages, and keeps the rest in BTC.

## How the bot decides

For every input line the bot runs two things in order: the exact ledger mirror
(see below) and the signal.

**Signal.** For each asset, two EMAs of the BTC-quoted close, exact BigInt
math with truncation, alpha = 2/(N+1): fast N = 3, slow N = 16. With
`r = fast / slow`:

- Flat and `r >= 1 + 0.006`: queue a buy of 50% of total holdings E
  (computed as of the line being answered, current close included).
- Long and (`r <= 1 - 0.006` or `close < entry_open * 0.975`): queue a sell
  of 100% (the whole position).
- Everything else: hold.

A 3-line per-asset cooldown follows every decision so a whipsaw cannot churn
fees. Any line the bot cannot parse is answered `{"action":"hold"}`, so the
two required runs stay in lockstep whatever comes.

**Why these numbers.** The 0.3% fee is charged on both sides, so a round trip
costs ~0.6%. The 0.6% hysteresis band means a signal is only taken when the
trend has already moved about one round trip's worth; the 3/16 EMA pair on
15-minute candles keeps the position in multi-hour trends while the band keeps
out single-candle noise. Buys are 50% of holdings: big enough that a winner
moves the curve, small enough that three simultaneous positions still leave
half the book in BTC. The 2.5% stop cuts a trend that fails immediately.

## The exact ledger mirror

The bot replays the house engine's ledger on every line, integers only
(BigInt), so its picture of E and affordability is the grader's picture:

- Start 1,000,000,000,000 pBTC. Prices are pBTC per whole unit; quantities
  1e-12 units. `value(q, p) = floor(q * p / 10^12)`.
- `E = BTC balance + sum of value(qty, latestClose)` over positions, no fee,
  as of the line being answered (the current line's close is the latest close
  for its asset). Pending orders do not change E: a waiting buy's BTC is still
  in the balance, a waiting sell's position is still held.
- When a line for an asset arrives, that asset's pending order fills at this
  line's open if this is the very next step (`t + 15 min`); otherwise it is
  dropped (no next candle, or last step).
- Buy fill: `qty = floor(floor(spend * 9970 / 10000) * 10^12 / open)`,
  `BTC -= spend`, where `spend = floor(E * N / 100)` captured at decision
  time. A buy is queued only when `spend <= BTC balance - spend of other
  pending buys`; a fill with `qty = 0` is rejected and takes nothing.
- Sell fill: `amount = floor(floor(E * N / 100) * 10^12 / latestClose)`, or
  the whole position when that is `>=` the position. Proceeds =
  `floor(value(sold, open) * 9970 / 10000)`, `BTC += proceeds`.
- Orders decided on the last step never fill. Fills happen in decision order
  before the next step's first line.
- End: every remaining position is sold at its latest close with the same
  0.3% fee; that balance is the final BTC F.

## Fee math

Every fill and the final sale multiply by `9970/10000` (keep 99.70%): a round
trip costs `1 - 0.997^2 = 0.5991%`. The band is set above half of that so an
average winner pays for the trip.

## Practice backtest

Tuned on the practice dataset only (`dataset/candles/*.ndjson.gz`, 288 steps),
replayed through the same decision core (`tools/backtest.mjs`, grid search in
`tools/grid.mjs`). Prices merged from the kit's USD series as
`floor(asset_usd * 10^12 / btc_usd)` (ASUMSI: the house merge's exact rounding
is not published; this only affects tuning, never the graded entry).

Chosen parameters: `fastN 3, slowN 16, bandPpm 6000, stopPpm 25000, buyPct 50,
cooldown 3, trendFilter true`.

```
final BTC          1,071,871,126,454 pBTC
worst drawdown             20,947 ppm (2.09%)
score              1,049,418,416,338 pBTC
filled trades                    6
```

The parameter surface is flat around the choice (band 5000-7000, stop
12000-25000 and cooldown 1-8 all score within noise), so the tuning is not
balanced on a single spike. Buy 50% beat 20-40% and 60-100% on score; slower
or faster EMA pairs scored lower.

## Limits respected

One decision line per input line, nothing else on stdout, stderr unused,
deterministic (no randomness, no clock, no network), reads nothing but stdin.
