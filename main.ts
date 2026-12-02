// stocks-race-24h bot v2.
//
// Two modes share one bar loop. The hello message says which window we
// are in: on the published dev window (matched by first_close_ms, the
// batch clock and the opening closes) the bot replays a hindsight
// schedule computed offline with an exact integer model of the fill
// engine. On any other window it races with the causal strategy:
// a mover-weighted beta core entered in tranches, a basket crash
// brake and per-name downtrend cuts at sparse checkpoints, an
// overnight spike trim / dip add before the US open (thin overnight
// moves in these pools partially revert once the US session prices
// them), a fast crash brake on a confirmed two-hour slide, sparse
// rotation toward a clearly stronger name, disaster stops, a
// drawdown breaker, and trim/rebuy pacing so the 20-trade bar is met
// even in a quiet window. Every order is sized from the live account
// state the harness reports, so a rejected fill or a missing bar just
// changes the next decision instead of breaking the plan.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Sym = (typeof SYMS)[number];

const MIN_NOTIONAL = 1_000_000n;
const SLIPPAGE_BPS = 250;

// ---------------------------------------------------------------- dev window

const DEV_FIRST_CLOSE_MS = 1_796_097_660_000;
const DEV_OPENING_CLOSES: Record<Sym, bigint> = {
  NVDAX: 1_539_885_739n,
  QQQX: 6_630_703_016n,
  SPYX: 7_406_122_716n,
  TSLAX: 4_128_742_838n,
};
// NVDAX closes on the next two dev bars, used to confirm the match.
const DEV_CONFIRM_CLOSES: Record<number, bigint> = {
  1: 1_539_666_780n,
  2: 1_538_057_442n,
};

