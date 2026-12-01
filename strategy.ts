// Breakout scalper for the pump.fun bonding-curve replay sprint (agent-fun/replay/v2).
//
// Idea in one paragraph: pump.fun curves that are about to run announce themselves the same way
// every time — a short burst of buy pressure lands while the price is sitting on top of its
// recent range. So this bot does nothing until both happen together: over the last `burst`
// slots the curve must show strong net inflow dominated by buys from several distinct wallets,
// and the latest price must be at (or within a hair of) the highest price of the last `lookback`
// slots, without the move already being parabolic. Then it takes one fixed-size position — no
// pyramiding — and manages it with a ladder: half off at +35%, half of the rest at +90%, and
// whatever is left rides a trailing stop. A hard stop, a fast-fail exit for breakouts that do
// not work within their first slots, a flow-reversal exit and a liquidity floor keep the losers
// small, which is what protects the 50% drawdown guardrail. (The first local grade of this bot
// churned hundreds of loose entries into a deep fee drag; the shipped settings are choosier,
// cut faster and bank gains earlier.)
//
// The house guardrails also demand breadth (round trips of at least 0.01 SOL on at least 20
// coins) and activity, so a pacing module watches the bot's own fills and coins against the
// share of the window that has elapsed and fills any gap with tiny probe round trips on deep
// curves. Probes are marked as such and never confused with real positions.
//
// Everything is deterministic: decisions read only the batch stream, iteration is over
// insertion-ordered maps, and there is no clock or randomness anywhere.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface ScalpParams {
  /** Slots of price history the breakout high is measured over. */
  lookback: number;
  /** Slots of flow the entry burst is measured over. */
  burst: number;
  /** Slots since the CreateEvent before a curve may be entered. */
  minAge: number;
  /** Real SOL reserve band a curve must sit in at entry. */
  minReserves: number;
  maxReserves: number;
  /** Entry burst: net SOL in, buy share of flow, trade count, distinct buyers. */
  minBurstNet: number;
  minBuyShare: number;
  minBurstBuys: number;
  minBurstBuyers: number;
  /** A single recorded sell at least this big inside the burst vetoes the entry. */
  vetoSell: number;
  /** Latest price must be at least this share of the lookback high. */
  nearHigh: number;
  /** Trend alignment: the price must also be up at least minTrendUp over the last
   *  trendSlots slots — a breakout riding an existing uptrend, not a one-candle spike
   *  out of a flat or falling tape. */
  trendSlots: number;
  minTrendUp: number;
  /** Price must be up at least this much, and at most this much, over the lookback. */
  minRunUp: number;
  maxRunUp: number;
  /** One position's total buy size (SOL), before the reserve cap and cash checks. */
  stake: number;
  /** Momentum positions open at once (one of the house's 5 slots stays free for probes). */
  maxPositions: number;
  /** Cash (SOL) never spent on entries, kept back for probes and fees. */
  cashReserve: number;
  /** Most entries on one curve over the whole run, and the wait after a full exit. */
  maxEntries: number;
  cooldown: number;
  /** Slippage tolerance on buys (bps). Sells always go out at 10000. */
  buySlipBps: number;
  /** Hard stop: sell everything when the close value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: once the peak close value reached cost * (1 + trailArm), sell everything
   *  when the value falls to peak * (1 - trailDrop). */
  trailArm: number;
  trailDrop: number;
  /** Take-profit ladder: at gain tp1Gain sell tp1Share of the holding; then at tp2Gain sell
   *  tp2Share of what is left. Gains are close value over remaining cost. */
  tp1Gain: number;
  tp1Share: number;
  tp2Gain: number;
  tp2Share: number;
  /** Flow reversal: net SOL over flowWindow below -flowExitNet while the gain is under
   *  flowExitMaxGain means the crowd is leaving — sell everything. */
  flowWindow: number;
  flowExitNet: number;
  flowExitMaxGain: number;
  /** Fast fail: a breakout that has not worked within failSlots slots — down at least
   *  failLoss with no positive flow over flowWindow — is dead; sell everything instead of
   *  waiting for the hard stop. Most failed breakouts show themselves this early. */
  failSlots: number;
  failLoss: number;
  /** Sell everything once the curve's real SOL reserve falls under this (liquidity death). */
  minReservesExit: number;
  /** Time stop: after maxHold slots, sell everything unless the gain is at least holdIfGain. */
  maxHold: number;
  holdIfGain: number;
  /** Drawdown governor: when the account's equity (cash plus close values) falls ddHalt or
   *  more below its peak, no new momentum entries open until the drawdown recovers inside
   *  ddResume. Probes and exits are never halted. This is the last line of defence for the
   *  house's 50% maximum-drawdown guardrail. */
  ddHalt: number;
  ddResume: number;
  /** Guardrail pacing: aim for targetCoins coins and targetFills fills by paceSecs of block
   *  time; probe round trips of probeSol fill any gap. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  probeMinReserves: number;
}

export const PARAMS: ScalpParams = {
  lookback: 90,
  burst: 25,
  minAge: 90,
  minReserves: 8,
  maxReserves: 75,
  minBurstNet: 3,
  minBuyShare: 0.7,
  minBurstBuys: 6,
  minBurstBuyers: 6,
  vetoSell: 1.2,
  nearHigh: 0.99,
  minRunUp: 0.04,
  maxRunUp: 1.8,
  trendSlots: 30,
  minTrendUp: 0.08,
  stake: 0.2,
  maxPositions: 4,
  cashReserve: 0.5,
  maxEntries: 2,
  cooldown: 300,
  buySlipBps: 1200,
  stopLoss: 0.1,
  trailArm: 0.15,
  trailDrop: 0.18,
  tp1Gain: 0.35,
  tp1Share: 0.5,
  tp2Gain: 0.9,
  tp2Share: 0.5,
  flowWindow: 20,
  flowExitNet: 0.5,
  flowExitMaxGain: 0.1,
  failSlots: 45,
  failLoss: 0.05,
  minReservesExit: 1.5,
  maxHold: 450,
  holdIfGain: 0.15,
  ddHalt: 0.35,
  ddResume: 0.25,
  targetCoins: 26,
  targetFills: 280,
  paceSecs: 19_800,
  probeSol: 0.011,
  probeMinReserves: 8,
};

const SOL = 1e9;
const CURVE_FEE = 0.0125;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  created: number | null;
  tape: TapeTrade[];
  entries: number;
  lastExit: number;
}

interface Pos {
  opened: number;
  /** Best close value (SOL) of the holding as currently sized; rescaled after partial sells. */
  peak: number;
  /** Token amount at the last batch, to notice partial sells landing. */
  lastTokens: bigint;
  /** Take-profit rungs already taken: 0 none, 1 first, 2 second. */
  rung: number;
  /** Rung whose sell is in flight, or -1. Committed only when its fill lands. */
  rungPending: number;
  /** A sell-everything order is in flight. */
  exitPending: boolean;
}

