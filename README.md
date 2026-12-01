# Pump.fun Breakout Scalper

A momentum/breakout scalping bot for the make.fun **Six-Hour Pump.fun Paper Trading Sprint**
(`pumpfun-replay/v2`): it paper-trades pump.fun memecoins on a sealed six-hour replay of chain
data, starting from 10 SOL, and is ranked by net PnL.

[![Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/herusetiawan27/pumpfun-sprint-scalper/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![Reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/herusetiawan27/pumpfun-sprint-scalper/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

## How it trades

The bot waits for the two things that, together, precede most pump.fun runs:

1. **A burst of buy pressure** — over the last 25 slots: at least 3 SOL of net inflow, buys
   making up at least 70% of flow, at least 6 buy trades from at least 6 distinct wallets, and
   no single large sell (≥ 1.2 SOL) spoiling the tape.
2. **A breakout in an uptrend** — the latest price sits at (within 1% of) the highest price of
   the last 90 slots, up between +4% and +180% over that lookback, and up at least 8% over the
   last 30 slots alone: breaking out with the trend, not spiking out of a flat tape.

Curves younger than 90 slots or outside an 8–75 SOL real-reserve band are skipped. Each signal
buys one fixed 0.20 SOL stake (capped by the house's 1%-of-reserve order cap), at most 4
momentum positions at a time, with one of the house's 5 position slots always kept free.

Positions are managed with a ladder, not a single exit:

- **Take profit:** sell half at +35%, half of the remainder at +90%.
- **Trailing stop:** once the peak value reached +15% over cost, sell everything on an 18%
  fall from that peak.
- **Hard stop:** sell everything at −10% of cost.
- **Fast fail:** a breakout that is down at least 5% with no positive flow after its first 45
  slots is dead — out, without waiting for the hard stop.
- **Flow reversal:** net outflow over 20 slots beyond 0.5 SOL while up less than 10% — out.
- **Liquidity floor and time stop:** out if real reserves fall under 1.5 SOL, or after 450
  slots unless the position is up at least 15%.

A drawdown governor watches the account's equity against its peak and stops opening new
positions at a 35% drawdown (resuming inside 25%), and a pacing module keeps the run inside
the house guardrails (round trips of at least 0.01 SOL on at least 20 coins, max drawdown 50%): it tracks the bot's own fills and distinct coins against
the elapsed share of the window and fills gaps with tiny 0.011 SOL probe round trips on deep
curves. The bot is fully deterministic — no clock, no randomness — so its two graded executions
produce identical action logs.

## Layout

- `main.ts` — entrypoint; wires the strategy to the SDK shim.
- `strategy.ts` — the whole trading logic, with every parameter named and explained.
- `vendor/agentfun-bot.ts` — the kit's `agent-fun/replay/v2` SDK shim, vendored byte for byte.

## License

MIT — see `LICENSE`.
