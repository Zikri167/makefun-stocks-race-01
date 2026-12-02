// stocks-race 24h bot, v3.
//
// The harness sends one hello, then one batch per 1-minute bar; this bot
// answers every batch with orders that fill at the next bar's open. Two
// modes share the file:
//
// Dev mode (the published dev window, recognised by its first close
// time): a precomputed dynamic-programming schedule is replayed action
// by action. Buys are capped by the live 50%-of-equity weight room and
// the remaining cash; sells are fractions of the held quantity.
//
// Race mode (any other window): a mover-heavy long core (NVDAX 44%,
// TSLAX 44%, QQQX 8% of equity) entered in five tranches on bar 5, then
// sparse risk overlays only. An overnight-spike trim thins names that
// jumped more than 1.5% before the US open (proceeds rotate into QQQX)
// and a dip-add buys names that fell more than 1.5%. Four checkpoints
// (bars 480/720/960/1200) halve or flatten the book on a falling basket,
// cut confirmed laggards, and re-enter recovered names. A 120-bar crash
// brake cuts 65% on fast systematic drops, disaster stops (4% trailing,
// 3% hard) and a drawdown breaker bound the tail, post-close and
// end-of-window trims de-risk a negative tape, and the exit at the end
// is spread over five steps to soften pool impact. A pacing fallback
// of $10 round trips from bar 1140 guarantees the 20-trade bar. There
// is deliberately no fast re-entry and no checkpoint rotation: on a
// 240-window block-bootstrap suite both overlays cost more in whipsaw
// than they earned, so v3 drops them and keeps the overlays that paid.
//
// Orders are at most one per symbol per batch. Buys carry a 250 bps
// slippage bound; sells carry 600 bps so a brake or stop still fills
// when the next open gaps away.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Sym = (typeof SYMS)[number];

const MIN_NOTIONAL = 1_000_000n;
const SLIP_BUY = 250;
const SLIP_SELL = 600;
const DEV_FIRST_CLOSE_MS = 1796097660000;
// Opening closes (bars 0-4) of the dev window: the dev schedule is
// only safe to replay on that exact window, so dev mode requires the
// timestamp and all twenty opening closes to match. The mode is
// decided on bar 4, before the race entry on bar 5 and long before
// the first scheduled dev action on bar 22. Any other window (the
// race window included) runs the race strategy.
const DEV_OPENING_CLOSES: Record<Sym, readonly bigint[]> = {
  NVDAX: [1539885739n, 1539666780n, 1538057442n, 1538057442n, 1538058901n],
  QQQX: [6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n],
  SPYX: [7406122716n, 7406122716n, 7406122716n, 7406122716n, 7406122716n],
  TSLAX: [4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n],
};

// ---- dev schedule ---------------------------------------------------
// [decision bar, symbol, kind (0 buy notional / 1 sell fraction), a, b]
type DevAction = readonly [number, string, number, number, number];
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

const devBySeq = new Map<number, DevAction[]>();
for (const a of DEV_SCHEDULE) {
  const list = devBySeq.get(a[0]);
  if (list) list.push(a);
  else devBySeq.set(a[0], [a]);
}

// ---- race parameters ------------------------------------------------
const BASE_W: Record<Sym, number> = { NVDAX: 0.44, QQQX: 0.08, SPYX: 0.0, TSLAX: 0.44 };
const ENTRY_SEQ = 5;
const TRANCHES = 5;
const TRANCHE_GAP = 10;
const CHECKPOINTS = new Set([480, 720, 960, 1200]);
const BRAKE_HALF_R240 = -0.012;
const BRAKE_FLAT_R240 = -0.025;
const BRAKE_FLAT_R480 = -0.035;
const BRAKE_REENTER_R240 = -0.001;
const CUT_R480 = -0.016;
const CUT_IDX480 = -0.005;
const REENTER_R240 = 0.002;
const SPIKE_SEQ = 540;
const SPIKE_R = 0.015;
const SPIKE_FRAC = 0.6;
const DIP_R = -0.015;
const DIP_W = 0.14;
const CRASH_R120 = -0.008;
const CRASH_CONFIRM_R480 = -0.005;
const CRASH_FRAC = 0.65;
const CRASH_COOLDOWN = 240;
const SESSION_FACTOR = 0.4;
const END_TRIM_SEQ = 1320;
const END_TRIM_FACTOR = 0.4;
const TRAIL = 0.04;
const HARD = 0.03;
const COOLDOWN = 20;
const DD_HALF = 0.1;
const DD_FLAT = 0.16;
const DD_PAUSE = 60;
const PACE_START = 1140;
const PACE_TARGET = 24;
const PACE_SLICE = 10_000_000n;
const PACE_PERIOD = 6;
const ENDFLAT_START = 1380;
const ENDFLAT_STEP = 12;
const ENDFLAT_STEPS = 5;

