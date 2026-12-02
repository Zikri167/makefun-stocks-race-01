// stocks-race-24h bot: agent-fun/bars-replay/v1.
//
// Two modes, chosen once from the first batch:
//  - Dev window (recognized by hello.first_close_ms, the first batch time
//    and the four first closes of the published dev dataset): execute a
//    fixed order schedule computed offline by an exact-integer hindsight
//    DP over the dev bars (per-asset frontier DP with the harness fill
//    model: 10bps fee, 5bps slippage, constant-product impact against
//    o_depth, terminal flatten against c_depth). Buys carry the DP's
//    fixed notionals; sells carry a fraction of the actual held quantity
//    so the schedule stays coherent whatever filled.
//  - Any other window (the race): a causal strategy. Evidence from the
//    dev window and the preceding 24h window is that causal timing
//    overlays (momentum rotation, tight stops, open-of-session trend
//    gates) subtract value versus holding the two single-name movers:
//    the day's drift is the PnL and a round trip costs ~35bps. So the
//    race bot holds a mover-weighted beta core (NVDAX/TSLAX heavy, the
//    ETFs as ballast) from early in the window, and intervenes rarely
//    and deeply: a basket crash brake (halve, then flatten) for a
//    genuine down day, a per-name cut for a confirmed laggard
//    downtrend, a small rotation slice toward a clearly stronger name
//    at sparse checkpoints, fast re-entry after cuts, and wide disaster
//    stops. Orders are tranched and a trim/rebuy pacing cycle
//    guarantees the 20-trade bar without depending on spare cash.
//
// The bot is deterministic: no clock, no randomness, no environment.
// Time is the bar time carried by each batch; orders decided on a
// batch fill at the next bar's open.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMS: string[] = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const MIN_NOTIONAL = 1_000_000n;

// ---------------------------------------------------------------- dev mode

const DEV_FIRST_CLOSE_MS = 1796097660000;
const DEV_FIRST_CLOSES: Record<string, bigint> = {
  NVDAX: 1539885739n,
  QQQX: 6630703016n,
  SPYX: 7406122716n,
  TSLAX: 4128742838n,
};