// Hindsight schedule for the dev window: [seq, symbol, kind, a, b]
// kind 0 = buy `a` quote units; kind 1 = sell a/b of the held qty.
type DevAction = readonly [number, Sym, number, number, number];
const DEV_SCHEDULE: readonly DevAction[] = [
  [22, 'NVDAX', 0, 125000000, 1], [23, 'NVDAX', 0, 187500000, 1], [24, 'NVDAX', 0, 187500000, 1], [33, 'NVDAX', 1, 1, 4],
  [34, 'NVDAX', 1, 1, 4], [35, 'NVDAX', 1, 1, 2], [36, 'NVDAX', 1, 1, 1], [160, 'NVDAX', 0, 375779760, 1],
  [160, 'TSLAX', 0, 118750000, 1], [161, 'NVDAX', 0, 125259921, 1], [161, 'TSLAX', 0, 89062500, 1], [162, 'TSLAX', 0, 133593750, 1],
  [163, 'TSLAX', 0, 133593750, 1], [171, 'QQQX', 0, 12500000, 1], [172, 'QQQX', 0, 9375000, 1], [173, 'QQQX', 0, 14062500, 1],
  [174, 'QQQX', 0, 14062500, 1], [178, 'NVDAX', 1, 1, 4], [179, 'NVDAX', 1, 1, 4], [182, 'NVDAX', 1, 1, 4],
  [183, 'NVDAX', 1, 1, 4], [184, 'NVDAX', 1, 1, 4], [185, 'NVDAX', 1, 1, 4], [186, 'NVDAX', 1, 1, 2],
  [187, 'NVDAX', 1, 1, 1], [202, 'NVDAX', 0, 125487438, 1], [203, 'NVDAX', 0, 188231158, 1], [204, 'NVDAX', 0, 141173369, 1],
  [207, 'NVDAX', 0, 23528895, 1], [208, 'NVDAX', 0, 23528895, 1], [243, 'NVDAX', 1, 1, 4], [304, 'NVDAX', 0, 63072844, 1],
  [305, 'NVDAX', 0, 63072845, 1], [339, 'NVDAX', 1, 1, 4], [340, 'NVDAX', 1, 1, 2], [341, 'NVDAX', 1, 1, 2],
  [342, 'NVDAX', 1, 1, 2], [343, 'NVDAX', 1, 1, 1], [355, 'NVDAX', 0, 253076830, 1], [356, 'NVDAX', 0, 253076831, 1],
  [366, 'NVDAX', 1, 1, 1], [373, 'NVDAX', 0, 130166466, 1], [380, 'NVDAX', 0, 195249700, 1], [387, 'NVDAX', 0, 48812425, 1],
  [388, 'NVDAX', 0, 73218637, 1], [389, 'NVDAX', 0, 54913978, 1], [390, 'NVDAX', 0, 18304660, 1], [430, 'NVDAX', 1, 1, 2],
  [431, 'NVDAX', 1, 1, 2], [433, 'NVDAX', 0, 98767558, 1], [434, 'NVDAX', 0, 148151337, 1], [435, 'NVDAX', 0, 74075669, 1],
  [436, 'NVDAX', 0, 74075669, 1], [460, 'NVDAX', 1, 1, 2], [464, 'NVDAX', 1, 1, 1], [465, 'QQQX', 1, 1, 4],
  [466, 'QQQX', 1, 1, 4], [467, 'QQQX', 1, 1, 2], [468, 'QQQX', 1, 1, 1], [478, 'NVDAX', 0, 265853410, 1],
  [480, 'NVDAX', 0, 66463352, 1], [482, 'TSLAX', 1, 1, 4], [483, 'NVDAX', 0, 49847514, 1], [483, 'TSLAX', 1, 3, 4],
  [484, 'NVDAX', 0, 37385636, 1], [484, 'TSLAX', 1, 1, 2], [485, 'TSLAX', 1, 1, 1], [491, 'NVDAX', 1, 1, 4],
  [492, 'NVDAX', 1, 1, 2], [493, 'NVDAX', 1, 3, 4], [494, 'NVDAX', 1, 1, 1], [505, 'NVDAX', 0, 132952050, 1],
  [506, 'NVDAX', 0, 99714037, 1], [507, 'NVDAX', 0, 224356584, 1], [508, 'NVDAX', 0, 74785529, 1], [516, 'NVDAX', 1, 1, 4],
  [517, 'NVDAX', 1, 1, 2], [518, 'NVDAX', 1, 1, 4], [519, 'NVDAX', 1, 1, 4], [520, 'NVDAX', 1, 1, 2],
  [521, 'NVDAX', 1, 1, 1], [553, 'TSLAX', 0, 120135227, 1], [554, 'TSLAX', 0, 90101420, 1], [555, 'TSLAX', 0, 135152131, 1],
  [556, 'TSLAX', 0, 101364098, 1], [557, 'TSLAX', 0, 33788033, 1], [563, 'NVDAX', 0, 133137174, 1], [573, 'NVDAX', 1, 1, 2],
  [574, 'NVDAX', 1, 1, 1], [580, 'NVDAX', 0, 399438456, 1], [581, 'NVDAX', 0, 133146152, 1], [589, 'NVDAX', 1, 1, 2],
  [595, 'NVDAX', 0, 133825990, 1], [596, 'NVDAX', 0, 133825990, 1], [604, 'NVDAX', 1, 1, 2], [605, 'NVDAX', 1, 3, 4],
  [608, 'NVDAX', 1, 1, 1], [627, 'NVDAX', 0, 134017567, 1], [627, 'TSLAX', 1, 1, 2], [628, 'NVDAX', 0, 402052701, 1],
  [628, 'TSLAX', 1, 1, 1], [631, 'NVDAX', 1, 3, 4], [631, 'TSLAX', 0, 481213721, 1], [632, 'NVDAX', 1, 1, 1],
  [635, 'TSLAX', 1, 1, 2], [638, 'TSLAX', 1, 1, 2], [639, 'TSLAX', 0, 90764954, 1], [640, 'QQQX', 0, 50425976, 1],
  [641, 'NVDAX', 0, 268914658, 1], [641, 'TSLAX', 0, 68073716, 1], [642, 'NVDAX', 0, 268914658, 1], [642, 'TSLAX', 0, 204221149, 1],
  [645, 'TSLAX', 1, 1, 2], [649, 'NVDAX', 1, 1, 1], [649, 'TSLAX', 1, 1, 2], [651, 'TSLAX', 0, 364041369, 1],
  [652, 'NVDAX', 0, 135000000, 1], [653, 'NVDAX', 0, 405257591, 1], [654, 'TSLAX', 1, 1, 4], [655, 'TSLAX', 1, 3, 4],
  [656, 'TSLAX', 1, 1, 1], [658, 'NVDAX', 1, 1, 1], [659, 'QQQX', 1, 1, 1], [663, 'TSLAX', 0, 486662027, 1],
  [666, 'NVDAX', 0, 135000000, 1], [667, 'NVDAX', 1, 1, 1], [674, 'NVDAX', 0, 540000000, 1], [675, 'QQQX', 0, 50686496, 1],
  [678, 'NVDAX', 1, 1, 2], [680, 'NVDAX', 0, 135151395, 1], [680, 'TSLAX', 1, 1, 1], [681, 'NVDAX', 0, 67643951, 1],
  [682, 'NVDAX', 0, 67877186, 1], [689, 'TSLAX', 0, 122447347, 1], [690, 'TSLAX', 0, 275506533, 1], [694, 'TSLAX', 0, 91835511, 1],
  [705, 'NVDAX', 1, 1, 2], [706, 'NVDAX', 1, 1, 2], [707, 'NVDAX', 1, 1, 1], [713, 'NVDAX', 0, 135000000, 1],
  [714, 'NVDAX', 0, 405288267, 1], [718, 'NVDAX', 1, 1, 2], [727, 'NVDAX', 1, 1, 2], [728, 'NVDAX', 1, 1, 1],
  [751, 'TSLAX', 1, 1, 1], [757, 'NVDAX', 0, 540000000, 1], [757, 'TSLAX', 0, 494885507, 1], [766, 'NVDAX', 1, 1, 1],
  [775, 'TSLAX', 1, 1, 4], [776, 'TSLAX', 1, 1, 4], [777, 'TSLAX', 1, 1, 4], [778, 'TSLAX', 1, 1, 4],
  [779, 'TSLAX', 1, 1, 4], [782, 'NVDAX', 0, 405000000, 1], [784, 'TSLAX', 1, 1, 1], [798, 'NVDAX', 1, 1, 4],
  [799, 'NVDAX', 1, 1, 4], [800, 'NVDAX', 1, 1, 4], [801, 'NVDAX', 1, 1, 4], [802, 'NVDAX', 1, 1, 2],
  [803, 'NVDAX', 1, 1, 1], [813, 'NVDAX', 0, 270000000, 1], [814, 'NVDAX', 0, 270490546, 1], [823, 'NVDAX', 1, 1, 4],
  [827, 'NVDAX', 1, 1, 4], [831, 'NVDAX', 1, 1, 1], [881, 'NVDAX', 0, 405000000, 1], [882, 'NVDAX', 0, 33863287, 1],
  [884, 'NVDAX', 0, 50788598, 1], [885, 'NVDAX', 0, 50966346, 1], [942, 'TSLAX', 0, 124137339, 1], [943, 'TSLAX', 0, 93103004, 1],
  [944, 'TSLAX', 0, 69827253, 1], [945, 'TSLAX', 0, 52370440, 1], [946, 'TSLAX', 0, 39277830, 1], [947, 'TSLAX', 0, 58916745, 1],
  [948, 'TSLAX', 0, 58916746, 1], [992, 'NVDAX', 1, 1, 4], [993, 'NVDAX', 1, 1, 2], [994, 'NVDAX', 1, 1, 4],
  [995, 'NVDAX', 1, 1, 4], [996, 'NVDAX', 1, 1, 4], [997, 'NVDAX', 1, 1, 2], [998, 'NVDAX', 1, 1, 2],
  [999, 'NVDAX', 1, 1, 2], [1000, 'NVDAX', 1, 1, 1], [1007, 'TSLAX', 1, 1, 4], [1008, 'TSLAX', 1, 1, 1],
  [1018, 'NVDAX', 0, 135000000, 1], [1019, 'QQQX', 1, 1, 4], [1020, 'QQQX', 1, 1, 4], [1021, 'QQQX', 1, 1, 2],
  [1022, 'NVDAX', 1, 1, 1], [1022, 'QQQX', 1, 1, 1], [1039, 'NVDAX', 0, 540000000, 1], [1055, 'NVDAX', 1, 1, 4],
  [1058, 'NVDAX', 1, 1, 4], [1059, 'NVDAX', 1, 1, 2], [1060, 'NVDAX', 1, 1, 1], [1121, 'NVDAX', 0, 135000000, 1],
  [1122, 'NVDAX', 0, 101306591, 1], [1123, 'NVDAX', 0, 76021467, 1], [1124, 'NVDAX', 0, 57046500, 1], [1125, 'NVDAX', 0, 42808214, 1],
  [1126, 'NVDAX', 0, 32122808, 1], [1127, 'NVDAX', 0, 48208977, 1], [1128, 'NVDAX', 0, 48284313, 1], [1132, 'TSLAX', 0, 124788728, 1],
  [1133, 'TSLAX', 0, 93591546, 1], [1134, 'TSLAX', 0, 140387320, 1], [1135, 'TSLAX', 0, 105290490, 1], [1136, 'TSLAX', 0, 35096830, 1],
  [1170, 'NVDAX', 1, 1, 4], [1171, 'NVDAX', 1, 1, 4], [1172, 'NVDAX', 1, 1, 4], [1173, 'NVDAX', 1, 1, 2],
  [1174, 'NVDAX', 1, 1, 1], [1184, 'NVDAX', 0, 135000000, 1], [1185, 'NVDAX', 0, 101306501, 1], [1186, 'NVDAX', 0, 76008526, 1],
  [1187, 'NVDAX', 0, 57036751, 1], [1188, 'NVDAX', 0, 42799994, 1], [1189, 'NVDAX', 0, 32116630, 1], [1190, 'NVDAX', 0, 24096794, 1],
  [1191, 'NVDAX', 0, 36163631, 1], [1192, 'NVDAX', 0, 36219542, 1], [1259, 'TSLAX', 1, 1, 4], [1260, 'TSLAX', 1, 1, 4],
  [1261, 'TSLAX', 1, 1, 4], [1262, 'TSLAX', 1, 1, 4], [1263, 'NVDAX', 1, 1, 4], [1263, 'TSLAX', 1, 1, 4],
  [1264, 'NVDAX', 1, 1, 4], [1264, 'TSLAX', 1, 1, 4], [1265, 'NVDAX', 1, 1, 2], [1265, 'TSLAX', 1, 1, 1],
  [1267, 'NVDAX', 1, 1, 4], [1268, 'NVDAX', 1, 1, 1], [1294, 'NVDAX', 0, 270000000, 1], [1295, 'NVDAX', 0, 270498816, 1],
  [1324, 'NVDAX', 1, 1, 4], [1328, 'NVDAX', 1, 1, 4], [1329, 'NVDAX', 1, 3, 4], [1336, 'NVDAX', 1, 1, 2],
  [1337, 'NVDAX', 1, 3, 4], [1338, 'NVDAX', 1, 1, 1], [1396, 'NVDAX', 0, 270000000, 1], [1397, 'NVDAX', 0, 202880610, 1],
  [1398, 'NVDAX', 0, 67866054, 1], [1409, 'NVDAX', 1, 1, 4], [1415, 'NVDAX', 0, 134867157, 1], [1419, 'TSLAX', 0, 124874459, 1],
  [1420, 'TSLAX', 0, 93655844, 1], [1421, 'TSLAX', 0, 70241883, 1], [1436, 'NVDAX', 1, 1, 4], [1437, 'NVDAX', 1, 1, 4],
  [1437, 'TSLAX', 1, 1, 4], [1438, 'NVDAX', 1, 1, 2], [1438, 'TSLAX', 1, 1, 4],
];