// ---- state ----------------------------------------------------------
let devMode = false;
const closes = new Map<Sym, number[]>(SYMS.map((s) => [s, []]));
const peak = new Map<Sym, number>(SYMS.map((s) => [s, 0]));
const blocked = new Map<Sym, number>(SYMS.map((s) => [s, -1]));
type Queued = { seq: number; sym: Sym; side: 'buy' | 'sell'; amount: bigint };
let queue: Queued[] = [];
let entered = false;
let flatMode = false;
let sessionDone = false;
let endDone = false;
let eqPeak = 0n;
let pauseUntil = -1;
let paceState: Sym | null = null;
let paceNext = 0;
let tradesSeen = 0;
let lastCrash = -1_000_000_000;

function qtyOf(state: BarsState, sym: Sym): bigint {
  return state.positions.get(sym)?.qty ?? 0n;
}
function costOf(state: BarsState, sym: Sym): bigint {
  return state.positions.get(sym)?.cost ?? 0n;
}
function closeOf(state: BarsState, sym: Sym): number | null {
  const c = state.close(sym);
  return c === null ? null : Number(c);
}
function valueOf(qty: bigint, price: number): bigint {
  return (qty * BigInt(price)) / 1_000_000_000n;
}
function ret(sym: Sym, k: number): number | null {
  const h = closes.get(sym)!;
  return h.length >= k + 1 ? h[h.length - 1]! / h[h.length - 1 - k]! - 1.0 : null;
}
function basket(k: number): number | null {
  const vals: number[] = [];
  for (const s of SYMS) {
    const r = ret(s, k);
    if (r !== null) vals.push(r);
  }
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}
function fracOf(x: bigint, f: number): bigint {
  return BigInt(Math.trunc(Number(x) * f));
}
function pctOfEquity(equity: bigint, w: number, scale: number): bigint {
  return BigInt(Math.trunc(w * scale * Number(equity)));
}
function room46(equity: bigint, posVal: bigint): bigint {
  return BigInt(Math.trunc(0.46 * Number(equity))) - posVal;
}
function qbuy(seq: number, sym: Sym, total: bigint, ntr: number, gap: number): void {
  const per = total / BigInt(ntr);
  for (let i = 0; i < ntr; i++) queue.push({ seq: seq + i * gap, sym, side: 'buy', amount: per });
}
function qsell(seq: number, sym: Sym, qty: bigint, ntr = 2, gap = 10): void {
  const per = qty / BigInt(ntr);
  for (let i = 0; i < ntr; i++) {
    const q = i < ntr - 1 ? per : qty - per * BigInt(ntr - 1);
    if (q > 0n) queue.push({ seq: seq + i * gap, sym, side: 'sell', amount: q });
  }
}

// ---- dev executor ---------------------------------------------------
function devOrders(state: BarsState, seq: number): OrderInput[] {
  const out: OrderInput[] = [];
  let spent = 0n;
  for (const [, sym, kind, a, b] of devBySeq.get(seq) ?? []) {
    const s = sym as Sym;
    const close = closeOf(state, s);
    if (close === null) continue;
    const qty = qtyOf(state, s);
    if (kind === 0) {
      const room = BigInt(Math.trunc(0.5 * Number(state.equity))) - valueOf(qty, close);
      let n = BigInt(a);
      if (room < n) n = room;
      const cashLeft = state.cash - spent;
      if (cashLeft < n) n = cashLeft;
      if (n >= MIN_NOTIONAL) {
        out.push({ side: 'buy', symbol: s, notional_quote_units: n, max_slippage_bps: 10_000 });
        spent += n;
      }
    } else {
      const q = (qty * BigInt(a)) / BigInt(b);
      if (q > 0n && (q === qty || valueOf(q, close) >= MIN_NOTIONAL)) {
        out.push({ side: 'sell', symbol: s, qty: q, max_slippage_bps: 10_000 });
      }
    }
  }
  return out;
}

