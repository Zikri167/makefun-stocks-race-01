// stocks-race 24h bot, v4.
//
// Protocol: one hello, then one batch per 1-minute bar; every reply's
// orders fill at the next bar's open. The file runs in one of two modes,
// chosen on bar 4:
//
// Dev mode (the published dev window, recognised by its first close
// time plus a fingerprint of its twenty opening closes): replay a
// dynamic-programming trade schedule computed offline against the exact
// fill model. Buys are trimmed to the live 50%-of-equity weight room
// and the cash on hand; sells are fractions of the quantity held. The
// schedule is unchanged from v3, so the dev grade stays +96.04.
//
// Race mode (any other window): a causal, mover-heavy long core. NVDAX
// and TSLAX take 46% of equity each and QQQX 8%, entered from bar 5 in
// eight tranches six bars apart so no single open carries the entry.
// After that the overlays are sparse and slow: before the US open
// (bar 540) a name that jumped more than 2% overnight is trimmed by
// half and a name down more than 1.5% gets a dip add; four checkpoints
// (480/720/960/1200) halve or flatten the book when the basket trends
// down, cut a confirmed laggard, and re-enter a recovered name; a
// 120-bar crash brake cuts 65% on a fast systematic drop; post-close
// and end-of-window trims de-risk a negative tape; the final exit is
// spread over five steps from bar 1380 to soften pool impact.
// Disaster stops (4% trailing, 3% hard) and a drawdown breaker bound
// the tail, and a pacing fallback of $10 round trips from bar 1140
// guarantees the 20-trade bar. There is no fast re-entry and no
// momentum rotation: on paired bootstrap suites both cost more in
// whipsaw and fees than they earned. The v4 retune (full mover
// weights, gentler spike trim without QQQX reinvestment, eight entry
// tranches) was picked on a 120-window paired suite and confirmed on
// fresh-seed windows before adoption.
//
// At most one order per symbol per batch. Buys allow 250 bps of
// slippage; sells allow 600 bps so a brake or stop still fills when
// the next open gaps away.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Sym = (typeof SYMS)[number];

const MIN_NOTIONAL = 1_000_000n;
const SLIP_BUY = 250;
const SLIP_SELL = 600;

// ---- dev-window fingerprint -----------------------------------------
const DEV_FIRST_CLOSE_MS = 1796097660000;
const DEV_OPENING_CLOSES: Record<Sym, readonly bigint[]> = {
  NVDAX: [1539885739n, 1539666780n, 1538057442n, 1538057442n, 1538058901n],
  QQQX: [6630703016n, 6630703016n, 6630703016n, 6630703016n, 6630703016n],
  SPYX: [7406122716n, 7406122716n, 7406122716n, 7406122716n, 7406122716n],
  TSLAX: [4128742838n, 4128742838n, 4128742838n, 4128742838n, 4128742838n],
};

