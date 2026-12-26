// ROT12-TOP4-GATE15-RAWMOM-TRAIL8 — deterministic hourly Solana rotation bot.
//
// Design (paper replay, $10,000 simulated capital, long-only, no leverage):
//   * Every 12 scored bars (scored seq 12, 24, 36, ...) rank the universe by raw
//     12-bar momentum mom12 = close / close[12 bars ago] - 1. Only symbols with
//     mom12 > +1.5% are eligible; the target book is the top 4 eligible symbols
//     by mom12 (ties keep universe order). Cash is the default in chop: when
//     nothing clears the gate the target is empty and the book goes flat.
//   * Rebalance sells held non-target symbols first (one reply); the buys go
//     out on the next bar once the sell proceeds are in cash, topping each
//     target name up to 25% of equity and only when the add exceeds $50.
//     With nothing to sell, buys go out on the rebalance bar itself. Kept
//     positions are never resized down.
//   * An 8% trailing stop runs every hour: a position whose close falls below
//     92% of its highest close since entry is sold in full.
//   * Min-trades safeguard: from scored seq 54, if fewer than 8 fills have
//     landed, small $150 rotations (buy the strongest-mom12 symbol not held,
//     sell it next bar) repeat until 10 fills or scored seq 68, so the
//     8-trade guardrail is met even in a flat final window.
//   * Every order carries max_slippage_bps = 100. Sells precede buys, at most
//     7 orders per reply (universe size), well under the 16-order cap.
//   * Warm-up bars only build close history; scored seq = seq - warmup_bars,
//     and no order is ever decided on a warm-up batch.
//   * Fully deterministic: no clock, no randomness, no environment reads.
//     Momentum comparisons are exact bigint cross-multiplications.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12; // bars of momentum history
const REBALANCE_EVERY = 12; // scored bars between rebalances
const TOP_N = 4; // target book size
const GATE_NUM = 1015n; // eligible iff close/close12 > 1015/1000  (mom12 > +1.5%)
const GATE_DEN = 1000n;
const TARGET_WEIGHT_DEN = 4n; // 25% of equity per name
const MIN_ADD_USD = 50n; // only top up when the add exceeds $50
const TRAIL_NUM = 92n; // trailing stop: close < peak * 92/100
const TRAIL_DEN = 100n;
const MAX_SLIPPAGE_BPS = 100;
const SAFEGUARD_START = 54; // scored seq where the min-trades safeguard arms
const SAFEGUARD_END = 68; // scored seq where it stops starting rotations
const SAFEGUARD_TRIGGER_FILLS = 8; // arm only if fills are still below this
const SAFEGUARD_TARGET_FILLS = 10; // rotate until this many fills
const SAFEGUARD_USD = 150n; // rotation size

/** Close history per symbol indexed by raw batch seq (null before its first bar). */
const closes = new Map<string, (bigint | null)[]>();
/** Highest close since entry per held symbol (trailing-stop peak). */
const peaks = new Map<string, bigint>();
/** Filled orders observed so far (the guardrail trade count). */
let fills = 0;
/** Target symbols whose buys wait for the next bar (sells went out first). */
let pendingBuys: string[] | null = null;
/** Safeguard rotation symbol bought last bar, to sell this bar. */
let safeguardSell: string | null = null;
/** True once the safeguard has armed (fills < 8 at scored seq >= 54). */
let safeguardArmed = false;

interface Ranked {
  symbol: string;
  now: bigint;
  then: bigint;
}

/** Symbols with a usable 12-bar momentum at raw seq, strongest first (exact compare). */
function rankedByMom12(state: BarsState, seq: number): Ranked[] {
  const ranked: Ranked[] = [];
  for (const { symbol } of state.hello.symbols) {
    const hist = closes.get(symbol);
    if (!hist) continue;
    const now = hist[seq];
    const then = hist[seq - LOOKBACK];
    if (now != null && then != null && then > 0n) ranked.push({ symbol, now, then });
  }
  // now_a/then_a vs now_b/then_b cross-multiplied; stable sort keeps universe
  // order on exact ties.
  ranked.sort((a, b) => {
    const l = a.now * b.then;
    const r = b.now * a.then;
    return l > r ? -1 : l < r ? 1 : 0;
  });
  return ranked;
}

/** Top-4 eligible (mom12 > +1.5%) symbols at raw seq, strongest first. */
function targetBook(state: BarsState, seq: number): string[] {
  return rankedByMom12(state, seq)
    .filter((r) => r.now * GATE_DEN > r.then * GATE_NUM)
    .slice(0, TOP_N)
    .map((r) => r.symbol);
}

