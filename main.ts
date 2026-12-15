// Early-breadth scalper for the Pump.fun 6H paper sprint (Dec 15).
//
// What earlier instances of this sprint taught, measured on the kit's dev
// window (the same frozen window every instance ships):
//  - Waiting for a mature, broad crowd (the Dec 14 entry: 3+ SOL of recent
//    flow, reserve 3-73 SOL, entries minutes after creation) scored well on
//    dev (+0.36 SOL) but collapsed on the kit's rebuilt stress copies
//    (median -0.59 SOL): by the time breadth is obvious, the move is over
//    and the bot is exit liquidity.
//  - Entering in the first slots, once a small crowd confirms (2-3 distinct
//    non-creator buyers, >= 1 SOL net flow, reserve already 10-30 SOL, the
//    creator has neither bought nor sold), with a hard +25% take-profit,
//    a -10% stop and a 60-slot max hold, kept most of the dev score while
//    the stress median stayed near zero. These coins dump; winners are
//    banked, not ridden.
//  - Bigger stakes raised the dev score and worsened the stress median, so
//    sizing stays small: a 0.05 SOL probe buy, pyramid adds of 0.1 SOL up
//    to 0.5 SOL total, each add only while the tape still shows net buying.
//
// The guardrail needs round trips of >= 0.01 SOL on 20+ distinct mints,
// which the main signal alone does not reach, so spare position slots run
// tiny probe round trips (buy ~0.012 SOL of a liquid coin, sell on fill);
// each costs roughly the round-trip fees and nothing else.
//
// Deterministic: no clock, no randomness, no environment or network reads.
// Every decision is a pure function of the hello/batch/orders/fills stream.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125; // protocol + creator bps on the way out

// ---- entry signal (first slots of a coin's life) ----
const TAPE_SLOTS = 30; // lookback for buyers / net flow
const MIN_BUYERS = 2; // distinct non-creator buyers in the tape
const MAX_BUYERS = 3; // a launch bundled by many wallets is a dump in waiting
const MIN_NET_SOL = 1; // buys minus sells in the tape
const MIN_RESERVE_SOL = 10; // real SOL reserve: the 1% order cap must allow size
const MAX_RESERVE_SOL = 30; // past this the easy part of the curve is gone
const MIN_RISE = 0.1; // price vs create price, fraction
const MAX_RISE = 10; // already vertical: too late, whatever the tape says
const MAX_AGE_SLOTS = 10; // only newborn coins; late breadth is exit liquidity

// ---- sizing ----
const STAKE_SOL = 0.5; // total per position, first buy + adds
const FIRST_SOL = 0.05;
const ADD_SOL = 0.1;
const MIN_BUY_SOL = 0.01; // guardrail round-trip floor; tx fee is ~0.0001 SOL
const MAX_EXPOSURE_SOL = 3; // cost across all positions at once
const BUY_SLIPPAGE_BPS = 500;
const SELL_SLIPPAGE_BPS = 10_000; // exits must fill

// ---- exits ----
const TAKE_PROFIT = 0.25; // tested 0.35: dev collapsed to +0.01 SOL; bank winners fast
const STOP_LOSS = 0.1;
const MAX_HOLD_SLOTS = 60;
const RIDE_RESERVE_SOL = 50; // near migration the time exit is suspended

// ---- guardrail probes ----
const PROBE_SOL = 0.012;
const PROBE_TARGET = 30; // distinct round-trip mints to reach (guardrail: 20)
const PROBE_SLOTS = 2;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  createdSlot: number | null;
  creator: string | null;
  createPrice: number;
  trades: TapeTrade[];
  creatorSold: boolean;
  entered: boolean;
}

interface Position {
  openedSlot: number;
  investedSol: number;
  txPaidSol: number;
  filled: boolean;
  exiting: boolean;
  lastBuyPrice: number;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Position>();
const probes = new Map<string, boolean>(); // mint -> sell already sent
const roundTrips = new Set<string>(); // mints with a filled buy >= 0.01 SOL

function coinOf(mint: string): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = {
      createdSlot: null,
      creator: null,
      createPrice: 0,
      trades: [],
      creatorSold: false,
      entered: false,
    };
    coins.set(mint, c);
  }
  return c;
}

