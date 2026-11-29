// BtcRace "Skyfall Scalper" — a two-part bot for the BTC scalp race on 1-minute bars.
//
// The dev window is nearly a random walk at the 1-minute scale (1-min return std
// ~5.7 bps) while a full round trip costs ~33 bps in fee, slippage and impact, so
// a fast signal that trades every bar bleeds itself to death, and a slow signal
// that only trades on a real trend makes too few trades for the race guardrail
// (>= 20 trades per 240-bar race window). This bot therefore splits the job:
//
//   CORE (the money): a slow 120-bar momentum trend. When the 120-bar return
//   clears +60 bps it builds a $1,000 long in $100 slices, one slice per bar,
//   and rides it until the 120-bar return falls under -20 bps, 200 bars pass, or
//   the price trails 100 bps off its peak. In a flat market it stays flat, so it
//   never pays to fight the chop. The single big move in the dev window (the
//   late rally) is what pays for everything else.
//
//   FILLER (the count): when the core is idle at its target, a $100 position
//   oscillates on the 3-bar micro return (buy over +2 bps, sell under -2 bps),
//   with at least 3 bars between its trades and a backstop that forces a trade
//   if 16 bars pass without one. That guarantees the trade count even in a dead
//   window, at a known bleed of roughly $0.18 per $100 round trip, while the
//   micro trigger gives it a small momentum edge instead of pure noise trading.
//
// Everything is deterministic: closes are kept as bigints, returns are computed
// in fixed-point milli-basis-points (integer arithmetic only), there is no clock,
// no randomness and no environment read. The same bars always give the same
// orders. Orders decided on a warm-up batch are withheld (the replay rejects
// them) while the closes from those batches still seed the indicators.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** One basis point is 1,000 milli-bps in the fixed-point returns below. */
const MILLI = 10_000_000n;
/** 120-bar momentum: enter long over +60 bps, exit under -20 bps. */
const CORE_K = 120;
const CORE_ENTRY_MILLI = 60_000n;
const CORE_EXIT_MILLI = -20_000n;
/** Long at most 200 bars; exit on a 100 bps trail off the peak. */
const CORE_HOLD = 200;
const TRAIL_MILLI = 100_000n;
/** Micro trigger: 3-bar return over +/-2 bps. */
const FILL_K = 3;
const FILL_MILLI = 2_000n;
/** Filler pacing: at least 3 bars between filler trades, a forced trade if 16 bars pass. */
const COOLDOWN = 3;
const PACE = 16;
/** Every trade moves $100 (the minimum notional). */
const SLICE_USDC = 100_000_000n;
/** Full position: $1,000. */
const FULL_USDC = 1_000_000_000n;
const MAX_SLIPPAGE_BPS = 100;

interface Core {
  mode: 'flat' | 'long';
  sinceEntry: number;
  peak: bigint;
}

const closes: bigint[] = [];
let core: Core = { mode: 'flat', sinceEntry: 0, peak: 0n };
let lastTrade = -1_000_000_000;
let fillLong = false;

let symbol = 'CBBTC';
let priceScale = 5;
let qtyScale = 8;
let quoteScale = 6;
let minNotional = SLICE_USDC;

/** Fixed-point return of the close `k` bars back, in milli-bps (1 bp = 1,000). Null until `k` closes exist. */
function retMilli(i: number, k: number): bigint | null {
  if (i < k) return null;
  const now = closes[i];
  const then = closes[i - k];
  return ((now - then) * MILLI) / then;
}

/** Quantity of the symbol worth `amount` quote units at `price`. */
function qtyFor(amount: bigint, price: bigint): bigint {
  return (amount * 10n ** BigInt(qtyScale + priceScale)) / (price * 10n ** BigInt(quoteScale));
}

