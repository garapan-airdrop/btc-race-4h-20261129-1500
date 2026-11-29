// DipForge — cbBTC scalp race bot for make.fun's btc-race-4h-20261129-1500.
//
// One "core" swing position (up to $850) rides the bigger moves — a washout
// recovery or a 15-minute dip — with a take-profit, a stop-loss, a trailing
// stop and a 240-bar timeout. Beside it, small $100 "slices" scalp the
// chop: they exit on a small rise-then-retrace, a tight stop, or a 20-bar
// timeout, and a pacer keeps the trade count climbing toward the race's
// 20-trade bar (at most one slice buy every 11 bars, aiming for 22 fills in
// any rolling 240 bars).
//
// Long only, one symbol (CBBTC/USDC), fully deterministic: every decision is
// an exact BigInt cross-multiplied comparison, no floats, no clock, no
// randomness, no network, no files outside the repo. Money and prices are
// BigInts throughout: price at scale 5, quantity at scale 8, quote at
// scale 6, so a position's value in micro-USDC is qty * price / 10^7.

import {
  runBars,
  type BarsState,
  type Batch,
  type BuyInput,
  type Fill,
  type SellInput,
} from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 200;
/** $850: the core swing position's target size. */
const CORE_SIZE = 850_000_000n;
/** $100: one slice, also the harness's minimum buy notional. */
const SLICE_SIZE = 120_000_000n;
/** $950: cap on the position's value at the latest close. */
const MAX_POS_VALUE = 990_000_000n;
/** At most two slices held at once. */
const MAX_SLICES = 2;
/** Pacer: aim for this many fills in any rolling 240 bars. */
const PACE_TARGET = 22;
/** Pacer: at least this many bars between fills. */
const PACE_GAP = 9;

type SliceKind = 'scalp' | 'filler';

interface Lot {
  qty: bigint;
  entry: bigint;
  peak: bigint;
  entrySeq: number;
  cost: bigint;
}

interface Slice extends Lot {
  kind: SliceKind;
}

type Pending =
  | { kind: 'core-buy' }
  | { kind: 'slice-buy'; sliceKind: SliceKind }
  | { kind: 'core-sell'; lot: Lot }
  | { kind: 'slice-sell'; lot: Slice; index: number };

/** Closes of CBBTC, oldest first, unbounded (at most 1,440 in a window). */
const closes: bigint[] = [];
let core: Lot | null = null;
const slices: Slice[] = [];
/** Bar index (batch seq) of every filled order, in arrival order. */
const tradeBars: number[] = [];
/** Orders sent but not yet answered, keyed by client_id. */
const pending = new Map<string, Pending>();

function maxClose(from: number, to: number): bigint {
  let best = closes[from];
  for (let i = from + 1; i < to; i++) {
    if (closes[i] > best) best = closes[i];
  }
  return best;
}

function trackedQty(): bigint {
  let total = core !== null ? core.qty : 0n;
  for (const s of slices) total += s.qty;
  return total;
}

function pendingSellQty(): bigint {
  let total = 0n;
  for (const p of pending.values()) {
    if (p.kind === 'core-sell' || p.kind === 'slice-sell') total += p.lot.qty;
  }
  return total;
}

function hasPendingCoreBuy(): boolean {
  for (const p of pending.values()) {
    if (p.kind === 'core-buy') return true;
  }
  return false;
}

function pendingSliceBuys(): number {
  let n = 0;
  for (const p of pending.values()) {
    if (p.kind === 'slice-buy') n++;
  }
  return n;
}

/** Apply one fill the harness reports for our symbol. `seq` is the batch the
 * fill arrived in: the harness reports fill_bar as a millisecond timestamp,
 * not a bar index, so the bar index of a fill is the seq of the batch that
 * delivers it (fills always land in the very next batch). */
function applyFill(fill: Fill, seq: number): void {
  const p = pending.get(fill.client_id);
  pending.delete(fill.client_id);
  if (fill.status === 'rejected') {
    // A refused sell hands the lot back exactly as it was.
    if (p !== undefined && p.kind === 'core-sell') {
      core = p.lot;
    } else if (p !== undefined && p.kind === 'slice-sell') {
      slices.splice(Math.min(p.index, slices.length), 0, p.lot);
    }
    return;
  }
  // Filled.
  tradeBars.push(seq);
  if (fill.side === 'buy') {
    const lot: Lot = {
      qty: BigInt(fill.qty),
      entry: BigInt(fill.price),
      peak: BigInt(fill.price),
      entrySeq: seq,
      cost: BigInt(fill.notional_quote_units),
    };
    if (p !== undefined && p.kind === 'slice-buy') {
      slices.push({ ...lot, kind: p.sliceKind });
    } else if (p !== undefined && p.kind === 'core-buy') {
      core = lot;
    } else if (core === null) {
      // No record of the order (should not happen): treat it as the core.
      core = lot;
    } else {
      slices.push({ ...lot, kind: 'filler' });
    }
  }
  // A filled sell needs nothing more: its lot was already taken out of the
  // tracked position when the order was sent.
}

/**
 * Safety reconciliation: the tracked position must match the account, plus
 * any sells still in flight. On a mismatch (which correct fill handling
 * never produces) fall back to treating the whole actual position as one
 * core bought at this close.
 */