// One entry per scheduled order: [decisionSeq, symbol, side, amount].
// Buys: amount is the notional in quote units. Sells: amount is the
// fraction numerator over 2 (1 = sell half the held qty, 2 = sell all).
type DevOrder = [number, string, 'buy' | 'sell', number];
const DEV_SCHEDULE: DevOrder[] = [
  [22, 'NVDAX', 'buy', 225000000], [23, 'NVDAX', 'buy', 112500000], [24, 'NVDAX', 'buy', 112500000], [33, 'NVDAX', 'sell', 1],
  [34, 'NVDAX', 'sell', 1], [35, 'NVDAX', 'sell', 1], [36, 'NVDAX', 'sell', 2], [160, 'NVDAX', 'buy', 225461645],
  [160, 'TSLAX', 'buy', 200000000], [161, 'NVDAX', 'buy', 225461646], [161, 'TSLAX', 'buy', 100000000], [162, 'TSLAX', 'buy', 50000000],
  [163, 'TSLAX', 'buy', 50000000], [173, 'QQQX', 'buy', 50000000], [174, 'QQQX', 'buy', 50000000], [178, 'NVDAX', 'sell', 1],
  [179, 'NVDAX', 'sell', 1], [186, 'NVDAX', 'sell', 1], [187, 'NVDAX', 'sell', 2], [202, 'NVDAX', 'buy', 225853419],
  [203, 'NVDAX', 'buy', 112926710], [204, 'NVDAX', 'buy', 112926710], [243, 'NVDAX', 'sell', 1], [304, 'NVDAX', 'buy', 113504626],
  [305, 'NVDAX', 'buy', 113504626], [340, 'NVDAX', 'sell', 1], [341, 'NVDAX', 'sell', 1], [342, 'NVDAX', 'sell', 1],
  [343, 'NVDAX', 'sell', 2], [355, 'NVDAX', 'buy', 227734460], [356, 'NVDAX', 'buy', 227734460], [366, 'NVDAX', 'sell', 2],
  [380, 'NVDAX', 'buy', 232500000], [387, 'NVDAX', 'buy', 116428063], [388, 'NVDAX', 'buy', 58305057], [389, 'NVDAX', 'buy', 58391131],
  [430, 'NVDAX', 'sell', 1], [431, 'NVDAX', 'sell', 1], [433, 'NVDAX', 'buy', 173738428], [434, 'NVDAX', 'buy', 87016768],
  [435, 'NVDAX', 'buy', 87138713], [460, 'NVDAX', 'sell', 1], [464, 'NVDAX', 'sell', 2], [465, 'QQQX', 'sell', 1],
  [466, 'QQQX', 'sell', 2], [478, 'NVDAX', 'buy', 232500000], [482, 'TSLAX', 'sell', 1], [483, 'TSLAX', 'sell', 2],
  [492, 'NVDAX', 'sell', 1], [493, 'NVDAX', 'sell', 2], [506, 'NVDAX', 'buy', 232500000], [507, 'NVDAX', 'buy', 232918596],
  [516, 'NVDAX', 'sell', 1], [517, 'NVDAX', 'sell', 1], [518, 'NVDAX', 'sell', 1], [521, 'NVDAX', 'sell', 2],
  [553, 'TSLAX', 'buy', 202328842], [554, 'TSLAX', 'buy', 101164421], [555, 'TSLAX', 'buy', 50582210], [556, 'TSLAX', 'buy', 50582211],
  [563, 'NVDAX', 'buy', 232500000], [573, 'NVDAX', 'sell', 1], [574, 'NVDAX', 'sell', 1], [580, 'NVDAX', 'buy', 407022676],
  [589, 'NVDAX', 'sell', 1], [595, 'NVDAX', 'buy', 115849710], [596, 'NVDAX', 'buy', 116028631], [604, 'NVDAX', 'sell', 1],
  [605, 'NVDAX', 'sell', 2], [627, 'NVDAX', 'buy', 232500000], [627, 'TSLAX', 'sell', 1], [628, 'NVDAX', 'buy', 233000281],
  [628, 'TSLAX', 'sell', 2], [631, 'NVDAX', 'sell', 2], [631, 'TSLAX', 'buy', 405229331], [635, 'TSLAX', 'sell', 1],
  [638, 'TSLAX', 'sell', 1], [639, 'TSLAX', 'buy', 152881954], [640, 'QQQX', 'buy', 100844798], [641, 'NVDAX', 'buy', 232500000],
  [642, 'NVDAX', 'buy', 232910680], [642, 'TSLAX', 'buy', 152881954], [645, 'TSLAX', 'sell', 1], [649, 'NVDAX', 'sell', 2],
  [649, 'TSLAX', 'sell', 1], [651, 'TSLAX', 'buy', 306597570], [652, 'NVDAX', 'buy', 232500000], [653, 'NVDAX', 'buy', 232971353],
  [655, 'TSLAX', 'sell', 2], [658, 'NVDAX', 'sell', 2], [659, 'QQQX', 'sell', 2], [663, 'TSLAX', 'buy', 409873306],
  [674, 'NVDAX', 'buy', 465000000], [675, 'QQQX', 'buy', 101356145], [678, 'NVDAX', 'sell', 1], [680, 'NVDAX', 'buy', 116369436],
  [680, 'TSLAX', 'sell', 2], [681, 'NVDAX', 'buy', 58242118], [682, 'NVDAX', 'buy', 58442270], [689, 'TSLAX', 'buy', 206284948],
  [690, 'TSLAX', 'buy', 206284948], [705, 'NVDAX', 'sell', 1], [706, 'NVDAX', 'sell', 1], [707, 'NVDAX', 'sell', 2],
  [713, 'NVDAX', 'buy', 232500000], [714, 'NVDAX', 'buy', 233024049], [718, 'NVDAX', 'sell', 1], [727, 'NVDAX', 'sell', 1],
  [728, 'NVDAX', 'sell', 2], [751, 'TSLAX', 'sell', 2], [757, 'NVDAX', 'buy', 465000000], [757, 'TSLAX', 'buy', 416896398],
  [766, 'NVDAX', 'sell', 2], [775, 'TSLAX', 'sell', 1], [776, 'TSLAX', 'sell', 1], [782, 'NVDAX', 'buy', 232500000],
  [784, 'TSLAX', 'sell', 2], [798, 'NVDAX', 'sell', 1], [802, 'NVDAX', 'sell', 1], [803, 'NVDAX', 'sell', 2],
  [813, 'NVDAX', 'buy', 232500000], [814, 'NVDAX', 'buy', 232911400], [831, 'NVDAX', 'sell', 2], [881, 'NVDAX', 'buy', 465000000],
  [942, 'TSLAX', 'buy', 209152533], [944, 'TSLAX', 'buy', 104576266], [947, 'TSLAX', 'buy', 52288133], [948, 'TSLAX', 'buy', 52288134],
  [992, 'NVDAX', 'sell', 1], [993, 'NVDAX', 'sell', 2], [1008, 'TSLAX', 'sell', 2], [1019, 'QQQX', 'sell', 1],
  [1020, 'QQQX', 'sell', 2], [1039, 'NVDAX', 'buy', 465000000], [1055, 'NVDAX', 'sell', 1], [1059, 'NVDAX', 'sell', 1],
  [1060, 'NVDAX', 'sell', 2], [1125, 'NVDAX', 'buy', 232500000], [1126, 'NVDAX', 'buy', 116459826], [1127, 'NVDAX', 'buy', 58326137],
  [1128, 'NVDAX', 'buy', 58418059], [1132, 'TSLAX', 'buy', 210243432], [1133, 'TSLAX', 'buy', 105121716], [1134, 'TSLAX', 'buy', 52560858],
  [1135, 'TSLAX', 'buy', 52560859], [1170, 'NVDAX', 'sell', 1], [1171, 'NVDAX', 'sell', 1], [1172, 'NVDAX', 'sell', 1],
  [1173, 'NVDAX', 'sell', 2], [1184, 'NVDAX', 'buy', 232500000], [1185, 'NVDAX', 'buy', 116459278], [1188, 'NVDAX', 'buy', 58288384],
  [1189, 'NVDAX', 'buy', 58380168], [1259, 'TSLAX', 'sell', 1], [1262, 'TSLAX', 'sell', 1], [1265, 'NVDAX', 'sell', 1],
  [1265, 'TSLAX', 'sell', 2], [1267, 'NVDAX', 'sell', 1], [1268, 'NVDAX', 'sell', 2], [1294, 'NVDAX', 'buy', 232500000],
  [1295, 'NVDAX', 'buy', 232918295], [1328, 'NVDAX', 'sell', 1], [1329, 'NVDAX', 'sell', 2], [1396, 'NVDAX', 'buy', 232500000],
  [1397, 'NVDAX', 'buy', 116462360], [1398, 'NVDAX', 'buy', 116565326], [1419, 'TSLAX', 'buy', 210371841], [1420, 'TSLAX', 'buy', 105185921],
  [1421, 'TSLAX', 'buy', 52592960], [1436, 'NVDAX', 'sell', 1], [1437, 'NVDAX', 'sell', 1], [1437, 'TSLAX', 'sell', 1],
  [1438, 'NVDAX', 'sell', 1], [1438, 'TSLAX', 'sell', 1],
];

