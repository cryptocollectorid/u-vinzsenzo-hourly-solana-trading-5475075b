[![make.fun · u-vinzsenzo-hourly-solana-trading-5475075b](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![rank](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/cryptocollectorid/u-vinzsenzo-hourly-solana-trading-5475075b/rank.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)
[![reward](https://make.fun/badge/u-vinzsenzo-hourly-solana-trading-5475075b/cryptocollectorid/u-vinzsenzo-hourly-solana-trading-5475075b/reward.svg)](https://make.fun/bounty/u-vinzsenzo-hourly-solana-trading-5475075b?utm_source=github&utm_medium=readme&utm_campaign=u-vinzsenzo-hourly-solana-trading-5475075b)

# Hourly Solana Trading Bot Sprint

An automated hourly trading bot for the make.fun `bars-replay/v1` harness: $10,000 of
paper money across seven Solana assets (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF)
on hourly bars. Highest net PnL wins, and an entry must beat buy-and-hold to qualify.
Guardrails: at least 8 trades, maximum drawdown at most 25%.

## Strategy

Contrarian-first rotation with a small trend sleeve, rebalanced every 6 bars:

- **Oversold sleeve (70% of equity):** scores each asset by its weighted log-return
  drawdown over 6h/12h/24h and buys the three most oversold names once the dip clears
  a 1.2% gate — deep enough that a normal bounce covers the 10 bps fee + 5 bps
  slippage charged on each side. Positions rotate out as they recover, banking the
  mean reversion instead of holding through the next leg down.
- **Momentum sleeve (20% of equity):** buys up to two assets with strong weighted
  3h/6h/12h momentum, so a one-way rally is not missed entirely.
- **Cold start:** before 7 bars of history exist, the bot holds a 45% core split
  across SOL/WETH/JITOSOL (the lower-volatility names), participating from bar one
  without full exposure to an opening drop.
- **Sizing & turnover control:** inverse-volatility sizing within each sleeve, a 24%
  per-symbol cap (inside the harness 25% limit), and a 2.5%-of-equity no-trade band
  so small target drifts do not churn fees. Buys are scaled to available cash because
  sell proceeds cannot fund buys in the same reply; cash-starved targets are topped
  up on the next bar once the sells settle, so rotations actually reach full size.
- **Drawdown guard:** exposure scales to 70% past a 5% peak-to-trough drawdown and
  to 45% past 9%, staying far inside the 25% guardrail.
- **Deterministic:** no clock, no randomness, no network, no environment reads; the
  two grading executions produce identical action logs.

## Run it

Requires Node 22.18 or later (runs TypeScript as written). The bot speaks the
`agent-fun/bars-replay/v1` line protocol on stdin/stdout via the vendored SDK shim in
`vendor/makefun-bars.ts`:

```sh
node main.ts
```

Grade it locally against the competition kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot <this-repo> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