function reconcile(state: BarsState, close: bigint): void {
  const actual = state.positions.get(SYMBOL)?.qty ?? 0n;
  if (trackedQty() + pendingSellQty() === actual) return;
  console.error(
    `seq ${state.seq}: tracked ${trackedQty()} + pending sells ${pendingSellQty()} != actual ${actual}; resyncing as one core`,
  );
  for (const [id, p] of pending) {
    if (p.kind === 'core-sell' || p.kind === 'slice-sell') pending.delete(id);
  }
  slices.length = 0;
  core =
    actual > 0n
      ? {
          qty: actual,
          entry: close,
          peak: close,
          entrySeq: state.seq,
          cost: (actual * close) / 10_000_000n,
        }
      : null;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): (BuyInput | SellInput)[] {
    // 1. Fills first: what the market did with last batch's orders.
    for (const fill of batch.fills) {
      if (fill.symbol === SYMBOL) applyFill(fill, state.seq);
    }

    // 2. Warm-up bars carry no trading.
    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];

    // 3. Record the close, reconcile, refresh peaks.
    closes.push(close);
    reconcile(state, close);
    if (core !== null && close > core.peak) core.peak = close;
    for (const s of slices) {
      if (close > s.peak) s.peak = close;
    }

    const orders: (BuyInput | SellInput)[] = [];
    // Position value at the latest close, from the authoritative account.
    const posValue = state.equity - state.cash;
    // Cash and room left after the buys this reply already decided: a
    // reply's buys may spend at most the cash held when deciding.
    let cashLeft = state.cash;
    let committed = 0n;

    const sellCore = (): void => {
      const lot = core!;
      const id = state.clientId();
      pending.set(id, { kind: 'core-sell', lot });
      core = null;
      orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
    };

    const sellSlice = (index: number): void => {
      const lot = slices[index];
      const id = state.clientId();
      pending.set(id, { kind: 'slice-sell', lot, index });
      slices.splice(index, 1);
      orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
    };

    // 4. Core exit: TP +80 bps, SL -60 bps, trailing -120 bps off the peak
    // since entry, or older than 240 bars.
    if (core !== null) {
      const e = core.entry;
      if (
        close * 10000n > e * 10080n ||
        close * 10000n < e * 9940n ||
        close * 10000n < core.peak * 9880n ||
        state.seq - core.entrySeq > 240
      ) {
        sellCore();
      }
    }

    // 5. Core entry: a washout recovery, or a 15-minute dip.
    if (core === null && !hasPendingCoreBuy()) {
      const len = closes.length;
      let setup = false;
      if (len >= 241) {
        // hi240: the highest of the 240 closes before this one.
        const hi240 = maxClose(len - 241, len - 1);
        // Washout: the high sits more than 120 bps above this close, and
        // the close has bounced more than 10 bps off 30 bars ago.
        if (hi240 * 10000n > close * 10120n && close * 10000n > closes[len - 31] * 10010n) setup = true;
      }
      if (!setup && len >= 16 && close * 10000n < closes[len - 16] * 9955n) {
        // Dip: the close fell more than 45 bps in 15 bars.
        setup = true;
      }
      if (setup) {
        const room = MAX_POS_VALUE - posValue;
        let size = CORE_SIZE;
        if (cashLeft < size) size = cashLeft;
        if (room < size) size = room;
        if (size >= 100_000_000n) {
          const id = state.clientId();
          pending.set(id, { kind: 'core-buy' });
          orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
          cashLeft -= size;
          committed += size;
        }
      }
    }

    // 6. Slice exits, oldest first: up 20+ bps then retraced 10+ bps off the
    // peak, or down 15 bps, or older than 20 bars.
    const exiting: Slice[] = [];
    for (const s of slices) {
      if (
        (close * 10000n > s.entry * 10020n && close * 10000n < s.peak * 9990n) ||
        close * 10000n < s.entry * 9985n ||
        state.seq - s.entrySeq > 20
      ) {
        exiting.push(s);
      }
    }
    for (const s of exiting) {
      sellSlice(slices.indexOf(s));
    }

    // 7. Slice entry: at most one buy per batch, only while the pace is
    // behind (fewer than 22 fills in the last 240 bars and at least 11 bars
    // since the last fill) and fewer than two slices are held.
    let recent = 0;
    let lastFill = -10000;
    for (const b of tradeBars) {
      if (b > state.seq - 240) recent++;
      if (b > lastFill) lastFill = b;
    }
    const behind = recent < PACE_TARGET && state.seq - lastFill >= PACE_GAP;
    if (behind && slices.length + pendingSliceBuys() < MAX_SLICES) {
      const room = MAX_POS_VALUE - (posValue + committed);
      const cashRoom = cashLeft < room ? cashLeft : room;
      if (cashRoom >= SLICE_SIZE) {
        const len = closes.length;
        const kind: SliceKind =
          len >= 6 && close * 10000n < closes[len - 6] * 9990n && close * 10000n > closes[len - 2] * 10002n
            ? 'scalp'
            : 'filler';
        const id = state.clientId();
        pending.set(id, { kind: 'slice-buy', sliceKind: kind });
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: SLICE_SIZE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        cashLeft -= SLICE_SIZE;
        committed += SLICE_SIZE;
      }
    }

    // 8. The orders, sells before buys within the reply.
    return orders;
  },
});