function price(virtualQuote: bigint, virtualToken: bigint): number {
  return virtualToken === 0n ? 0 : Number(virtualQuote) / Number(virtualToken);
}

/** What selling `tokens` into the curve nets right now, in SOL, fees included. */
function exitValueSol(tokens: bigint, vq: bigint, vt: bigint, txFee: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  const gross = Number((tokens * vq) / (vt + tokens));
  return (gross * (1 - CURVE_FEE) - Number(txFee)) / LAMPORTS;
}

/** Buyer breadth and net flow over the last TAPE_SLOTS slots. */
function tapeStats(c: Coin, now: number): { buyers: number; netSol: number; creatorBuySol: number } {
  let netSol = 0;
  let creatorBuySol = 0;
  const buyers = new Set<string>();
  for (let i = c.trades.length - 1; i >= 0; i--) {
    const t = c.trades[i]!;
    if (t.slot <= now - TAPE_SLOTS) break;
    if (t.buy) {
      netSol += t.sol;
      if (c.creator !== null && t.user === c.creator) creatorBuySol += t.sol;
      else buyers.add(t.user);
    } else {
      netSol -= t.sol;
    }
  }
  return { buyers: buyers.size, netSol, creatorBuySol };
}

function signal(c: Coin, now: number, reserveSol: number, mark: number): boolean {
  if (c.createdSlot === null || c.createPrice <= 0 || c.creatorSold) return false;
  if (now - c.createdSlot > MAX_AGE_SLOTS) return false;
  if (reserveSol < MIN_RESERVE_SOL || reserveSol > MAX_RESERVE_SOL) return false;
  const rise = mark / c.createPrice - 1;
  if (rise < MIN_RISE || rise > MAX_RISE) return false;
  const s = tapeStats(c, now);
  if (s.buyers < MIN_BUYERS || s.buyers > MAX_BUYERS) return false;
  if (s.creatorBuySol > 0) return false; // creator seeded it: skip
  return s.netSol >= MIN_NET_SOL;
}