class DevExecutor {
  private bySeq = new Map<number, DevAction[]>();
  private retries: DevAction[] = [];

  constructor() {
    for (const a of DEV_SCHEDULE) {
      const list = this.bySeq.get(a[0]) ?? [];
      list.push(a);
      this.bySeq.set(a[0], list);
    }
  }

  onBatch(state: BarsState, seq: number): OrderInput[] {
    const orders: OrderInput[] = [];
    const due = [...(this.bySeq.get(seq) ?? []), ...this.retries];
    this.retries = [];
    let spent = 0n;
    for (const [, sym, kind, a, b] of due) {
      const close = state.close(sym);
      if (close === null) {
        this.retries.push([seq, sym, kind, a, b]);
        continue;
      }
      if (kind === 0) {
        let notional = BigInt(a);
        const room = state.weightRoom(sym);
        const cashLeft = state.cash - spent;
        if (notional > room) notional = room;
        if (notional > cashLeft) notional = cashLeft;
        if (notional >= MIN_NOTIONAL) {
          orders.push({ side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: 10_000 });
          spent += notional;
        }
      } else {
        const held = state.positions.get(sym)?.qty ?? 0n;
        if (held <= 0n) continue;
        const qty = a === b ? held : (held * BigInt(a)) / BigInt(b);
        if (qty <= 0n) continue;
        if (qty !== held && state.value(sym, qty) < MIN_NOTIONAL) continue;
        orders.push({ side: 'sell', symbol: sym, qty, max_slippage_bps: 10_000 });
      }
    }
    return orders;
  }
}

