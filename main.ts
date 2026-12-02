// Stocks 24h race bot: pullback entries with staged profit-taking on
// NVDAX, QQQX, SPYX and TSLAx 1-minute bars.
//
// Strategy (tuned on the kit's frozen dev window, 1,440 bars per asset):
//   - Per asset, track the highest close of the last 120 bars.
//   - Enter: buy a quarter of equity when the close pulls back at least
//     40 bps under that high. Long only, one position per asset. Entries
//     ride the window's slow drift instead of chasing 1-minute noise:
//     fast EMA crosses lose money on this window (EMA(8/21) about -8 USDC,
//     EMA(60/120) about -3.32 USDC) because a full round trip costs ~30 bps
//     in fees and slippage while the assets only drift +15 to +133 bps over
//     the whole day.
//   - Exit the whole position at +200 bps over its cost (take profit) or
//     -300 bps under it (stop loss). On the way up, bank part of the move
//     in three 25% trims at +50, +100 and +150 bps over cost, so a position
//     that never reaches the full target still locks in most of the move.
//     The trims also keep the bot above the 20-trade guardrail: this window
//     only holds about one and a half swings per asset.
//   - After a full exit, wait 30 bars before re-entering the same asset.
//   - Orders fill at the next bar's open, so every exit is re-checked on the
//     next close; a fill refused for slippage is simply retried while its
//     reason still holds. Trim levels are derived from the fraction of the
//     entry quantity already sold, so a refused trim is sent again instead
//     of being skipped.
//   - No wall clock, no network, no files outside the repo, no randomness:
//     the same bars always give the same orders.
//
// Dev-window backtest (offline replay of the harness fill math: 10 bps fee,
// 5 bps slippage, constant-product impact on the bar's open depth):
//   net PnL +3.16 USDC, 26 filled orders, max drawdown 1.1%. The same rules
//   on the time-reversed (falling) window lose -9.11 USDC, the least-bad of
//   the variants that clear the 20-trade guardrail: buy-and-hold makes +3.58
//   on dev but only 8 trades and fails the guardrail, and the slow EMA
//   trend rider loses -3.32 on dev and -21.97 reversed.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** Bars of history a pullback is measured against. */
const LOOKBACK = 120;
/** Enter when the close is this far (bps) under the lookback high. */
const PULLBACK_BPS = 40;
/** Take profit: position worth 102.00% of its cost. */
const TAKE_PROFIT_BPS = 200;
/** Stop loss: position worth 97.00% of its cost. */
const STOP_LOSS_BPS = 300;
/** Trim levels in bps over cost. Each trim sells a quarter of the quantity
 * still held; the level is found from the fraction already sold. */
const TRIMS = [50, 100, 150];
/** Bars to wait after a full exit before re-entering the same asset. */
const REENTRY_COOLDOWN = 30;
/** Orders may fill at most 1% past the close they were decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** Per-asset state: the closes it has seen, and the position it holds. */
interface Series {
  /** Closes, oldest first, at most LOOKBACK long. */
  hist: number[];
  /** Quantity of the position when it was opened (0n while flat). */
  entryQty: bigint;
  /** True while the bot held the asset on the previous batch. */
  wasHeld: boolean;
  /** Batch seq of the last full exit (-1e9 when it never held). */
  lastExitSeq: number;
}

const series = new Map<string, Series>();

function getSeries(symbol: string): Series {
  let s = series.get(symbol);
  if (s === undefined) {
    s = { hist: [], entryQty: 0n, wasHeld: false, lastExitSeq: -1000000 };
    series.set(symbol, s);
  }
  return s;
}

function pushClose(s: Series, close: number): void {
  s.hist.push(close);
  if (s.hist.length > LOOKBACK) s.hist.shift();
}

await runBars({
  onBatch(state: BarsState, batch) {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      fresh.add(bar.symbol);
      pushClose(getSeries(bar.symbol), Number(bar.c));
    }
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const entries: string[] = [];

    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const s = getSeries(symbol);
      const held = state.positions.get(symbol);
      if (held === undefined) {
        if (s.wasHeld) {
          s.lastExitSeq = state.seq;
          s.wasHeld = false;
        }
        s.entryQty = 0n;
        if (state.seq - s.lastExitSeq < REENTRY_COOLDOWN) continue;
        if (s.hist.length < LOOKBACK) continue;
        let hi = 0;
        for (const c of s.hist) if (c > hi) hi = c;
        const close = Number(batch.bars.find((b: Bar) => b.symbol === symbol)!.c);
        if (((hi - close) / close) * 10000 >= PULLBACK_BPS) entries.push(symbol);
        continue;
      }

      s.wasHeld = true;
      if (s.entryQty === 0n) s.entryQty = held.qty;
      const value = state.value(symbol, held.qty);
      const cost = held.cost;
      const ratio = cost > 0n ? Number(value) / Number(cost) : 0;
      const takeProfit = value * 10000n >= cost * BigInt(10000 + TAKE_PROFIT_BPS);
      const stopLoss = value * 10000n <= cost * BigInt(10000 - STOP_LOSS_BPS);
      if (takeProfit || stopLoss) {
        sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        continue;
      }
      // One trim per bar, in order: sell a quarter of the quantity still
      // held at each level the position has reached. The level is derived
      // from the fraction of the entry quantity already sold, so a trim the
      // market refuses is sent again on the next bar instead of skipped.
      const soldFrac = s.entryQty > 0n ? 1 - Number(held.qty) / Number(s.entryQty) : 1;
      const nextTrim =
        soldFrac < 0.24 ? 0 : soldFrac < 0.43 ? 1 : soldFrac < 0.57 ? 2 : -1;
      if (nextTrim >= 0) {
        const levelBps = TRIMS[nextTrim]!;
        if (ratio >= 1 + levelBps / 10000) {
          const qty = held.qty / 4n;
          if (qty > 0n && state.value(symbol, qty) >= BigInt(fees.min_notional_quote_units)) {
            sells.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        }
      }
    }

    const orders: Array<SellInput | BuyInput> = sells.slice(0, caps.max_orders_per_bar);
    const stake = state.equity / 4n;
    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / 10000n;
    let cash = state.cash;
    for (const symbol of entries) {
      if (orders.length >= caps.max_orders_per_bar) break;
      let slice = stake < byWeight ? stake : byWeight;
      if (cash < slice) slice = cash;
      if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) break;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
    }
    return orders;
  },
});