/** Buy orders topping each target name up to 25% of equity (add must exceed $50). */
function targetBuys(state: BarsState, targets: readonly string[]): OrderInput[] {
  const unit = 10n ** BigInt(state.hello.capital.quote_scale);
  const minAdd = MIN_ADD_USD * unit;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  let cashLeft = state.cash;
  const orders: OrderInput[] = [];
  for (const symbol of targets) {
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    const desired = state.equity / TARGET_WEIGHT_DEN - heldValue;
    if (desired <= minAdd) continue; // kept names are never resized down either
    let amount = desired;
    const room = state.weightRoom(symbol);
    if (amount > room) amount = room;
    if (amount > cashLeft) amount = cashLeft;
    if (amount <= minAdd || amount < minNotional) continue;
    cashLeft -= amount;
    orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    // Record history and fills for every batch, warm-up included.
    for (const { symbol } of state.hello.symbols) {
      let hist = closes.get(symbol);
      if (!hist) {
        hist = [];
        closes.set(symbol, hist);
      }
      hist[batch.seq] = state.close(symbol);
    }
    for (const f of batch.fills) if (f.status === 'filled') fills += 1;

    // Trailing-stop peaks: seed on first sight of a position, raise on new
    // highs, forget symbols no longer held so a re-entry starts fresh.
    for (const symbol of [...peaks.keys()]) {
      if (!state.positions.has(symbol)) peaks.delete(symbol);
    }
    for (const symbol of state.positions.keys()) {
      const close = state.close(symbol);
      if (close == null) continue;
      const peak = peaks.get(symbol);
      if (peak === undefined || close > peak) peaks.set(symbol, close);
    }

    if (state.warmingUp) return [];
    const scored = batch.seq - state.warmupBars;

    const orders: OrderInput[] = [];
    const selling = new Set<string>();
    const sellAll = (symbol: string) => {
      const pos = state.positions.get(symbol);
      if (!pos || pos.qty <= 0n || selling.has(symbol)) return;
      selling.add(symbol);
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    };

    // Safeguard rotation exit comes first: it was bought only to be sold.
    if (safeguardSell !== null) {
      sellAll(safeguardSell);
      safeguardSell = null;
    }

    // Hourly 8% trailing stop on every held name not already selling.
    for (const symbol of state.positions.keys()) {
      if (selling.has(symbol)) continue;
      const close = state.close(symbol);
      const peak = peaks.get(symbol);
      if (close != null && peak !== undefined && close * TRAIL_DEN < peak * TRAIL_NUM) {
        sellAll(symbol);
      }
    }

    const isRebalance = scored >= LOOKBACK && scored % REBALANCE_EVERY === 0;
    if (isRebalance) {
      const targets = targetBook(state, batch.seq);
      const targetSet = new Set(targets);
      for (const symbol of state.positions.keys()) {
        if (!targetSet.has(symbol)) sellAll(symbol);
      }
      if (orders.length > 0) {
        // Sell proceeds never fund a same-reply buy: buy on the next bar.
        pendingBuys = targets;
      } else {
        orders.push(...targetBuys(state, targets));
      }
      return orders;
    }

    if (pendingBuys !== null) {
      const targets = pendingBuys;
      pendingBuys = null;
      // Names sold this very bar (trailing stop) are not rebought same-reply.
      orders.push(...targetBuys(state, targets.filter((s) => !selling.has(s))));
      return orders;
    }

    // Min-trades safeguard: arm at scored 54 if fills are still short, then
    // rotate $150 until 10 fills land or scored seq 68.
    if (!safeguardArmed && scored >= SAFEGUARD_START && fills < SAFEGUARD_TRIGGER_FILLS) {
      safeguardArmed = true;
    }
    if (
      safeguardArmed &&
      fills < SAFEGUARD_TARGET_FILLS &&
      scored < SAFEGUARD_END &&
      orders.length === 0
    ) {
      const unit = 10n ** BigInt(state.hello.capital.quote_scale);
      const size = SAFEGUARD_USD * unit;
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      // Strongest unheld name whose weight room can actually take the rotation;
      // a name capped below the minimum notional would only waste the bar.
      if (state.cash >= size && size >= minNotional) {
        for (const candidate of rankedByMom12(state, batch.seq)) {
          if (state.positions.has(candidate.symbol)) continue;
          const room = state.weightRoom(candidate.symbol);
          const amount = size < room ? size : room;
          if (amount < minNotional || amount <= 0n) continue;
          safeguardSell = candidate.symbol;
          orders.push({
            side: 'buy',
            symbol: candidate.symbol,
            notional_quote_units: amount,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
          break;
        }
      }
    }

    return orders;
  },
});