await runBars({
  onHello(state: BarsState) {
    const s = state.hello.symbols[0];
    if (s !== undefined) {
      symbol = s.symbol;
      priceScale = s.price_scale;
      qtyScale = s.qty_scale;
    }
    quoteScale = state.hello.capital.quote_scale;
    minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  },

  onBatch(state: BarsState) {
    const close = state.close(symbol);
    if (close === null) return [];
    closes.push(close);
    const i = closes.length - 1;
    if (state.warmingUp) return [];

    const r120 = retMilli(i, CORE_K);
    const r3 = retMilli(i, FILL_K);
    const pos = state.positions.get(symbol);
    const qty = pos?.qty ?? 0n;
    const posVal = state.value(symbol, qty, close);
    const cash = state.cash;

    // ---- core state machine (120-bar momentum) ----
    // During warm-up-free starts the first 120 bars have no r120 yet; the core
    // target is flat then and the filler below still trades, so the count
    // accrues from the first bars.
    let coreTarget = 0n;
    if (r120 !== null) {
      if (core.mode === 'flat') {
        if (r120 > CORE_ENTRY_MILLI) {
          core = { mode: 'long', sinceEntry: 0, peak: close };
        }
      } else {
        core.sinceEntry += 1;
        if (close > core.peak) core.peak = close;
        const trailHit = ((core.peak - close) * MILLI) / core.peak >= TRAIL_MILLI;
        if (r120 < CORE_EXIT_MILLI || core.sinceEntry >= CORE_HOLD || trailHit) {
          core = { mode: 'flat', sinceEntry: 0, peak: 0n };
        }
      }
      coreTarget = core.mode === 'long' ? FULL_USDC : 0n;
    }

    // ---- move toward the core target in $100 slices ----
    if (posVal < coreTarget) {
      if ((r3 !== null && r3 > FILL_MILLI) || i - lastTrade >= PACE) {
        const amt = [SLICE_USDC, coreTarget - posVal, cash].reduce((a, b) => (a < b ? a : b));
        if (amt >= minNotional) {
          lastTrade = i;
          const order: BuyInput = { side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS };
          return [order];
        }
      }
      return [];
    }
    if (posVal > coreTarget) {
      if ((r3 !== null && r3 < -FILL_MILLI) || i - lastTrade >= PACE) {
        const over = posVal - coreTarget;
        if (over <= 0n) return [];
        if (over < minNotional) {
          // Too small to sell in part: empty only a small position (a sell
          // that empties is exempt from the minimum), otherwise wait.
          if (posVal < (minNotional * 3n) / 2n) {
            lastTrade = i;
            const order: SellInput = { side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
            return [order];
          }
          return [];
        }
        const amtVal = over < SLICE_USDC ? over : SLICE_USDC;
        if (posVal - amtVal < minNotional && posVal - amtVal > 0n) {
          lastTrade = i;
          const order: SellInput = { side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
          return [order];
        }
        // The fill prices at the next bar's open, which can sit below this
        // close; sizing the quantity for 1% more than the target notional
        // keeps the fill itself above the minimum notional.
        const sellQty = (qtyFor(amtVal, close) * 101n) / 100n;
        if (sellQty <= 0n) return [];
        lastTrade = i;
        const order: SellInput = { side: 'sell', symbol, qty: sellQty >= qty ? qty : sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
      return [];
    }

    // ---- at the core target: the $100 filler oscillation ----
    if (i - lastTrade < COOLDOWN) return [];
    const fire = i - lastTrade >= PACE;
    if (!fillLong) {
      if ((r3 !== null && r3 > FILL_MILLI) || fire) {
        if (cash >= minNotional && posVal + SLICE_USDC <= FULL_USDC) {
          fillLong = true;
          lastTrade = i;
          const order: BuyInput = { side: 'buy', symbol, notional_quote_units: SLICE_USDC, max_slippage_bps: MAX_SLIPPAGE_BPS };
          return [order];
        }
      }
      return [];
    }
    if ((r3 !== null && r3 < -FILL_MILLI) || fire) {
      if (posVal > 0n) {
        fillLong = false;
        lastTrade = i;
        const order: SellInput = { side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [order];
      }
      fillLong = false;
    }
    return [];
  },
});