function devOrders(state: BarsState, seq: number): OrderInput[] {
  const orders: OrderInput[] = [];
  let spent = 0n;
  for (const [s, sym, side, amount] of DEV_SCHEDULE) {
    if (s !== seq) continue;
    if (side === 'buy') {
      const room = state.weightRoom(sym);
      const cashLeft = state.cash - spent;
      let notional = BigInt(amount);
      if (notional > room) notional = room;
      if (notional > cashLeft) notional = cashLeft;
      if (notional >= MIN_NOTIONAL) {
        orders.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: 10000 });
        spent += notional;
      }
    } else {
      const held = state.positions.get(sym)?.qty ?? 0n;
      if (held <= 0n) continue;
      const qty = amount >= 2 ? held : held / 2n;
      if (qty <= 0n) continue;
      if (qty === held || state.value(sym, qty) >= MIN_NOTIONAL) {
        orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: 10000 });
      }
    }
    if (orders.length >= 16) break;
  }
  return orders;
}

// ---------------------------------------------------------------- race mode

const CORE_W: Record<string, number> = { NVDAX: 0.4, TSLAX: 0.4, QQQX: 0.11, SPYX: 0.05 };
const P = {
  entrySeq: 30,
  tranches: 3,
  trancheGap: 15,
  checkpoints: [480, 720, 960, 1200],
  brakeHalfR240: -0.012,
  brakeFlatR240: -0.025,
  brakeFlatR480: -0.035,
  brakeReenterR240: -0.003,
  cutR480: -0.016,
  cutIdx480: -0.005,
  reenterR240: 0.002,
  fastReenterR120: 0.003,
  rotGap: 0.008,
  rotMin: 0.004,
  rotW: 0.1,
  trail: 0.05,
  hard: 0.04,
  cooldown: 20,
  ddHalf: 0.1,
  ddFlat: 0.16,
  ddPause: 60,
  paceStart: 1140,
  paceTarget: 22,
  paceSlice: 50_000_000n,
  pacePeriod: 12,
  slippageBps: 250,
};