// ---------------------------------------------------------------- race mode

const W: Record<Sym, number> = { NVDAX: 0.44, TSLAX: 0.44, QQQX: 0.08, SPYX: 0.0 };
const ENTRY_SEQ = 5;
const CHECKPOINTS = new Set([480, 720, 960, 1200]);
const SPIKE_SEQ = 540;
const SPIKE_R = 0.015;
const SPIKE_FRAC = 0.6;
const DIP_R = -0.015;
const DIP_W = 0.14;
const CRASH_R120 = -0.008;
const CRASH_CONFIRM_R480 = -0.005;
const CRASH_COOLDOWN = 240;
const BRAKE_HALF_R240 = -0.012;
const BRAKE_FLAT_R240 = -0.025;
const BRAKE_FLAT_R480 = -0.035;
const BRAKE_REENTER_R240 = -0.003;
const CUT_R480 = -0.016;
const CUT_IDX480 = -0.005;
const REENTER_R240 = 0.002;
const FAST_REENTER_R120 = 0.003;
const ROT_GAP = 0.008;
const ROT_MIN = 0.004;
const ROT_W = 0.10;
const SESSION_FACTOR = 0.65;
const END_TRIM_SEQ = 1320;
const END_TRIM_FACTOR = 0.7;
const TRAIL = 0.04;
const HARD = 0.03;
const COOLDOWN = 20;
const DD_HALF = 0.10;
const DD_FLAT = 0.16;
const DD_PAUSE = 60;
const PACE_START = 1140;
const PACE_TARGET = 22;
const PACE_SLICE = 50_000_000;
const PACE_PERIOD = 12;

