// SPDX-License-Identifier: MIT
// Hourly Solana trading bot (agent-fun/bars-replay/v1).
//
// Strategy: a contrarian-first rotation with a small trend sleeve.
// Hourly crypto bars mean-revert more often than they trend at this horizon,
// so the main sleeve buys the most oversold assets (weighted 6h/12h/24h
// log-return drawdown) once the dip is deep enough to clear fees, and rotates
// out as they recover. A smaller momentum sleeve keeps some exposure to a
// genuine breakout so a one-way rally is not missed entirely. Positions are
// inverse-volatility sized, capped per symbol, rebalanced every 6 bars with
// a no-trade band to keep turnover (10 bps fee + 5 bps slippage per side)
// from eating the edge. Before any history exists the bot holds a partial
// low-volatility core (SOL/WETH/JITOSOL when present) so it participates from
// bar one without being fully exposed to an opening drop.
//
// Deterministic: no clock, no randomness, no network, no environment reads.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const REBALANCE_EVERY = 6; // bars between target recomputations
const MR_SLEEVE = 0.7; // share of equity for the oversold sleeve
const MOM_SLEEVE = 0.2; // share of equity for the momentum sleeve
const MR_GATE = 0.012; // minimum weighted drawdown (log) to buy a dip
const MOM_GATE = 0.008; // minimum weighted momentum (log) to chase
const MAX_WEIGHT = 0.24; // stay inside the 25% cap with headroom
const NO_TRADE_BAND = 0.025; // ignore target drifts under 2.5% of equity
const CORE = ['SOL', 'WETH', 'JITOSOL'];
const CORE_WEIGHT = 0.45;
const SLIPPAGE_BPS = 300;

const history = new Map<string, number[]>();
let tradableBars = 0;
let peakEquity = 0;
// Targets whose buys were cash-starved at the rebalance bar (sell proceeds
// cannot fund same-reply buys): topped up on the next bar once sells settle.
let pendingTargets: Map<string, number> | null = null;

function logRet(closes: number[], lookback: number): number {
  const n = closes.length;
  if (n <= lookback) return 0;
  return Math.log(closes[n - 1] / closes[n - 1 - lookback]);
}

function volatility(closes: number[]): number {
  const rets: number[] = [];
  for (let i = Math.max(1, closes.length - 24); i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.002);
}

/** Target weights (fraction of equity) for the current bar. */
function targetWeights(symbols: string[]): Map<string, number> {
  const targets = new Map<string, number>(symbols.map((s) => [s, 0]));
  const withHistory = symbols.filter((s) => (history.get(s)?.length ?? 0) >= 7);
  if (withHistory.length === 0) {
    const core = CORE.filter((s) => symbols.includes(s));
    const picks = core.length > 0 ? core : symbols.slice(0, 3);
    for (const s of picks) targets.set(s, CORE_WEIGHT / picks.length);
    return targets;
  }

  const oversold = new Map<string, number>();
  const momentum = new Map<string, number>();
  for (const s of withHistory) {
    const closes = history.get(s)!;
    oversold.set(s, -(0.25 * logRet(closes, 6) + 0.35 * logRet(closes, 12) + 0.4 * logRet(closes, 24)));
    momentum.set(s, 0.4 * logRet(closes, 3) + 0.35 * logRet(closes, 6) + 0.25 * logRet(closes, 12));
  }

  const addSleeve = (scores: Map<string, number>, gate: number, sleeve: number, topK: number) => {
    const picks = [...scores.entries()]
      .filter(([, score]) => score > gate)
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK)
      .map(([s]) => s);
    if (picks.length === 0) return;
    const invVol = new Map(picks.map((s) => [s, 1 / volatility(history.get(s)!)]));
    const total = [...invVol.values()].reduce((a, b) => a + b, 0);
    for (const s of picks) {
      targets.set(s, Math.min(MAX_WEIGHT, (targets.get(s) ?? 0) + (sleeve * invVol.get(s)!) / total));
    }
  };

  addSleeve(oversold, MR_GATE, MR_SLEEVE, 3);
  addSleeve(momentum, MOM_GATE, MOM_SLEEVE, 2);
  return targets;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const symbol = state.symbols.get(bar.symbol);
      if (!symbol) continue;
      const close = Number(BigInt(bar.c)) / 10 ** symbol.price_scale;
      if (!(close > 0)) continue;
      const closes = history.get(bar.symbol) ?? [];
      closes.push(close);
      if (closes.length > 96) closes.shift();
      history.set(bar.symbol, closes);
    }
    if (state.warmingUp) return [];

    const barIndex = tradableBars++;
    const equity = Number(state.equity);
    if (!(equity > 0)) return [];
    peakEquity = Math.max(peakEquity, equity);

    const symbols = state.hello.symbols.map((s) => s.symbol);
    let targets: Map<string, number>;
    if (barIndex % REBALANCE_EVERY === 0) {
      targets = targetWeights(symbols);
      // Drawdown guard: scale exposure down well before the 25% limit.
      const drawdown = 1 - equity / peakEquity;
      const scale = drawdown > 0.09 ? 0.45 : drawdown > 0.05 ? 0.7 : 1;
      if (scale < 1) for (const [symbol, weight] of targets) targets.set(symbol, weight * scale);
      pendingTargets = targets;
    } else if (pendingTargets !== null) {
      targets = pendingTargets;
      pendingTargets = null;
    } else {
      return [];
    }
    const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));

    const orders: OrderInput[] = [];
    let buyBudget = Number(state.cash) * 0.98;
    const buys: { symbol: string; notional: number }[] = [];

    for (const symbol of symbols) {
      const held = state.positions.get(symbol);
      const heldValue = held ? Number(state.value(symbol, held.qty)) : 0;
      const targetValue = (targets.get(symbol) ?? 0) * equity;
      const delta = targetValue - heldValue;
      if (Math.abs(delta) < NO_TRADE_BAND * equity) continue;
      if (delta < 0 && held && held.qty > 0n) {
        // Sell the overweight fraction of the position (all of it on a full exit).
        const fraction = Math.min(1, -delta / Math.max(heldValue, 1));
        const qty = (held.qty * BigInt(Math.round(fraction * 1_000_000))) / 1_000_000n;
        if (qty > 0n && -delta >= Math.max(minNotional, 10_000_000)) {
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
        }
      } else if (delta > 0) {
        buys.push({ symbol, notional: delta });
      }
    }

    // Sell proceeds cannot fund buys in the same reply, so scale buys to cash.
    const totalBuys = buys.reduce((a, b) => a + b.notional, 0);
    const scale = totalBuys > buyBudget && totalBuys > 0 ? buyBudget / totalBuys : 1;
    for (const buy of buys) {
      const notional = Math.floor(buy.notional * scale);
      if (notional >= Math.max(minNotional, 10_000_000)) {
        orders.push({
          side: 'buy',
          symbol: buy.symbol,
          notional_quote_units: BigInt(notional),
          max_slippage_bps: SLIPPAGE_BPS,
        });
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
