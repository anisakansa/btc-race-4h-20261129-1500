[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/anisakansa/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/anisakansa/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

# Skyfall Scalper — BTC scalp race bot

A deterministic trading bot for the [make.fun BTC scalp race](https://make.fun/bounty/btc-race-4h-20261129-1500) bounty: it races a cbBTC/USDC bot on replayed 1-minute bars with $1,000 paper capital, LONG ONLY.

## Strategy

- **Core (ST2 momentum):** 120-bar momentum. When the 120-bar return exceeds +60 bps, build a long up to $1,000 in $100-per-bar slices. Exit when the 120-bar return falls below −20 bps, after a 200-bar hold, or on a 100 bps trail from peak. Flat markets: the core stays out (no chop fees).
- **Filler (paced):** while the core is idle, a $100 position oscillates on 3-bar micro returns of ±2 bps, with a ≥3-bar cooldown and a forced trade every 16 bars without one — guaranteeing the ≥20 filled-trades guardrail even in dead windows, at ~$0.18 bleed per $100 round trip.
- **Fully deterministic:** bigint + fixed-point milli-bps math. No clock, no randomness, no environment reads.

## Verified results (grade-local, kit harness, 2 runs)

- **Dev-window net PnL: +$3.92** — passes the dev gate (> $0). Fees $5.60; exposure 15.5%.
- **132 trades, 0 rejected, max drawdown 1.3457%** (limit 25%), win rate 11.29%.
- **Determinism:** L1 regrade reproduced byte for byte across 2 runs.

## Layout

- `main.ts` — the bot (entrypoint).
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` bot shim, byte-identical to the kit SDK (allowed by the RULES).

## License

MIT