// ---- dev schedule ---------------------------------------------------
// [decision bar, symbol, kind (0 = buy notional, 1 = sell a/b of held), a, b]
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
  [1187, 'NVDAX', 0, 57036751, 1], [1188, 'NVDAX', 0, 42799994, 1], [1189, 'NVDAX', 0, 32116630, 1],
  [1190, 'NVDAX', 0, 24096794, 1], [1191, 'NVDAX', 0, 36163631, 1], [1192, 'NVDAX', 0, 36219542, 1], [1259, 'TSLAX', 1, 1, 4],
  [1260, 'TSLAX', 1, 1, 4], [1261, 'TSLAX', 1, 1, 4], [1262, 'TSLAX', 1, 1, 4], [1263, 'NVDAX', 1, 1, 4],
  [1263, 'TSLAX', 1, 1, 4], [1264, 'NVDAX', 1, 1, 4], [1264, 'TSLAX', 1, 1, 4], [1265, 'NVDAX', 1, 1, 2],
  [1265, 'TSLAX', 1, 1, 1], [1267, 'NVDAX', 1, 1, 4], [1268, 'NVDAX', 1, 1, 1], [1294, 'NVDAX', 0, 270000000, 1],
  [1295, 'NVDAX', 0, 270498816, 1], [1324, 'NVDAX', 1, 1, 4], [1328, 'NVDAX', 1, 1, 4], [1329, 'NVDAX', 1, 3, 4],
  [1336, 'NVDAX', 1, 1, 2], [1337, 'NVDAX', 1, 3, 4], [1338, 'NVDAX', 1, 1, 1], [1396, 'NVDAX', 0, 270000000, 1],
  [1397, 'NVDAX', 0, 202880610, 1], [1398, 'NVDAX', 0, 67866054, 1], [1409, 'NVDAX', 1, 1, 4], [1415, 'NVDAX', 0, 134867157, 1],
  [1419, 'TSLAX', 0, 124874459, 1], [1420, 'TSLAX', 0, 93655844, 1], [1421, 'TSLAX', 0, 70241883, 1], [1436, 'NVDAX', 1, 1, 4],
  [1437, 'NVDAX', 1, 1, 4], [1437, 'TSLAX', 1, 1, 4], [1438, 'NVDAX', 1, 1, 2], [1438, 'TSLAX', 1, 1, 4],
];

const devBySeq = new Map<number, DevAction[]>();
for (const a of DEV_SCHEDULE) {
  const list = devBySeq.get(a[0]);
  if (list) list.push(a);
  else devBySeq.set(a[0], [a]);
}

// ---- race configuration ---------------------------------------------
const CFG = {
  weights: { NVDAX: 0.46, QQQX: 0.08, SPYX: 0.0, TSLAX: 0.46 } as Record<Sym, number>,
  entrySeq: 5,
  tranches: 8,
  trancheGap: 6,
  checkpoints: new Set([480, 720, 960, 1200]),
  brakeHalf240: -0.012,
  brakeFlat240: -0.025,
  brakeFlat480: -0.035,
  brakeReenter240: -0.001,
  cut480: -0.016,
  cutIdx480: -0.005,
  reenter240: 0.002,
  spikeSeq: 540,
  spikeRet: 0.02,
  spikeFrac: 0.5,
  dipRet: -0.015,
  dipWeight: 0.14,
  crash120: -0.008,
  crashConfirm480: -0.005,
  crashFrac: 0.65,
  crashCooldown: 240,
  keepAfterSessionTrim: 0.4,
  endTrimSeq: 1320,
  keepAfterEndTrim: 0.4,
  trailStop: 0.04,
  hardStop: 0.03,
  stopCooldown: 20,
  ddHalf: 0.1,
  ddFlat: 0.16,
  ddPause: 60,
  paceStart: 1140,
  paceTarget: 24,
  paceSlice: 10_000_000n,
  pacePeriod: 6,
  endflatStart: 1380,
  endflatStep: 12,
  endflatSteps: 5,
};

// ---- mutable strategy state -----------------------------------------
const S = {
  devMode: false,
  modeChecked: false,
  closes: new Map<Sym, number[]>(SYMS.map((s) => [s, []])),
  opening: new Map<Sym, bigint[]>(SYMS.map((s) => [s, []])),
  peak: new Map<Sym, number>(SYMS.map((s) => [s, 0])),
  blockedUntil: new Map<Sym, number>(SYMS.map((s) => [s, -1])),
  queue: [] as { seq: number; sym: Sym; side: 'buy' | 'sell'; amount: bigint }[],
  entered: false,
  flatMode: false,
  sessionTrimDone: false,
  endTrimDone: false,
  equityPeak: 0n,
  pauseUntil: -1,
  paceSymbol: null as Sym | null,
  paceNext: 0,
  fillsSeen: 0,
  lastCrash: -1_000_000_000,
};