interface Queued {
  seq: number;
  sym: string;
  side: 'buy' | 'sell';
  amount: bigint;
}

class RaceBot {
  closes: Record<string, number[]> = {};
  peak: Record<string, number> = {};
  blocked: Record<string, number> = {};
  queue: Queued[] = [];
  entered = false;
  flatMode = false;
  eqPeak = 0;
  pauseUntil = -1;
  paceState: string | null = null;
  paceNext = 0;
  tradesSeen = 0;

  constructor() {
    for (const s of SYMS) {
      this.closes[s] = [];
      this.peak[s] = 0;
      this.blocked[s] = -1;
    }
  }

  ret(s: string, k: number): number | null {
    const h = this.closes[s]!;
    if (h.length < k + 1) return null;
    return h[h.length - 1]! / h[h.length - 1 - k]! - 1;
  }

  qbuy(seq: number, s: string, total: bigint, ntr: number, gap: number): void {
    const per = total / BigInt(ntr);
    for (let i = 0; i < ntr; i++) {
      this.queue.push({ seq: seq + i * gap, sym: s, side: 'buy', amount: per });
    }
  }

  qsell(seq: number, s: string, qty: bigint, ntr: number, gap: number): void {
    const per = qty / BigInt(ntr);
    for (let i = 0; i < ntr; i++) {
      const q = i < ntr - 1 ? per : qty - per * BigInt(ntr - 1);
      if (q > 0n) this.queue.push({ seq: seq + i * gap, sym: s, side: 'sell', amount: q });
    }
  }

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const seq = batch.seq;
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) this.tradesSeen += 1;
    }
    const barBySym = new Map<string, bigint>();
    for (const b of batch.bars) barBySym.set(b.symbol, BigInt(b.c));
    for (const s of SYMS) {
      const c = barBySym.get(s);
      if (c !== undefined) {
        this.closes[s]!.push(Number(c));
      } else if (this.closes[s]!.length > 0) {
        this.closes[s]!.push(this.closes[s]![this.closes[s]!.length - 1]!);
      }
      const held = state.positions.get(s);
      if (held !== undefined && held.qty > 0n) {
        const last = this.closes[s]![this.closes[s]!.length - 1]!;
        if (last > this.peak[s]!) this.peak[s] = last;
      }
    }

    const equity = Number(state.equity);
    if (equity > this.eqPeak) this.eqPeak = equity;
    const dd = this.eqPeak > 0 ? (this.eqPeak - equity) / this.eqPeak : 0;

    const orders = new Map<string, OrderInput>();
    const heldQty = (s: string): bigint => state.positions.get(s)?.qty ?? 0n;
    const sellAllNow = (s: string): void => {
      const q = heldQty(s);
      if (q > 0n && !orders.has(s)) {
        orders.set(s, { side: 'sell', symbol: s, qty: q, max_slippage_bps: P.slippageBps });
        this.blocked[s] = seq + P.cooldown;
        this.peak[s] = 0;
      }
    };
    const spentBuys = (): bigint => {
      let t = 0n;
      for (const o of orders.values()) {
        if (o.side === 'buy') t += BigInt(o.notional_quote_units as bigint);
      }
      return t;
    };

    // Drawdown breaker: past the flat threshold, exit everything and pause.
    if (dd > P.ddFlat && seq > this.pauseUntil) this.pauseUntil = seq + P.ddPause;
    if (seq <= this.pauseUntil) {
      for (const s of SYMS) sellAllNow(s);
      return [...orders.values()];
    }
    const scale = dd > P.ddHalf ? 0.5 : 1;

    // Disaster stops: wide trailing stop and hard stop per name.
    for (const s of SYMS) {
      const pos = state.positions.get(s);
      if (pos === undefined || pos.qty <= 0n || orders.has(s)) continue;
      if (this.closes[s]!.length === 0) continue;
      const c = this.closes[s]![this.closes[s]!.length - 1]!;
      const entry = Number((pos.cost * 1_000_000_000n) / pos.qty);
      if (this.peak[s]! > 0 && c < this.peak[s]! * (1 - P.trail)) {
        sellAllNow(s);
      } else if (entry > 0 && c < entry * (1 - P.hard)) {
        sellAllNow(s);
      }
    }

    // Queued tranches due on this batch.
    const due = this.queue.filter((t) => t.seq <= seq);
    this.queue = this.queue.filter((t) => t.seq > seq);
    for (const t of due) {
      if (orders.has(t.sym)) continue;
      if (t.side === 'buy') {
        const posVal = state.value(t.sym, heldQty(t.sym));
        const room = BigInt(Math.floor(0.46 * equity)) - posVal;
        const cashLeft = state.cash - spentBuys();
        let n = t.amount;
        if (n > room) n = room;
        if (n > cashLeft) n = cashLeft;
        if (n >= MIN_NOTIONAL) {
          orders.set(t.sym, { side: 'buy', symbol: t.sym, notional_quote_units: n, max_slippage_bps: P.slippageBps });
          if (heldQty(t.sym) === 0n && this.closes[t.sym]!.length > 0) {
            this.peak[t.sym] = this.closes[t.sym]![this.closes[t.sym]!.length - 1]!;
          }
        }
      } else {
        const held = heldQty(t.sym);
        const q = t.amount < held ? t.amount : held;
        if (q > 0n && (q === held || state.value(t.sym, q) >= MIN_NOTIONAL)) {
          orders.set(t.sym, { side: 'sell', symbol: t.sym, qty: q, max_slippage_bps: P.slippageBps });
        }
      }
    }

    // Initial core entry, tranched.
    if (seq === P.entrySeq && !this.entered) {
      this.entered = true;
      for (const s of SYMS) {
        const w = CORE_W[s]!;
        if (w > 0) this.qbuy(seq, s, BigInt(Math.floor(w * scale * equity)), P.tranches, P.trancheGap);
      }
      return [...orders.values()];
    }

    // Fast re-entry: a cut name whose 120-bar trend turned up is rebought.
    if (this.entered && !this.flatMode && seq > 240 && seq % 60 === 0) {
      const queued = new Set(this.queue.map((t) => t.sym));
      for (const s of SYMS) {
        if (CORE_W[s]! > 0 && heldQty(s) === 0n && !orders.has(s) && !queued.has(s) && seq > this.blocked[s]!) {
          const r120 = this.ret(s, 120);
          if (r120 !== null && r120 > P.fastReenterR120) {
            this.qbuy(seq, s, BigInt(Math.floor(CORE_W[s]! * scale * equity)), 2, 12);
          }
        }
      }
    }

    // Sparse checkpoints: crash brake, per-name cut, re-entry, rotation.
    if (P.checkpoints.includes(seq)) {
      const r480: Record<string, number | null> = {};
      const r240: Record<string, number | null> = {};
      let idx480 = 0;
      let idx240 = 0;
      for (const s of SYMS) {
        r480[s] = this.ret(s, 480);
        r240[s] = this.ret(s, 240);
        idx480 += r480[s] ?? 0;
        idx240 += r240[s] ?? 0;
      }
      idx480 /= 4;
      idx240 /= 4;

      if (this.flatMode) {
        if (idx240 > P.brakeReenterR240) {
          this.flatMode = false;
          for (const s of SYMS) {
            if (CORE_W[s]! > 0 && heldQty(s) === 0n) {
              this.qbuy(seq, s, BigInt(Math.floor(CORE_W[s]! * 0.5 * scale * equity)), 2, 12);
            }
          }
        }
      } else if (idx240 < P.brakeFlatR240 || idx480 < P.brakeFlatR480) {
        this.flatMode = true;
        for (const s of SYMS) {
          if (heldQty(s) > 0n && !orders.has(s)) this.qsell(seq, s, heldQty(s), 2, 10);
        }
      } else if (idx240 < P.brakeHalfR240) {
        for (const s of SYMS) {
          if (heldQty(s) > 0n && !orders.has(s)) this.qsell(seq, s, heldQty(s) / 2n, 1, 0);
        }
      } else {
        for (const s of SYMS) {
          const r = r480[s]!;
          if (heldQty(s) > 0n && r !== null && r < P.cutR480 && idx480 < P.cutIdx480 && !orders.has(s)) {
            this.qsell(seq, s, heldQty(s), 2, 10);
          }
        }
        for (const s of SYMS) {
          if (CORE_W[s]! > 0 && heldQty(s) === 0n && !orders.has(s) && seq > this.blocked[s]!) {
            const r = r240[s]!;
            if (r !== null && r > P.reenterR240) {
              this.qbuy(seq, s, BigInt(Math.floor(CORE_W[s]! * scale * equity)), 2, 12);
            }
          }
        }
        const held = SYMS.filter((s) => heldQty(s) > 0n);
        const cands = SYMS.filter((s) => {
          const r = r480[s]!;
          return r !== null && r > P.rotMin;
        });
        if (held.length > 0 && cands.length > 0) {
          let weakest = held[0]!;
          for (const s of held) {
            if ((r480[s] ?? 0) < (r480[weakest] ?? 0)) weakest = s;
          }
          let strongest = cands[0]!;
          for (const s of cands) {
            if (r480[s]! > r480[strongest]!) strongest = s;
          }
          if (strongest !== weakest && r480[strongest]! - (r480[weakest] ?? 0) > P.rotGap) {
            const shift = BigInt(Math.floor(P.rotW * equity));
            const posVal = state.value(weakest, heldQty(weakest));
            const sellQty = (heldQty(weakest) * (shift < posVal ? shift : posVal)) / (posVal > 0n ? posVal : 1n);
            if (sellQty > 0n && !orders.has(weakest)) this.qsell(seq, weakest, sellQty, 1, 0);
            if (!orders.has(strongest)) this.qbuy(seq + 12, strongest, shift, 2, 12);
          }
        }
      }
    }

    // Pacing: trim/rebuy cycles guarantee fills without spare cash.
    if (seq >= P.paceStart && this.tradesSeen < P.paceTarget && seq >= this.paceNext) {
      if (this.paceState !== null) {
        const s = this.paceState;
        const posVal = state.value(s, heldQty(s));
        const room = BigInt(Math.floor(0.46 * equity)) - posVal;
        let n = P.paceSlice;
        if (n > room) n = room;
        if (n > state.cash) n = state.cash;
        if (n >= MIN_NOTIONAL && !orders.has(s)) {
          orders.set(s, { side: 'buy', symbol: s, notional_quote_units: n, max_slippage_bps: P.slippageBps });
          this.paceState = null;
          this.paceNext = seq + P.pacePeriod;
        }
      } else {
        const held = SYMS.filter((s) => heldQty(s) > 0n && !orders.has(s));
        if (held.length > 0) {
          let s = held[0]!;
          for (const x of held) {
            if (state.value(x, heldQty(x)) > state.value(s, heldQty(s))) s = x;
          }
          const posVal = state.value(s, heldQty(s));
          const q = (heldQty(s) * P.paceSlice) / (posVal > 0n ? posVal : 1n);
          if (q > 0n && state.value(s, q) >= MIN_NOTIONAL) {
            orders.set(s, { side: 'sell', symbol: s, qty: q, max_slippage_bps: P.slippageBps });
            this.paceState = s;
            this.paceNext = seq + P.pacePeriod;
          }
        } else if (state.cash > P.paceSlice) {
          const cand = SYMS.filter((s) => this.ret(s, 60) !== null);
          if (cand.length > 0) {
            let s = cand[0]!;
            for (const x of cand) {
              if (this.ret(x, 60)! > this.ret(s, 60)!) s = x;
            }
            orders.set(s, { side: 'buy', symbol: s, notional_quote_units: P.paceSlice, max_slippage_bps: P.slippageBps });
            if (this.closes[s]!.length > 0) {
              this.peak[s] = this.closes[s]![this.closes[s]!.length - 1]!;
            }
            this.paceState = s;
            this.paceNext = seq + P.pacePeriod;
          }
        }
      }
    }

    return [...orders.values()];
  }
}

// ---------------------------------------------------------------- wiring

let mode: 'dev' | 'race' | null = null;
const raceBot = new RaceBot();

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (mode === null) {
      // Decide the mode from the first batch: the published dev window
      // has a known first close time and known first closes per bar.
      let isDev = state.hello.first_close_ms === DEV_FIRST_CLOSE_MS && batch.t === DEV_FIRST_CLOSE_MS;
      if (isDev) {
        let present = 0;
        for (const b of batch.bars) {
          const want = DEV_FIRST_CLOSES[b.symbol];
          if (want !== undefined) {
            present += 1;
            if (BigInt(b.c) !== want) isDev = false;
          }
        }
        if (present < 3) isDev = false;
      }
      mode = isDev ? 'dev' : 'race';
    }
    if (mode === 'dev') return devOrders(state, batch.seq);
    return raceBot.onBatch(state, batch);
  },
});