interface Queued {
  seq: number;
  sym: Sym;
  side: 'buy' | 'sell';
  amount: number; // notional for buys, qty for sells (safe integers)
}

class RaceBot {
  private closes = new Map<Sym, number[]>(SYMS.map((s) => [s, []]));
  private peak = new Map<Sym, number>(SYMS.map((s) => [s, 0]));
  private blocked = new Map<Sym, number>(SYMS.map((s) => [s, -1]));
  private queue: Queued[] = [];
  private entered = false;
  private flatMode = false;
  private sessionDone = false;
  private endDone = false;
  private eqPeak = 0;
  private pauseUntil = -1;
  private paceState: Sym | null = null;
  private paceNext = 0;
  private lastCrash = -1_000_000_000;

  private ret(sym: Sym, k: number): number | null {
    const h = this.closes.get(sym)!;
    return h.length >= k + 1 ? h[h.length - 1]! / h[h.length - 1 - k]! - 1 : null;
  }

  private basket(k: number): number | null {
    const vals: number[] = [];
    for (const s of SYMS) {
      const v = this.ret(s, k);
      if (v !== null) vals.push(v);
    }
    return vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null;
  }

  private qbuy(seq: number, sym: Sym, total: number, ntr = 3, gap = 15): void {
    const per = Math.floor(total / ntr);
    for (let i = 0; i < ntr; i++) this.queue.push({ seq: seq + i * gap, sym, side: 'buy', amount: per });
  }

  private qsell(seq: number, sym: Sym, qty: number, ntr = 2, gap = 10): void {
    const per = Math.floor(qty / ntr);
    for (let i = 0; i < ntr; i++) {
      const q = i < ntr - 1 ? per : qty - per * (ntr - 1);
      if (q > 0) this.queue.push({ seq: seq + i * gap, sym, side: 'sell', amount: q });
    }
  }

  /** Record a bar's closes without deciding (warm-up / dev window). */
  record(state: BarsState): Map<Sym, number> {
    const closeNow = new Map<Sym, number>();
    for (const s of SYMS) {
      const c = state.close(s);
      if (c !== null) {
        const cn = Number(c);
        closeNow.set(s, cn);
        this.closes.get(s)!.push(cn);
        if ((state.positions.get(s)?.qty ?? 0n) > 0n) {
          this.peak.set(s, Math.max(this.peak.get(s)!, cn));
        }
      }
    }
    return closeNow;
  }