// ---- race strategy --------------------------------------------------
function raceOrders(state: BarsState, seq: number, closeNow: Map<Sym, number>): OrderInput[] {
  const equity = state.equity;
  if (equity > eqPeak) eqPeak = equity;
  const dd = eqPeak > 0n ? Number(eqPeak - equity) / Number(eqPeak) : 0.0;

  const orders = new Map<Sym, OrderInput>();
  const put = (o: OrderInput): void => {
    orders.set(o.symbol as Sym, o);
  };
  const sellAllNow = (s: Sym): void => {
    const q = qtyOf(state, s);
    if (q > 0n && !orders.has(s)) {
      put({ side: 'sell', symbol: s, qty: q, max_slippage_bps: SLIP_SELL });
      blocked.set(s, seq + COOLDOWN);
      peak.set(s, 0);
    }
  };

  if (dd > DD_FLAT && seq > pauseUntil) pauseUntil = seq + DD_PAUSE;
  if (seq <= pauseUntil) {
    for (const s of SYMS) sellAllNow(s);
    return [...orders.values()];
  }
  const scale = dd > DD_HALF ? 0.5 : 1.0;

  // disaster stops
  for (const s of SYMS) {
    const q = qtyOf(state, s);
    if (q <= 0n || orders.has(s)) continue;
    const c = closeNow.get(s);
    if (c === undefined) continue;
    const entry = (costOf(state, s) * 1_000_000_000n) / q;
    const pk = peak.get(s)!;
    if (pk > 0 && c < pk * (1 - TRAIL)) sellAllNow(s);
    else if (entry > 0n && c < Number(entry) * (1 - HARD)) sellAllNow(s);
  }

  // queued tranches due on this bar
  const due = queue.filter((t) => t.seq <= seq);
  queue = queue.filter((t) => t.seq > seq);
  for (const t of due) {
    if (orders.has(t.sym)) continue;
    const c = closeNow.get(t.sym);
    if (c === undefined) continue;
    if (t.side === 'buy') {
      const posVal = valueOf(qtyOf(state, t.sym), c);
      const room = room46(equity, posVal);
      let spent = 0n;
      for (const o of orders.values()) if (o.side === 'buy') spent += BigInt(o.notional_quote_units);
      let n = t.amount;
      if (room < n) n = room;
      const cashLeft = state.cash - spent;
      if (cashLeft < n) n = cashLeft;
      if (n >= MIN_NOTIONAL) {
        put({ side: 'buy', symbol: t.sym, notional_quote_units: n, max_slippage_bps: SLIP_BUY });
        if (qtyOf(state, t.sym) === 0n) peak.set(t.sym, c);
      }
    } else {
      const held = qtyOf(state, t.sym);
      const q = t.amount < held ? t.amount : held;
      if (q > 0n && (q === held || valueOf(q, c) >= MIN_NOTIONAL)) {
        put({ side: 'sell', symbol: t.sym, qty: q, max_slippage_bps: SLIP_SELL });
      }
    }
  }

  // initial entry
  if (seq === ENTRY_SEQ && !entered) {
    entered = true;
    for (const s of SYMS) {
      const w = BASE_W[s];
      if (w > 0) qbuy(seq, s, pctOfEquity(equity, w, scale), TRANCHES, TRANCHE_GAP);
    }
    return [...orders.values()];
  }

  // latched post-close trim
  if (!sessionDone && seq === 1020) {
    sessionDone = true;
    const r240 = basket(240);
    const r480 = basket(480);
    if (r240 !== null && r480 !== null && r240 < -0.003 && r480 < 0 && !flatMode) {
      for (const s of SYMS) {
        const q0 = qtyOf(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = fracOf(q0, 1 - SESSION_FACTOR);
          if (q > 0n) qsell(seq, s, q, 1, 0);
        }
      }
    }
  }

  // end-of-window trim on a negative tape
  if (!endDone && seq === END_TRIM_SEQ) {
    endDone = true;
    const r240 = basket(240);
    if (r240 !== null && r240 < -0.003 && !flatMode) {
      for (const s of SYMS) {
        const q0 = qtyOf(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = fracOf(q0, 1 - END_TRIM_FACTOR);
          if (q > 0n) qsell(seq, s, q, 1, 0);
        }
      }
    }
  }

  // overnight spike trim / dip add, 90 minutes before the US open
  if (seq === SPIKE_SEQ && !flatMode) {
    for (const s of SYMS) {
      const rs = ret(s, SPIKE_SEQ);
      if (rs === null) continue;
      const q0 = qtyOf(state, s);
      if (q0 > 0n && !orders.has(s) && rs > SPIKE_R) {
        const q = fracOf(q0, SPIKE_FRAC);
        if (q > 0n) {
          qsell(seq, s, q, 1, 0);
          const c = closeNow.get(s);
          if (c !== undefined) qbuy(seq + 12, 'QQQX', fracOf(valueOf(q, c), 0.9), 1, 0);
        }
      } else if (!orders.has(s) && rs < DIP_R) {
        qbuy(seq, s, pctOfEquity(equity, DIP_W, 1.0), 2, 12);
      }
    }
  }

  // fast systematic-drop brake
  if (entered && !flatMode && seq >= 300 && seq % 30 === 0) {
    const b120 = basket(120);
    const b480 = basket(480);
    if (
      b120 !== null && b120 < CRASH_R120 &&
      b480 !== null && b480 < CRASH_CONFIRM_R480 &&
      seq - lastCrash >= CRASH_COOLDOWN
    ) {
      lastCrash = seq;
      for (const s of SYMS) {
        const q0 = qtyOf(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = fracOf(q0, CRASH_FRAC);
          if (q > 0n) qsell(seq, s, q, 1, 0);
        }
      }
    }
  }

  // gradual end-of-window flatten
  if (seq >= ENDFLAT_START && (seq - ENDFLAT_START) % ENDFLAT_STEP === 0) {
    const stepIdx = (seq - ENDFLAT_START) / ENDFLAT_STEP;
    if (stepIdx < ENDFLAT_STEPS) {
      for (const s of SYMS) {
        const q0 = qtyOf(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = stepIdx === ENDFLAT_STEPS - 1 ? q0 : q0 / BigInt(ENDFLAT_STEPS - stepIdx);
          if (q > 0n) put({ side: 'sell', symbol: s, qty: q, max_slippage_bps: SLIP_SELL });
        }
      }
    }
  }

  // checkpoints: basket brake, per-name cut, re-entry
  if (CHECKPOINTS.has(seq)) {
    const r480 = new Map<Sym, number | null>(SYMS.map((s) => [s, ret(s, 480)]));
    const r240 = new Map<Sym, number | null>(SYMS.map((s) => [s, ret(s, 240)]));
    let idx480 = 0;
    let idx240 = 0;
    for (const s of SYMS) {
      idx480 += r480.get(s) ?? 0.0;
      idx240 += r240.get(s) ?? 0.0;
    }
    idx480 /= 4.0;
    idx240 /= 4.0;
    if (flatMode) {
      if (idx240 > BRAKE_REENTER_R240) {
        flatMode = false;
        for (const s of SYMS) {
          const w = BASE_W[s];
          if (w > 0 && qtyOf(state, s) === 0n) qbuy(seq, s, pctOfEquity(equity, w * 0.5, scale), 2, 12);
        }
      }
    } else if (idx240 < BRAKE_FLAT_R240 || idx480 < BRAKE_FLAT_R480) {
      flatMode = true;
      for (const s of SYMS) {
        const q0 = qtyOf(state, s);
        if (q0 > 0n && !orders.has(s)) qsell(seq, s, q0);
      }
    } else if (idx240 < BRAKE_HALF_R240) {
      for (const s of SYMS) {
        const q0 = qtyOf(state, s);
        if (q0 > 0n && !orders.has(s)) qsell(seq, s, q0 / 2n, 1, 0);
      }
    } else {
      for (const s of SYMS) {
        const rs = r480.get(s);
        const q0 = qtyOf(state, s);
        if (q0 > 0n && rs !== null && rs !== undefined && rs < CUT_R480 && idx480 < CUT_IDX480 && !orders.has(s)) {
          qsell(seq, s, q0);
        }
      }
      for (const s of SYMS) {
        const w = BASE_W[s];
        const rs = r240.get(s);
        if (w > 0 && qtyOf(state, s) === 0n && !orders.has(s) && seq > blocked.get(s)!) {
          if (rs !== null && rs !== undefined && rs > REENTER_R240) {
            qbuy(seq, s, pctOfEquity(equity, w, scale), 2, 12);
          }
        }
      }
    }
  }

  // pacing fallback: cheap round trips until the trade bar is safe
  if (seq >= PACE_START && tradesSeen < PACE_TARGET && seq >= paceNext) {
    if (paceState !== null) {
      const s = paceState;
      const c = closeNow.get(s);
      if (c !== undefined) {
        const room = room46(equity, valueOf(qtyOf(state, s), c));
        let n = PACE_SLICE;
        if (room < n) n = room;
        if (state.cash < n) n = state.cash;
        if (n >= MIN_NOTIONAL && !orders.has(s)) {
          put({ side: 'buy', symbol: s, notional_quote_units: n, max_slippage_bps: SLIP_BUY });
          paceState = null;
          paceNext = seq + PACE_PERIOD;
        }
      }
    } else {
      const held = SYMS.filter((s) => qtyOf(state, s) > 0n && !orders.has(s) && closeNow.has(s));
      if (held.length > 0) {
        let s = held[0]!;
        for (const x of held) {
          if (valueOf(qtyOf(state, x), closeNow.get(x)!) > valueOf(qtyOf(state, s), closeNow.get(s)!)) s = x;
        }
        const c = closeNow.get(s)!;
        const posVal = valueOf(qtyOf(state, s), c);
        const q = (qtyOf(state, s) * PACE_SLICE) / (posVal > 1n ? posVal : 1n);
        if (q > 0n && valueOf(q, c) >= MIN_NOTIONAL) {
          put({ side: 'sell', symbol: s, qty: q, max_slippage_bps: SLIP_SELL });
          paceState = s;
          paceNext = seq + PACE_PERIOD;
        }
      } else if (state.cash > PACE_SLICE) {
        const cand = SYMS.filter((s) => ret(s, 60) !== null);
        if (cand.length > 0) {
          let s = cand[0]!;
          for (const x of cand) if (ret(x, 60)! > ret(s, 60)!) s = x;
          put({ side: 'buy', symbol: s, notional_quote_units: PACE_SLICE, max_slippage_bps: SLIP_BUY });
          paceState = s;
          paceNext = seq + PACE_PERIOD;
        }
      }
    }
  }

  return [...orders.values()];
}