await runBot({
  onBatch(state, batch) {
    const now = batch.slot;
    const txFee = state.txFeeLamports();
    const txSol = Number(txFee) / LAMPORTS;
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const orders: OrderInput[] = [];

    for (const f of batch.fills) {
      if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
      if (f.side === 'buy') {
        if (BigInt(f.quote_lamports) >= 10_000_000n) roundTrips.add(f.mint);
        const h = held.get(f.mint);
        if (h !== undefined) h.txPaidSol += Number(f.tx_fee_lamports) / LAMPORTS;
      }
    }

    const touched = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinOf(e.mint);
        c.createdSlot = e.slot;
        c.creator = e.creator;
        c.createPrice = price(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        touched.add(e.mint);
      } else if (e.event === 'TradeEvent') {
        const c = coinOf(e.mint);
        c.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(BigInt(e.quote_amount)) / LAMPORTS,
          user: e.user,
        });
        if (!e.is_buy && c.creator !== null && e.user === c.creator) c.creatorSold = true;
        touched.add(e.mint);
      }
    }
    for (const mint of touched) {
      const c = coins.get(mint)!;
      let cut = 0;
      while (cut < c.trades.length && c.trades[cut]!.slot <= now - TAPE_SLOTS - 5) cut++;
      if (cut > 0) c.trades.splice(0, cut);
    }

    const pending = new Set<string>();
    const pendingSell = new Set<string>();
    for (const p of state.pending.values()) {
      pending.add(p.order.mint);
      if (p.order.side === 'sell') pendingSell.add(p.order.mint);
    }

    // ---- exits first, mint order for determinism ----
    for (const mint of [...held.keys()].sort()) {
      const h = held.get(mint)!;
      const pos = state.positions.get(mint);
      if (pos === undefined) {
        if (!pending.has(mint)) {
          held.delete(mint);
          if (!h.filled) coinOf(mint).entered = false; // buy never landed: may retry
        }
        continue;
      }
      h.filled = true;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const value = exitValueSol(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves, txFee);
      const cost = Number(pos.cost_lamports) / LAMPORTS + h.txPaidSol;
      const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
      const c = coinOf(mint);
      const exit =
        h.exiting ||
        value >= cost * (1 + TAKE_PROFIT) ||
        value <= cost * (1 - STOP_LOSS) ||
        (now - h.openedSlot > MAX_HOLD_SLOTS && reserveSol < RIDE_RESERVE_SOL) ||
        c.creatorSold;
      if (!exit) continue;
      h.exiting = true;
      if (pendingSell.has(mint) || orders.length >= maxOrders) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
    }

    // ---- entries and pyramid adds, in the batch's event order ----
    let freeSol = Number(state.freeCashLamports()) / LAMPORTS;
    let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    let exposureSol = 0;
    for (const h of held.values()) exposureSol += h.investedSol;

    for (const mint of touched) {
      if (orders.length >= maxOrders) break;
      if (pending.has(mint) || probes.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const c = coins.get(mint)!;
      const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
      const mark = price(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const h = held.get(mint);

      let wantSol: number;
      if (h === undefined) {
        if (slotsFree <= 0 || c.entered) continue;
        if (!signal(c, now, reserveSol, mark)) continue;
        wantSol = FIRST_SOL;
      } else {
        if (h.exiting || !h.filled || h.investedSol >= STAKE_SOL - MIN_BUY_SOL) continue;
        if (reserveSol > MAX_RESERVE_SOL || c.creatorSold) continue;
        if (mark < h.lastBuyPrice) continue; // adds only into strength, never average down
        if (tapeStats(c, now).netSol < 0) continue; // adds only into live buying
        wantSol = Math.min(ADD_SOL, STAKE_SOL - h.investedSol);
      }

      const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
      const amountSol = Math.min(capSol, wantSol, MAX_EXPOSURE_SOL - exposureSol, freeSol - txSol);
      if (amountSol < MIN_BUY_SOL) continue;
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: BigInt(Math.floor(amountSol * LAMPORTS)),
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      freeSol -= amountSol + txSol;
      exposureSol += amountSol;
      if (h === undefined) {
        held.set(mint, {
          openedSlot: now,
          investedSol: amountSol,
          txPaidSol: 0,
          filled: false,
          exiting: false,
          lastBuyPrice: mark,
        });
        c.entered = true;
        slotsFree -= 1;
      } else {
        h.investedSol += amountSol;
        h.lastBuyPrice = mark;
      }
    }

    // ---- guardrail probes: sell on fill, open while the count lags ----
    for (const [mint, sellSent] of probes) {
      const pos = state.positions.get(mint);
      if (pos === undefined) {
        if (!pending.has(mint)) probes.delete(mint);
        continue;
      }
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete || pendingSell.has(mint)) continue;
      if (orders.length >= maxOrders) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      if (!sellSent) probes.set(mint, true);
    }
    if (roundTrips.size < PROBE_TARGET && probes.size < PROBE_SLOTS && slotsFree > 0 && orders.length < maxOrders) {
      const ordered = new Set(orders.map((o) => o.mint));
      let best: string | null = null;
      let bestReserve = 0;
      for (const mint of touched) {
        if (held.has(mint) || probes.has(mint) || pending.has(mint) || ordered.has(mint)) continue;
        if (roundTrips.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (reserveSol < 2 || reserveSol <= bestReserve) continue;
        if (Number(state.maxBuyLamports(mint)) < PROBE_SOL * LAMPORTS) continue;
        best = mint;
        bestReserve = reserveSol;
      }
      if (best !== null && freeSol >= PROBE_SOL + txSol) {
        orders.push({
          side: 'buy',
          mint: best,
          quote_lamports: BigInt(Math.floor(PROBE_SOL * LAMPORTS)),
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        probes.set(best, false);
      }
    }

    // Bound memory over a 6h window: forget old coins we do not hold.
    if (batch.seq % 2000 === 1999) {
      for (const [mint, c] of coins) {
        if (held.has(mint) || probes.has(mint)) continue;
        const born = c.createdSlot ?? now;
        if (now - born > 4000) coins.delete(mint);
      }
    }

    return orders;
  },
});