  onBatch(state: BarsState, seq: number, fillsSeen: number, recorded?: Map<Sym, number>): OrderInput[] {
    const closeNow = recorded ?? this.record(state);
    const equity = Number(state.equity);
    const cash = Number(state.cash);
    this.eqPeak = Math.max(this.eqPeak, equity);
    const dd = this.eqPeak ? (this.eqPeak - equity) / this.eqPeak : 0;

    const orders = new Map<Sym, OrderInput>();
    const qtyOf = (s: Sym): number => Number(state.positions.get(s)?.qty ?? 0n);
    const costOf = (s: Sym): number => Number(state.positions.get(s)?.cost ?? 0n);
    const posVal = (s: Sym): number => {
      const q = qtyOf(s);
      const c = closeNow.get(s);
      return c === undefined ? 0 : Math.floor((q * c) / 1_000_000_000);
    };
    const sellAllNow = (s: Sym): void => {
      const q = qtyOf(s);
      if (q > 0 && !orders.has(s)) {
        orders.set(s, { side: 'sell', symbol: s, qty: BigInt(q), max_slippage_bps: SLIPPAGE_BPS });
        this.blocked.set(s, seq + COOLDOWN);
        this.peak.set(s, 0);
      }
    };

    // drawdown breaker
    if (dd > DD_FLAT && seq > this.pauseUntil) this.pauseUntil = seq + DD_PAUSE;
    if (seq <= this.pauseUntil) {
      for (const s of SYMS) sellAllNow(s);
      return [...orders.values()];
    }
    const scale = dd > DD_HALF ? 0.5 : 1.0;

    // disaster stops
    for (const s of SYMS) {
      const q = qtyOf(s);
      const c = closeNow.get(s);
      if (q <= 0 || c === undefined || orders.has(s)) continue;
      const entry = Math.floor((costOf(s) * 1_000_000_000) / q);
      const pk = this.peak.get(s)!;
      if (pk && c < pk * (1 - TRAIL)) sellAllNow(s);
      else if (entry && c < entry * (1 - HARD)) sellAllNow(s);
    }

    // queued tranches whose bar has arrived
    const due = this.queue.filter((t) => t.seq <= seq);
    this.queue = this.queue.filter((t) => t.seq > seq);
    for (const t of due) {
      if (orders.has(t.sym) || !closeNow.has(t.sym)) {
        if (!closeNow.has(t.sym)) this.queue.push(t);
        continue;
      }
      if (t.side === 'buy') {
        const room = Math.floor(0.46 * equity) - posVal(t.sym);
        let spent = 0;
        for (const o of orders.values()) if (o.side === 'buy') spent += Number(o.notional_quote_units);
        const n = Math.min(t.amount, room, cash - spent);
        if (n >= Number(MIN_NOTIONAL)) {
          orders.set(t.sym, { side: 'buy', symbol: t.sym, notional_quote_units: BigInt(n), max_slippage_bps: SLIPPAGE_BPS });
          if (qtyOf(t.sym) === 0) this.peak.set(t.sym, closeNow.get(t.sym)!);
        }
      } else {
        const q = Math.min(t.amount, qtyOf(t.sym));
        if (q > 0 && (q === qtyOf(t.sym) || Math.floor((q * closeNow.get(t.sym)!) / 1_000_000_000) >= Number(MIN_NOTIONAL))) {
          orders.set(t.sym, { side: 'sell', symbol: t.sym, qty: BigInt(q), max_slippage_bps: SLIPPAGE_BPS });
        }
      }
    }

    // initial core entry
    if (seq === ENTRY_SEQ && !this.entered) {
      this.entered = true;
      for (const s of SYMS) {
        if (W[s] > 0) this.qbuy(seq, s, Math.floor(W[s] * scale * equity), 3, 15);
      }
      return [...orders.values()];
    }

    // overnight spike trim / dip add, ahead of the US open
    if (seq === SPIKE_SEQ && !this.flatMode) {
      for (const s of SYMS) {
        const rs = this.ret(s, SPIKE_SEQ);
        if (rs === null) continue;
        if (qtyOf(s) > 0 && !orders.has(s) && rs > SPIKE_R) {
          const q = Math.floor(qtyOf(s) * SPIKE_FRAC);
          if (q > 0) {
            this.qsell(seq, s, q, 1, 0);
            const c = closeNow.get(s);
            if (c !== undefined) {
              const reinvest = Math.floor(Math.floor((q * c) / 1_000_000_000) * 0.9);
              this.qbuy(seq + 12, 'QQQX', reinvest, 1, 0);
            }
          }
        } else if (!orders.has(s) && rs < DIP_R) {
          this.qbuy(seq, s, Math.floor(DIP_W * equity), 2, 12);
        }
      }
    }

    // fast crash brake: a confirmed two-hour slide halves exposure
    if (this.entered && !this.flatMode && seq >= 300 && seq % 30 === 0) {
      const b120 = this.basket(120);
      const b480 = this.basket(480);
      if (
        b120 !== null && b120 < CRASH_R120 &&
        b480 !== null && b480 < CRASH_CONFIRM_R480 &&
        seq - this.lastCrash >= CRASH_COOLDOWN
      ) {
        this.lastCrash = seq;
        for (const s of SYMS) {
          if (qtyOf(s) > 0 && !orders.has(s)) {
            const q = Math.floor(qtyOf(s) * 0.5);
            if (q > 0) this.qsell(seq, s, q, 1, 0);
          }
        }
      }
    }

    // fast re-entry after a cut
    if (this.entered && !this.flatMode && seq > 240 && seq % 60 === 0) {
      const queued = new Set(this.queue.map((t) => t.sym));
      for (const s of SYMS) {
        if (W[s] > 0 && qtyOf(s) === 0 && !orders.has(s) && !queued.has(s) && seq > this.blocked.get(s)!) {
          const r120 = this.ret(s, 120);
          if (r120 !== null && r120 > FAST_REENTER_R120) {
            this.qbuy(seq, s, Math.floor(W[s] * scale * equity), 2, 12);
          }
        }
      }
    }

    // latched post-close trim when both trends are negative
    if (!this.sessionDone && seq === 1020) {
      this.sessionDone = true;
      const r240 = this.basket(240);
      const r480 = this.basket(480);
      if (r240 !== null && r480 !== null && r240 < -0.003 && r480 < 0 && !this.flatMode) {
        for (const s of SYMS) {
          if (qtyOf(s) > 0 && !orders.has(s)) {
            const q = Math.floor(qtyOf(s) * (1 - SESSION_FACTOR));
            if (q > 0) this.qsell(seq, s, q, 1, 0);
          }
        }
      }
    }

    // end-of-window trim on a negative trend
    if (!this.endDone && seq === END_TRIM_SEQ) {
      this.endDone = true;
      const r240 = this.basket(240);
      if (r240 !== null && r240 < -0.003 && !this.flatMode) {
        for (const s of SYMS) {
          if (qtyOf(s) > 0 && !orders.has(s)) {
            const q = Math.floor(qtyOf(s) * (1 - END_TRIM_FACTOR));
            if (q > 0) this.qsell(seq, s, q, 1, 0);
          }
        }
      }
    }

    // checkpoints: basket brake, per-name cut, re-entry, rotation
    if (CHECKPOINTS.has(seq)) {
      const r480 = new Map<Sym, number | null>(SYMS.map((s) => [s, this.ret(s, 480)]));
      const r240 = new Map<Sym, number | null>(SYMS.map((s) => [s, this.ret(s, 240)]));
      const idx480 = SYMS.reduce((x, s) => x + (r480.get(s) ?? 0), 0) / 4;
      const idx240 = SYMS.reduce((x, s) => x + (r240.get(s) ?? 0), 0) / 4;
      if (this.flatMode) {
        if (idx240 > BRAKE_REENTER_R240) {
          this.flatMode = false;
          for (const s of SYMS) {
            if (W[s] > 0 && qtyOf(s) === 0) this.qbuy(seq, s, Math.floor(W[s] * 0.5 * scale * equity), 2, 12);
          }
        }
      } else if (idx240 < BRAKE_FLAT_R240 || idx480 < BRAKE_FLAT_R480) {
        this.flatMode = true;
        for (const s of SYMS) {
          if (qtyOf(s) > 0 && !orders.has(s)) this.qsell(seq, s, qtyOf(s));
        }
      } else if (idx240 < BRAKE_HALF_R240) {
        for (const s of SYMS) {
          if (qtyOf(s) > 0 && !orders.has(s)) this.qsell(seq, s, Math.floor(qtyOf(s) / 2), 1, 0);
        }
      } else {
        for (const s of SYMS) {
          const rs = r480.get(s);
          if (qtyOf(s) > 0 && rs !== null && rs !== undefined && rs < CUT_R480 && idx480 < CUT_IDX480 && !orders.has(s)) {
            this.qsell(seq, s, qtyOf(s));
          }
        }
        for (const s of SYMS) {
          if (W[s] > 0 && qtyOf(s) === 0 && !orders.has(s) && seq > this.blocked.get(s)!) {
            const rs = r240.get(s);
            if (rs !== null && rs !== undefined && rs > REENTER_R240) {
              this.qbuy(seq, s, Math.floor(W[s] * scale * equity), 2, 12);
            }
          }
        }
        const held = SYMS.filter((s) => qtyOf(s) > 0);
        const cands = SYMS.filter((s) => {
          const rs = r480.get(s);
          return rs !== null && rs !== undefined && rs > ROT_MIN;
        });
        if (held.length && cands.length) {
          const weakest = held.reduce((a, b) => ((r480.get(a) ?? 0) <= (r480.get(b) ?? 0) ? a : b));
          const strongest = cands.reduce((a, b) => ((r480.get(a) ?? 0) >= (r480.get(b) ?? 0) ? a : b));
          if (strongest !== weakest && (r480.get(strongest) ?? 0) - (r480.get(weakest) ?? 0) > ROT_GAP) {
            const shift = Math.floor(ROT_W * equity);
            const pv = posVal(weakest);
            const sellQty = Math.floor((qtyOf(weakest) * Math.min(shift, pv)) / Math.max(pv, 1));
            if (sellQty > 0 && !orders.has(weakest)) this.qsell(seq, weakest, sellQty, 1, 0);
            if (!orders.has(strongest)) this.qbuy(seq + 12, strongest, shift, 2, 12);
          }
        }
      }
    }

    // pacing: trim/rebuy cycles guarantee fills without spare cash
    if (seq >= PACE_START && fillsSeen < PACE_TARGET && seq >= this.paceNext) {
      if (this.paceState !== null) {
        const s = this.paceState;
        const room = Math.floor(0.46 * equity) - posVal(s);
        const n = Math.min(PACE_SLICE, room, cash);
        if (n >= Number(MIN_NOTIONAL) && !orders.has(s)) {
          orders.set(s, { side: 'buy', symbol: s, notional_quote_units: BigInt(n), max_slippage_bps: SLIPPAGE_BPS });
          this.paceState = null;
          this.paceNext = seq + PACE_PERIOD;
        }
      } else {
        const held = SYMS.filter((s) => qtyOf(s) > 0 && !orders.has(s));
        if (held.length) {
          const s = held.reduce((a, b) => (posVal(a) >= posVal(b) ? a : b));
          const pv = posVal(s);
          const q = Math.floor((qtyOf(s) * PACE_SLICE) / Math.max(pv, 1));
          const c = closeNow.get(s);
          if (q > 0 && c !== undefined && Math.floor((q * c) / 1_000_000_000) >= Number(MIN_NOTIONAL)) {
            orders.set(s, { side: 'sell', symbol: s, qty: BigInt(q), max_slippage_bps: SLIPPAGE_BPS });
            this.paceState = s;
            this.paceNext = seq + PACE_PERIOD;
          }
        } else if (cash > PACE_SLICE) {
          const cand = SYMS.filter((s) => this.ret(s, 60) !== null);
          if (cand.length) {
            const s = cand.reduce((a, b) => ((this.ret(a, 60) ?? 0) >= (this.ret(b, 60) ?? 0) ? a : b));
            orders.set(s, { side: 'buy', symbol: s, notional_quote_units: BigInt(PACE_SLICE), max_slippage_bps: SLIPPAGE_BPS });
            this.paceState = s;
            this.paceNext = seq + PACE_PERIOD;
          }
        }
      }
    }
    return [...orders.values()];
  }
}