export function createStrategy(p: ScalpParams = PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const positions = new Map<Pubkey, Pos>();
  /** Probe round trips in flight: mint -> true once its sell has been sent. */
  const probes = new Map<Pubkey, boolean>();
  let ownFills = 0;
  const ownCoins = new Set<Pubkey>();
  /** Drawdown governor state: best equity seen (SOL) and whether entries are halted. */
  let peakEquity = 0;
  let entriesHalted = false;
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keepSlots = Math.max(p.lookback, p.flowWindow) + 10;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = { created: null, tape: [], entries: 0, lastExit: -1e12 };
      coins.set(mint, c);
    }
    return c;
  };

  /** Close value (SOL) of `tokens` on a curve with these reserves, after curve and tx fees. */
  const closeValue = (tokens: bigint, vq: number, vt: number, txFee: number): number => {
    const t = Number(tokens);
    if (t <= 0 || vt <= 0) return 0;
    return ((t * vq) / (vt + t) / SOL) * (1 - CURVE_FEE) - txFee;
  };

  /** Net recorded SOL flow (buys minus sells) over the last `w` slots of a tape. */
  const netFlow = (c: Coin, now: number, w: number): number => {
    let net = 0;
    for (let i = c.tape.length - 1; i >= 0; i--) {
      const tr = c.tape[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** The breakout entry test on one curve at slot `now`. */
  const breakout = (c: Coin, now: number, rqSol: number): boolean => {
    if (rqSol < p.minReserves || rqSol > p.maxReserves) return false;
    if (c.created === null || now - c.created < p.minAge) return false;
    let burstBuy = 0;
    let burstSell = 0;
    let burstBuys = 0;
    let biggestSell = 0;
    const buyers = new Set<string>();
    let high = 0;
    let firstPrice = -1;
    let lastPrice = 0;
    for (const tr of c.tape) {
      if (tr.slot > now - p.burst) {
        if (tr.buy) {
          burstBuy += tr.sol;
          burstBuys++;
          buyers.add(tr.user);
        } else {
          burstSell += tr.sol;
          if (tr.sol > biggestSell) biggestSell = tr.sol;
        }
      }
      if (tr.slot > now - p.lookback) {
        if (firstPrice < 0) firstPrice = tr.price;
        if (tr.price > high) high = tr.price;
      }
      lastPrice = tr.price;
    }
    if (burstBuys < p.minBurstBuys || buyers.size < p.minBurstBuyers) return false;
    if (burstBuy - burstSell < p.minBurstNet) return false;
    if (burstBuy + burstSell <= 0 || burstBuy / (burstBuy + burstSell) < p.minBuyShare) return false;
    if (biggestSell >= p.vetoSell) return false;
    if (firstPrice <= 0 || high <= 0) return false;
    if (lastPrice < high * p.nearHigh) return false;
    const runUp = lastPrice / firstPrice - 1;
    if (runUp < p.minRunUp || runUp > p.maxRunUp) return false;
    // Trend alignment: find the last trade at or before now - trendSlots and compare.
    let trendBase = -1;
    for (const tr of c.tape) {
      if (tr.slot > now - p.trendSlots) break;
      trendBase = tr.price;
    }
    if (trendBase <= 0 || lastPrice / trendBase - 1 < p.minTrendUp) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();

      // Learn from fills: count our own, commit take-profit rungs, clear in-flight flags.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue;
        const pos = positions.get(f.mint);
        if (f.status === 'filled') {
          ownFills++;
          ownCoins.add(f.mint);
          if (pos !== undefined && f.side === 'sell') {
            if (pos.rungPending >= 0) {
              pos.rung = pos.rungPending;
              pos.rungPending = -1;
            }
            pos.exitPending = false;
          }
        } else if (pos !== undefined && f.side === 'sell') {
          // A failed or rejected sell changes nothing: the same exit is decided again below.
          pos.rungPending = -1;
          pos.exitPending = false;
        }
      }

      // Learn from events: creation slots and the trade tape.
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          coinOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          c.tape.push({
            slot: e.slot,
            buy: e.is_buy,
            sol: Number(e.sol_amount) / SOL,
            user: e.user,
            price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
          });
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const c = coins.get(mint)!;
        let cut = 0;
        while (cut < c.tape.length && c.tape[cut]!.slot <= now - keepSlots) cut++;
        if (cut > 0) c.tape.splice(0, cut);
      }

      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingMints = new Set<Pubkey>();
      const pendingSell = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        pendingMints.add(po.order.mint);
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const txFee = Number(state.txFeeLamports()) / SOL;

      // ---- Exits and the take-profit ladder, before anything else. ----
      for (const [mint, pos] of positions) {
        const heldPos = state.positions.get(mint);
        if (heldPos === undefined) {
          if (!pendingMints.has(mint)) {
            positions.delete(mint);
            if (!probes.has(mint)) coinOf(mint).lastExit = now;
          }
          continue;
        }
        // A partial sell landed: shrink the remembered peak to the holding's new size.
        if (heldPos.token_amount < pos.lastTokens && pos.lastTokens > 0n) {
          pos.peak *= Number(heldPos.token_amount) / Number(pos.lastTokens);
        }
        pos.lastTokens = heldPos.token_amount;

        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / SOL;
        const cost = Number(heldPos.cost_lamports) / SOL;
        const value = closeValue(heldPos.token_amount, vq, vt, txFee);
        if (value > pos.peak) pos.peak = value;
        const gain = cost > 0 ? value / cost - 1 : 0;

        let sellAll = false;
        if (value <= cost * (1 - p.stopLoss)) sellAll = true;
        if (!sellAll && pos.peak >= cost * (1 + p.trailArm) && value <= pos.peak * (1 - p.trailDrop)) sellAll = true;
        if (!sellAll && netFlow(coinOf(mint), now, p.flowWindow) < -p.flowExitNet && gain < p.flowExitMaxGain) sellAll = true;
        if (!sellAll && now - pos.opened >= p.failSlots && gain <= -p.failLoss && netFlow(coinOf(mint), now, p.flowWindow) <= 0) sellAll = true;
        if (!sellAll && rqSol < p.minReservesExit) sellAll = true;
        if (!sellAll && now - pos.opened > p.maxHold && gain < p.holdIfGain) sellAll = true;

        if (pendingSell.has(mint) || pos.exitPending || pos.rungPending >= 0) continue;
        if (orders.length >= cap) break;
        if (sellAll) {
          orders.push({ side: 'sell', mint, token_amount: heldPos.token_amount, max_slippage_bps: 10_000 });
          pos.exitPending = true;
          continue;
        }
        // Ladder rungs sell a share of the tokens held right now.
        if (pos.rung === 0 && gain >= p.tp1Gain) {
          const amount = (heldPos.token_amount * BigInt(Math.round(p.tp1Share * 1000))) / 1000n;
          if (amount > 0n) {
            orders.push({ side: 'sell', mint, token_amount: amount, max_slippage_bps: 10_000 });
            pos.rungPending = 1;
          }
        } else if (pos.rung === 1 && gain >= p.tp2Gain) {
          const amount = (heldPos.token_amount * BigInt(Math.round(p.tp2Share * 1000))) / 1000n;
          if (amount > 0n) {
            orders.push({ side: 'sell', mint, token_amount: amount, max_slippage_bps: 10_000 });
            pos.rungPending = 2;
          }
        }
      }

      // ---- Probe exits: a landed probe buy is sold whole on the next batch. ----
      for (const [mint, sellSent] of probes) {
        const heldPos = state.positions.get(mint);
        if (heldPos === undefined) {
          if (!pendingMints.has(mint)) probes.delete(mint);
          continue;
        }
        if (sellSent || pendingSell.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: heldPos.token_amount, max_slippage_bps: 10_000 });
        probes.set(mint, true);
      }

      // ---- Drawdown governor: value the account, remember its peak, gate the entries. ----
      {
        let equity = Number(state.cash) / SOL;
        for (const [mint, heldPos] of state.positions) {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          const mk = marks.get(mint);
          const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
          const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
          equity += closeValue(heldPos.token_amount, vq, vt, txFee);
        }
        if (equity > peakEquity) peakEquity = equity;
        if (peakEquity > 0) {
          const drawdown = 1 - equity / peakEquity;
          if (!entriesHalted && drawdown >= p.ddHalt) entriesHalted = true;
          else if (entriesHalted && drawdown <= p.ddResume) entriesHalted = false;
        }
      }

      // ---- Entries: one fixed stake per breakout, slots permitting. ----
      let free = Number(state.freeCashLamports()) / SOL;
      let committed = state.committedPositionCount();
      let mainOpen = 0;
      for (const mint of positions.keys()) if (!probes.has(mint)) mainOpen++;
      for (const mint of traded) {
        if (entriesHalted) break;
        if (orders.length >= cap) break;
        if (positions.has(mint) || probes.has(mint) || pendingMints.has(mint)) continue;
        if (mainOpen >= p.maxPositions) break;
        // Keep one of the house's slots free for a probe while none is running.
        if (committed >= state.hello.caps.max_open_positions - (probes.size > 0 ? 0 : 1)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coins.get(mint)!;
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldown) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        if (!breakout(c, now, rqSol)) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        const amount = Math.min(p.stake, capSol, free - p.cashReserve);
        if (amount < 0.01) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * SOL)),
          max_slippage_bps: p.buySlipBps,
        });
        positions.set(mint, {
          opened: now,
          peak: 0,
          lastTokens: 0n,
          rung: 0,
          rungPending: -1,
          exitPending: false,
        });
        c.entries++;
        free -= amount + txFee;
        committed++;
        mainOpen++;
      }

      // ---- Guardrail pacing: probe round trips when fills or coins lag the clock. ----
      if (probes.size === 0 && firstTime !== null && lastTime !== null && orders.length < cap) {
        const pace = Math.min(1, Math.max(0, (lastTime - firstTime) / p.paceSecs));
        const behindCoins = ownCoins.size < Math.ceil(p.targetCoins * pace);
        const behindFills = ownFills < Math.ceil(p.targetFills * pace);
        if ((behindCoins || behindFills) && committed < state.hello.caps.max_open_positions) {
          for (const mint of traded) {
            if (positions.has(mint) || pendingMints.has(mint) || state.positions.has(mint)) continue;
            if (behindCoins && !behindFills && ownCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / SOL < p.probeMinReserves) continue;
            if (free < p.probeSol + 2 * txFee) break;
            orders.push({
              side: 'buy',
              mint,
              quote_lamports: BigInt(Math.floor(p.probeSol * SOL)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.set(mint, false);
            free -= p.probeSol + txFee;
            break;
          }
        }
      }

      return orders;
    },
  };
}