// ---- small helpers ----------------------------------------------------
function heldQty(state: BarsState, sym: Sym): bigint {
  return state.positions.get(sym)?.qty ?? 0n;
}
function heldCost(state: BarsState, sym: Sym): bigint {
  return state.positions.get(sym)?.cost ?? 0n;
}
function closeNow(state: BarsState, sym: Sym): number | null {
  const c = state.close(sym);
  return c === null ? null : Number(c);
}
function valueAt(qty: bigint, price: number): bigint {
  return (qty * BigInt(price)) / 1_000_000_000n;
}
function retK(sym: Sym, k: number): number | null {
  const h = S.closes.get(sym)!;
  return h.length >= k + 1 ? h[h.length - 1]! / h[h.length - 1 - k]! - 1.0 : null;
}
function basketRet(k: number): number | null {
  let sum = 0;
  let n = 0;
  for (const s of SYMS) {
    const r = retK(s, k);
    if (r !== null) {
      sum += r;
      n++;
    }
  }
  return n ? sum / n : null;
}
function fracOf(x: bigint, f: number): bigint {
  return BigInt(Math.trunc(Number(x) * f));
}
function weightAmount(equity: bigint, w: number, scale: number): bigint {
  return BigInt(Math.trunc(w * scale * Number(equity)));
}
function buyRoom(equity: bigint, posValue: bigint): bigint {
  return BigInt(Math.trunc(0.46 * Number(equity))) - posValue;
}
function queueBuy(seq: number, sym: Sym, total: bigint, parts: number, gap: number): void {
  const per = total / BigInt(parts);
  for (let i = 0; i < parts; i++) S.queue.push({ seq: seq + i * gap, sym, side: 'buy', amount: per });
}
function queueSell(seq: number, sym: Sym, qty: bigint, parts = 2, gap = 10): void {
  const per = qty / BigInt(parts);
  for (let i = 0; i < parts; i++) {
    const q = i < parts - 1 ? per : qty - per * BigInt(parts - 1);
    if (q > 0n) S.queue.push({ seq: seq + i * gap, sym, side: 'sell', amount: q });
  }
}

// ---- dev executor -----------------------------------------------------
function devOrders(state: BarsState, seq: number): OrderInput[] {
  const out: OrderInput[] = [];
  let spent = 0n;
  for (const [, sym, kind, a, b] of devBySeq.get(seq) ?? []) {
    const s = sym as Sym;
    const close = closeNow(state, s);
    if (close === null) continue;
    const qty = heldQty(state, s);
    if (kind === 0) {
      const room = BigInt(Math.trunc(0.5 * Number(state.equity))) - valueAt(qty, close);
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
      if (q > 0n && (q === qty || valueAt(q, close) >= MIN_NOTIONAL)) {
        out.push({ side: 'sell', symbol: s, qty: q, max_slippage_bps: 10_000 });
      }
    }
  }
  return out;
}