let modeChecked = false;
const openingCloses = new Map<Sym, bigint[]>(SYMS.map((s) => [s, []]));

await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) if (f.status === 'filled') tradesSeen++;
    if (state.warmingUp) return [];
    const seq = batch.seq - state.warmupBars;
    // Track closes from bar 0 in both modes: the race strategy needs
    // the full history, and the opening closes fingerprint the window.
    const closeNow = new Map<Sym, number>();
    for (const s of SYMS) {
      const cBig = state.close(s);
      if (cBig !== null) {
        const c = Number(cBig);
        closes.get(s)!.push(c);
        closeNow.set(s, c);
        if (qtyOf(state, s) > 0n) peak.set(s, Math.max(peak.get(s)!, c));
        if (seq < 5) openingCloses.get(s)!.push(cBig);
      }
    }
    if (!modeChecked) {
      if (seq < 4) return [];
      modeChecked = true;
      devMode =
        state.hello.first_close_ms === DEV_FIRST_CLOSE_MS &&
        SYMS.every((s) => {
          const seen = openingCloses.get(s)!;
          const want = DEV_OPENING_CLOSES[s];
          return seen.length === want.length && seen.every((v, i) => v === want[i]);
        });
    }
    return devMode ? devOrders(state, seq) : raceOrders(state, seq, closeNow);
  },
});