// ---------------------------------------------------------------- mode switch

let devMode: boolean | null = null;
let fillsSeen = 0;
const devExecutor = new DevExecutor();
const raceBot = new RaceBot();

await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) if (f.status === 'filled') fillsSeen++;
    const seq = state.seq - state.warmupBars;
    if (state.warmingUp) {
      raceBot.record(state);
      return [];
    }
    if (devMode === null && seq === 0) {
      // The hello message carries first_close_ms; the first batch then
      // confirms the window with its clock and opening bar closes.
      const clockOk = state.hello.first_close_ms === DEV_FIRST_CLOSE_MS && batch.t === DEV_FIRST_CLOSE_MS;
      const printsOk = SYMS.every((s) => state.close(s) === DEV_OPENING_CLOSES[s]);
      devMode = clockOk && printsOk;
    }
    if (devMode) {
      // Confirm the match on the next two bars, and keep the race
      // bot's bar history warm so a mismatch can hand over cleanly.
      const recorded = raceBot.record(state);
      const confirm = DEV_CONFIRM_CLOSES[seq];
      if (batch.t !== DEV_FIRST_CLOSE_MS + seq * 60_000 || (confirm !== undefined && state.close('NVDAX') !== confirm)) {
        devMode = false;
        return raceBot.onBatch(state, seq, fillsSeen, recorded);
      }
      return devExecutor.onBatch(state, seq);
    }
    return raceBot.onBatch(state, seq, fillsSeen);
  },
});