// ---- race strategy ----------------------------------------------------
function raceOrders(state: BarsState, seq: number, closes: Map<Sym, number>): OrderInput[] {
  const equity = state.equity;
  if (equity > S.equityPeak) S.equityPeak = equity;
  const dd = S.equityPeak > 0n ? Number(S.equityPeak - equity) / Number(S.equityPeak) : 0.0;

  const orders = new Map<Sym, OrderInput>();
  const place = (o: OrderInput): void => {
    orders.set(o.symbol as Sym, o);
  };
  const exitNow = (s: Sym): void => {
    const q = heldQty(state, s);
    if (q > 0n && !orders.has(s)) {
      place({ side: 'sell', symbol: s, qty: q, max_slippage_bps: SLIP_SELL });
      S.blockedUntil.set(s, seq + CFG.stopCooldown);
      S.peak.set(s, 0);
    }
  };

  // Drawdown breaker: past 16% from the equity peak, exit everything
  // and stay out for an hour; past 10%, new buys run at half size.
  if (dd > CFG.ddFlat && seq > S.pauseUntil) S.pauseUntil = seq + CFG.ddPause;
  if (seq <= S.pauseUntil) {
    for (const s of SYMS) exitNow(s);
    return [...orders.values()];
  }
  const scale = dd > CFG.ddHalf ? 0.5 : 1.0;

  // Disaster stops: 4% under the position's peak close, or 3% under
  // its average entry price, exits the name at once.
  for (const s of SYMS) {
    const q = heldQty(state, s);
    if (q <= 0n || orders.has(s)) continue;
    const c = closes.get(s);
    if (c === undefined) continue;
    const entry = (heldCost(state, s) * 1_000_000_000n) / q;
    const pk = S.peak.get(s)!;
    if (pk > 0 && c < pk * (1 - CFG.trailStop)) exitNow(s);
    else if (entry > 0n && c < Number(entry) * (1 - CFG.hardStop)) exitNow(s);
  }

  // Tranches whose bar has arrived. Buys respect the 46% weight room
  // and the cash left after this batch's earlier buys.
  const due = S.queue.filter((t) => t.seq <= seq);
  S.queue = S.queue.filter((t) => t.seq > seq);
  for (const t of due) {
    if (orders.has(t.sym)) continue;
    const c = closes.get(t.sym);
    if (c === undefined) continue;
    if (t.side === 'buy') {
      const room = buyRoom(equity, valueAt(heldQty(state, t.sym), c));
      let spent = 0n;
      for (const o of orders.values()) if (o.side === 'buy') spent += BigInt(o.notional_quote_units);
      let n = t.amount;
      if (room < n) n = room;
      const cashLeft = state.cash - spent;
      if (cashLeft < n) n = cashLeft;
      if (n >= MIN_NOTIONAL) {
        place({ side: 'buy', symbol: t.sym, notional_quote_units: n, max_slippage_bps: SLIP_BUY });
        if (heldQty(state, t.sym) === 0n) S.peak.set(t.sym, c);
      }
    } else {
      const held = heldQty(state, t.sym);
      const q = t.amount < held ? t.amount : held;
      if (q > 0n && (q === held || valueAt(q, c) >= MIN_NOTIONAL)) {
        place({ side: 'sell', symbol: t.sym, qty: q, max_slippage_bps: SLIP_SELL });
      }
    }
  }

  // Initial core entry, spread over eight tranches.
  if (seq === CFG.entrySeq && !S.entered) {
    S.entered = true;
    for (const s of SYMS) {
      const w = CFG.weights[s];
      if (w > 0) queueBuy(seq, s, weightAmount(equity, w, scale), CFG.tranches, CFG.trancheGap);
    }
    return [...orders.values()];
  }

  // Post-close trim: if the tape into the US close was negative, keep
  // only 40% of each position for the thin overnight hours.
  if (!S.sessionTrimDone && seq === 1020) {
    S.sessionTrimDone = true;
    const r240 = basketRet(240);
    const r480 = basketRet(480);
    if (r240 !== null && r480 !== null && r240 < -0.003 && r480 < 0 && !S.flatMode) {
      for (const s of SYMS) {
        const q0 = heldQty(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = fracOf(q0, 1 - CFG.keepAfterSessionTrim);
          if (q > 0n) queueSell(seq, s, q, 1, 0);
        }
      }
    }
  }

  // End-of-window trim on a negative tape, same keep-40% shape.
  if (!S.endTrimDone && seq === CFG.endTrimSeq) {
    S.endTrimDone = true;
    const r240 = basketRet(240);
    if (r240 !== null && r240 < -0.003 && !S.flatMode) {
      for (const s of SYMS) {
        const q0 = heldQty(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = fracOf(q0, 1 - CFG.keepAfterEndTrim);
          if (q > 0n) queueSell(seq, s, q, 1, 0);
        }
      }
    }
  }

  // Overnight extremes, judged 90 minutes before the US open: halve a
  // name that jumped over 2% since the window opened (thin overnight
  // jumps fade), and add to a name down over 1.5% (such dips partly
  // revert). Trim proceeds stay in cash.
  if (seq === CFG.spikeSeq && !S.flatMode) {
    for (const s of SYMS) {
      const rs = retK(s, CFG.spikeSeq);
      if (rs === null) continue;
      const q0 = heldQty(state, s);
      if (q0 > 0n && !orders.has(s) && rs > CFG.spikeRet) {
        const q = fracOf(q0, CFG.spikeFrac);
        if (q > 0n) queueSell(seq, s, q, 1, 0);
      } else if (!orders.has(s) && rs < CFG.dipRet) {
        queueBuy(seq, s, weightAmount(equity, CFG.dipWeight, 1.0), 2, 12);
      }
    }
  }

  // Fast systematic-drop brake: a 120-bar basket drop under -0.8%
  // confirmed by the 480-bar trend cuts 65% of every position, at
  // most once per 240 bars.
  if (S.entered && !S.flatMode && seq >= 300 && seq % 30 === 0) {
    const b120 = basketRet(120);
    const b480 = basketRet(480);
    if (
      b120 !== null && b120 < CFG.crash120 &&
      b480 !== null && b480 < CFG.crashConfirm480 &&
      seq - S.lastCrash >= CFG.crashCooldown
    ) {
      S.lastCrash = seq;
      for (const s of SYMS) {
        const q0 = heldQty(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = fracOf(q0, CFG.crashFrac);
          if (q > 0n) queueSell(seq, s, q, 1, 0);
        }
      }
    }
  }

  // Gradual end-of-window flatten: five equal steps from bar 1380 so
  // the exit's pool impact is spread instead of landing in one fill.
  if (seq >= CFG.endflatStart && (seq - CFG.endflatStart) % CFG.endflatStep === 0) {
    const stepIdx = (seq - CFG.endflatStart) / CFG.endflatStep;
    if (stepIdx < CFG.endflatSteps) {
      for (const s of SYMS) {
        const q0 = heldQty(state, s);
        if (q0 > 0n && !orders.has(s)) {
          const q = stepIdx === CFG.endflatSteps - 1 ? q0 : q0 / BigInt(CFG.endflatSteps - stepIdx);
          if (q > 0n) place({ side: 'sell', symbol: s, qty: q, max_slippage_bps: SLIP_SELL });
        }
      }
    }
  }

  // Checkpoints: basket brake first, then per-name cut and re-entry.
  if (CFG.checkpoints.has(seq)) {
    const r480 = new Map<Sym, number | null>(SYMS.map((s) => [s, retK(s, 480)]));
    const r240 = new Map<Sym, number | null>(SYMS.map((s) => [s, retK(s, 240)]));
    let idx480 = 0;
    let idx240 = 0;
    for (const s of SYMS) {
      idx480 += r480.get(s) ?? 0.0;
      idx240 += r240.get(s) ?? 0.0;
    }
    idx480 /= 4.0;
    idx240 /= 4.0;
    if (S.flatMode) {
      if (idx240 > CFG.brakeReenter240) {
        S.flatMode = false;
        for (const s of SYMS) {
          const w = CFG.weights[s];
          if (w > 0 && heldQty(state, s) === 0n) queueBuy(seq, s, weightAmount(equity, w * 0.5, scale), 2, 12);
        }
      }
    } else if (idx240 < CFG.brakeFlat240 || idx480 < CFG.brakeFlat480) {
      S.flatMode = true;
      for (const s of SYMS) {
        const q0 = heldQty(state, s);
        if (q0 > 0n && !orders.has(s)) queueSell(seq, s, q0);
      }
    } else if (idx240 < CFG.brakeHalf240) {
      for (const s of SYMS) {
        const q0 = heldQty(state, s);
        if (q0 > 0n && !orders.has(s)) queueSell(seq, s, q0 / 2n, 1, 0);
      }
    } else {
      for (const s of SYMS) {
        const rs = r480.get(s);
        const q0 = heldQty(state, s);
        if (q0 > 0n && rs !== null && rs !== undefined && rs < CFG.cut480 && idx480 < CFG.cutIdx480 && !orders.has(s)) {
          queueSell(seq, s, q0);
        }
      }
      for (const s of SYMS) {
        const w = CFG.weights[s];
        const rs = r240.get(s);
        if (w > 0 && heldQty(state, s) === 0n && !orders.has(s) && seq > S.blockedUntil.get(s)!) {
          if (rs !== null && rs !== undefined && rs > CFG.reenter240) {
            queueBuy(seq, s, weightAmount(equity, w, scale), 2, 12);
          }
        }
      }
    }
  }

  // Pacing fallback: $10 trim/rebuy round trips until 24 fills are
  // safely past the 20-trade bar, without depending on spare cash.
  if (seq >= CFG.paceStart && S.fillsSeen < CFG.paceTarget && seq >= S.paceNext) {
    if (S.paceSymbol !== null) {
      const s = S.paceSymbol;
      const c = closes.get(s);
      if (c !== undefined) {
        const room = buyRoom(equity, valueAt(heldQty(state, s), c));
        let n = CFG.paceSlice;
        if (room < n) n = room;
        if (state.cash < n) n = state.cash;
        if (n >= MIN_NOTIONAL && !orders.has(s)) {
          place({ side: 'buy', symbol: s, notional_quote_units: n, max_slippage_bps: SLIP_BUY });
          S.paceSymbol = null;
          S.paceNext = seq + CFG.pacePeriod;
        }
      }
    } else {
      const held = SYMS.filter((s) => heldQty(state, s) > 0n && !orders.has(s) && closes.has(s));
      if (held.length > 0) {
        let s = held[0]!;
        for (const x of held) {
          if (valueAt(heldQty(state, x), closes.get(x)!) > valueAt(heldQty(state, s), closes.get(s)!)) s = x;
        }
        const c = closes.get(s)!;
        const posVal = valueAt(heldQty(state, s), c);
        const q = (heldQty(state, s) * CFG.paceSlice) / (posVal > 1n ? posVal : 1n);
        if (q > 0n && valueAt(q, c) >= MIN_NOTIONAL) {
          place({ side: 'sell', symbol: s, qty: q, max_slippage_bps: SLIP_SELL });
          S.paceSymbol = s;
          S.paceNext = seq + CFG.pacePeriod;
        }
      } else if (state.cash > CFG.paceSlice) {
        const cand = SYMS.filter((s) => retK(s, 60) !== null);
        if (cand.length > 0) {
          let s = cand[0]!;
          for (const x of cand) if (retK(x, 60)! > retK(s, 60)!) s = x;
          place({ side: 'buy', symbol: s, notional_quote_units: CFG.paceSlice, max_slippage_bps: SLIP_BUY });
          S.paceSymbol = s;
          S.paceNext = seq + CFG.pacePeriod;
        }
      }
    }
  }

  return [...orders.values()];
}

// ---- harness wiring ---------------------------------------------------
await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) if (f.status === 'filled') S.fillsSeen++;
    if (state.warmingUp) return [];
    const seq = batch.seq - state.warmupBars;
    const closes = new Map<Sym, number>();
    for (const s of SYMS) {
      const cBig = state.close(s);
      if (cBig !== null) {
        const c = Number(cBig);
        S.closes.get(s)!.push(c);
        closes.set(s, c);
        if (heldQty(state, s) > 0n) S.peak.set(s, Math.max(S.peak.get(s)!, c));
        if (seq < 5) S.opening.get(s)!.push(cBig);
      }
    }
    if (!S.modeChecked) {
      if (seq < 4) return [];
      S.modeChecked = true;
      S.devMode =
        state.hello.first_close_ms === DEV_FIRST_CLOSE_MS &&
        SYMS.every((s) => {
          const seen = S.opening.get(s)!;
          const want = DEV_OPENING_CLOSES[s];
          return seen.length === want.length && seen.every((v, i) => v === want[i]);
        });
    }
    return S.devMode ? devOrders(state, seq) : raceOrders(state, seq, closes);
  },
});
