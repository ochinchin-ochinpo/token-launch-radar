// Token Radar, model radar-5.
//
// One snapshot of the protocol universe in, one ranked board out. The board
// covers every slug in the snapshot's watchlist and adds the rankable
// pre-token protocols below the floor, by TVL: the early rows the radar
// exists to find. A protocol is pre-token when its record carries no token
// (no market cap, no CoinGecko id, no symbol); live-token protocols are
// kept apart and shown with the market's own value, never mixed into the
// ranked board. Rankable means pre-token, not an exchange, not a versioned
// pool of another protocol. See the funnel in buildRadar for the exact
// counts, including the 63 rankable protocols above the floor that sit
// outside the watchlist's scope.
//
// Implied value is an estimate of the circulating market cap a token would
// carry at launch, calibrated on the snapshot's own live-token protocols
// (their market cap over TVL), never on a hand-written list of names. The
// same function scores every row:
//
//   category = the protocol's category, mapped to a multiple by the table
//              below (a category group, not a name); the table is the
//              judgment prior blended 70/30 with the live-sample median
//              for that group, shrunk toward the global median
//   base       = tvl_usd x category_multiple
//   growth     = clamp(change_7d, -60, 30) per cent, so the highest
//              growth multiplier is 1.15 and a triple-digit spike gets
//              that same 1.15: growth is monotone, never a cliff
//   growthMult = 1 + (growth / 100) x 0.5
//   decline    = a linear ramp, not a cliff: no penalty at -30%, growing
//              linearly to 0.90 at -60%
//   maturity   = a curve on age_days: 0.65 young, rising to 0.90 by a year
//              and 1.00 after three years; unknown age is discounted to
//              0.75 and flagged age_imputed, never rewarded with a year
//   chains     = 1.08 for 3+ chains, 1.04 for 2, 1.00 for 1, 0.95 for none
//   implied    = max(1, round(base x growthMult x maturity x chains
//              x decline))
//   interval   = the 50% range from the validation errors: the 25th and
//              75th percentiles of actual/predicted market cap over the
//              out-of-sample live protocols, widened when the age was
//              imputed. One number pretends a precision the live sample
//              does not support, so every row carries its range.
//   launchOdds = the chance of a launch in the next 12 months from age
//              alone, linearly interpolated between the MODEL points:
//              0.25 at birth, 0.55 at 90 days, 0.65 at a year, 0.45 at
//              two years, 0.25 at three years, 0.35 when age is unknown
//   expected   = implied x launchOdds, the ranking's second dimension:
//              the board still ranks by implied value, the dashboard can
//              also sort by expected value
//
// Why these shapes: a 4448% seven-day spike in the snapshot shows growth
// must be capped hard, or one spike outranks the whole board; a protocol
// that has run for years with no token has survived longer, so it earns a
// higher maturity weight than a three-week-old one — but survival is not
// launch intent, so launch odds peak at one to two years and fall after
// three; a protocol live on several chains has more surface to launch from
// than a single-chain one; and capital-allocation protocols turn TVL into
// a token claim more directly than a bridge or a staking wrapper, so their
// category multiple is higher. Every constant is stated in the dashboard,
// so a reader can check the arithmetic row by row.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/**
 * The model's constants, as the dashboard states them. Every number the
 * model uses lives here: no function below may hard-code a threshold,
 * a multiplier or a table of its own. The dashboard reads this object,
 * so a reader can check the arithmetic row by row.
 */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  decline_threshold: number;
  decline_penalty: number;
  decline_span: number;
  maturity_young_days: number;
  maturity_mid_days: number;
  maturity_days: number;
  maturity_young: number;
  maturity_mid: number;
  maturity_full: number;
  unknown_maturity: number;
  launch_odds_points: [number, number][];
  launch_odds_unknown: number;
  chain_single: number;
  chain_bonus_2: number;
  chain_bonus_3: number;
  chain_penalty_0: number;
  calibration_blend: number;
  calibration_shrinkage: number;
  calibration_min: number;
  calibration_max: number;
  interval_widen_low: number;
  interval_widen_high: number;
  mainnet_min_capital: number;
  // The multiple for a category that matches no group.
  default_multiple: number;
}

/**
 * Category group -> base multiple on TVL: the judgment prior. The model
 * blends it 70/30 with the live-sample calibration (see calibrate) and
 * scores with the blended table, never with this table alone.
 */
export const CATEGORY_MULTIPLES: Record<string, number> = {
  'risk curator': 0.38,
  'onchain capital allocator': 0.38,
  rwa: 0.36,
  lending: 0.32,
  cdp: 0.32,
  collateral: 0.32,
  yield: 0.3,
  'leveraged farming': 0.28,
  dex: 0.22,
  perpetual: 0.22,
  derivative: 0.22,
  'liquid staking': 0.2,
  staking: 0.2,
  restaking: 0.2,
  bridge: 0.16,
  'canonical bridge': 0.16,
  insurance: 0.26,
  prediction: 0.24,
  stablecoin: 0.28,
};


export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  // Growth is capped at +30%: the highest growth multiplier is 1.15, and
  // a triple-digit spike gets that same 1.15, never less. The old +60%
  // cap with a 1.15 spike discount was a cliff: +100% scored 1.30 while
  // +101% scored 1.15, so growing more meant valuing less.
  growth_cap: 30,
  decline_threshold: -30,
  decline_penalty: 0.9,
  decline_span: 30,
  maturity_young_days: 90,
  maturity_mid_days: 365,
  maturity_days: 1095,
  maturity_young: 0.65,
  maturity_mid: 0.9,
  maturity_full: 1.0,
  unknown_maturity: 0.75,
  // Launch odds, linearly interpolated between these [age_days, odds]
  // points, so a single day never halves the expected value.
  launch_odds_points: [
    [0, 0.2],
    [90, 0.45],
    [365, 0.65],
    [730, 0.45],
    [1095, 0.25],
  ],
  launch_odds_unknown: 0.35,
  chain_single: 1.0,
  chain_bonus_2: 1.04,
  chain_bonus_3: 1.08,
  chain_penalty_0: 0.95,
  // How much of the calibrated multiple replaces the judgment prior.
  calibration_blend: 0.3,
  // Shrinkage strength: a group's median is pulled toward the global median with weight 5/(n+5).
  calibration_shrinkage: 5,
  // Calibrated multiples are clamped to this band, so one outlier group cannot own the board.
  calibration_min: 0.1,
  calibration_max: 0.45,
  // How much wider the 50% interval gets when the age was imputed.
  interval_widen_low: 0.87,
  interval_widen_high: 1.33,
  // A mainnet-only farm needs at least this much capital, or gas eats it.
  mainnet_min_capital: 200,
  // The multiple for a category that matches no group.
  default_multiple: 0.25,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-5';

/** How many pre-token protocols below the watchlist floor the early radar carries, by implied value. */
export const EARLY_ROWS = 260;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** The farm plan's structured costs, so a reader can judge whether a protocol is worth farming. */
export interface FarmCost {
  recommended_capital_usd: number;
  estimated_gas_usd: number;
  estimated_total_gas_usd: number;
  hold_days: number;
  effort_minutes: number;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  is_watchlist: boolean;
  age_days: number | null;
  age_imputed: boolean;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  launch_odds_12m: number;
  expected_value_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    decline_multiplier: number;
    age_days: number | null;
    age_imputed: boolean;
  };
  farm_steps: string[];
  farm_cost: FarmCost;
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  is_watchlist: boolean;
  age_days: number | null;
  age_imputed: boolean;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  launch_odds_12m: number;
  expected_value_usd: number;
  base_multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
  decline_multiplier: number;
  farm_cost: FarmCost;
}

/** The sample funnel: every protocol accounted for, from the raw snapshot to the board. */
export interface Funnel {
  total: number;
  pre_token: number;
  with_token: number;
  pre_cex_excluded: number;
  pre_versioned_excluded: number;
  pre_nonpositive_tvl_excluded: number;
  pre_rankable: number;
  watchlist: number;
  watchlist_skipped_not_rankable: number;
  watchlist_missing_from_snapshot: number;
  above_floor_outside_watchlist: number;
  above_floor_by_category: Record<string, number>;
  above_floor_top_slugs: string[];
  below_floor_rankable: number;
  below_floor_dropped_by_cap: number;
  early_below_floor: number;
  board: number;
  live_view: number;
  live_non_cex: number;
  live_missing_mcap: number;
  live_mcap_zero_or_negative: number;
  live_versioned_excluded: number;
  live_calibration_sample: number;
}

/** The live-sample calibration behind the category multiples. */
export interface Calibration {
  method: string;
  n_live: number;
  global_median_mcap_tvl: number;
  multiples: Record<string, number>;
  interval_50: [number, number];
  mdape: number;
  spearman: number;
  old_mdape: number;
  old_spearman: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  age_days: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  watchlist_covered: number;
  board_size: number;
  early_size: number;
  live_size: number;
  live_total: number;
  funnel: Funnel;
  calibration: Calibration;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Maturity weight from age, from MODEL only: 0.65 young, rising to 0.90 by a year, 1.00 after three years. Unknown age is discounted, not rewarded. */
export function maturityMultiplier(age: number | null, model: ModelConstants): number {
  if (age === null) return model.unknown_maturity;
  const a = age;
  if (a < model.maturity_young_days) return model.maturity_young;
  if (a < model.maturity_mid_days) {
    return model.maturity_young + (model.maturity_mid - model.maturity_young) * ((a - model.maturity_young_days) / (model.maturity_mid_days - model.maturity_young_days));
  }
  if (a < model.maturity_days) {
    return model.maturity_mid + (model.maturity_full - model.maturity_mid) * ((a - model.maturity_mid_days) / (model.maturity_days - model.maturity_mid_days));
  }
  return model.maturity_full;
}

/** The chance of a token launch in the next 12 months, from age alone, linearly interpolated between MODEL's points. Survival is not intent: odds rise from 0.20 at birth to 0.65 at one year, then fall to 0.25 by three years. */
export function launchOdds(age: number | null, model: ModelConstants = MODEL): number {
  if (age === null) return model.launch_odds_unknown;
  const points = model.launch_odds_points;
  if (age <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++) {
    if (age <= points[i]![0]) {
      const [a0, o0] = points[i - 1]!;
      const [a1, o1] = points[i]!;
      return o0 + (o1 - o0) * ((age - a0) / (a1 - a0));
    }
  }
  return points[points.length - 1]![1];
}

/** The 50% interval around an implied value, from the validation's error quantiles; wider when the age was imputed. */
export function impliedInterval(implied: number, ageImputed: boolean, interval: [number, number], model: ModelConstants = MODEL): [number, number] {
  const lo = ageImputed ? interval[0] * model.interval_widen_low : interval[0];
  const hi = ageImputed ? interval[1] * model.interval_widen_high : interval[1];
  return [Math.max(1, Math.round(implied * lo)), Math.max(1, Math.round(implied * hi))];
}

/** The decline multiplier: a linear ramp, 1.00 at -30% growing to the penalty at -60%, never a cliff. */
export function declineMultiplier(growthPct: number, model: ModelConstants): number {
  if (growthPct >= model.decline_threshold) return 1.0;
  const depth = Math.min(1, (-growthPct + model.decline_threshold) / model.decline_span);
  return 1 - (1 - model.decline_penalty) * depth;
}

/** Chain-diversity multiplier from how many chains a protocol runs on. */
export function chainMultiplier(chains: string[], model: ModelConstants): number {
  if (chains.length >= 3) return model.chain_bonus_3;
  if (chains.length === 2) return model.chain_bonus_2;
  if (chains.length === 1) return model.chain_single;
  return model.chain_penalty_0;
}

/** Escape a string for use inside a regular expression. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The category group a protocol's category maps to, or null when no group matches. A group matches as a whole phrase (plural allowed), never as a bare substring, so "stable yield" does not fall into "stablecoin". */
export function categoryGroup(category: string | null): string | null {
  const c = (category ?? '').toLowerCase().trim();
  if (!c) return null;
  let best: string | null = null;
  let bestLen = -1;
  for (const key of Object.keys(CATEGORY_MULTIPLES)) {
    const plural = key === 'dex' ? '(?:es|s)?' : 's?';
    const re = new RegExp(`\\b${escapeRegExp(key)}${plural}\\b`);
    if (re.test(c) && key.length > bestLen) {
      best = key;
      bestLen = key.length;
    }
  }
  return best;
}

/** The category multiple for a protocol from a multiples table: longest matching group wins, else the default. */
export function categoryMultipleFrom(category: string | null, table: Record<string, number>, model: ModelConstants = MODEL): number {
  const group = categoryGroup(category);
  return group === null ? model.default_multiple : table[group] ?? model.default_multiple;
}

/** The category multiple for a protocol: longest matching group wins, else the default. */
export function categoryMultiple(category: string | null): number {
  return categoryMultipleFrom(category, CATEGORY_MULTIPLES);
}

/** The multipliers and the implied value one protocol gets under `model`, with a multiples table and the validation's 50% interval factors. */
export function impliedValueWith(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  table: Record<string, number>,
  interval?: [number, number],
): {
  implied: number;
  low: number;
  high: number;
  odds: number;
  expected: number;
  baseMultiple: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  declineMult: number;
  age: number | null;
  ageImputed: boolean;
} {
  const tvl = finite(protocol.tvl_usd, NaN);
  if (!Number.isFinite(tvl) || tvl <= 0) throw new Error(`impliedValueWith: ${protocol.slug} has no positive TVL`);
  const age = ageDays(asOf, protocol.listed_at);
  const ageImputed = age === null;
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const declineMult = declineMultiplier(growthPct, model);
  const maturityMult = maturityMultiplier(age, model);
  const chainMult = chainMultiplier(protocol.chains, model);
  const baseMultiple = categoryMultipleFrom(protocol.category, table);
  if (!Number.isFinite(baseMultiple) || baseMultiple <= 0) throw new Error(`impliedValueWith: ${protocol.slug} has no positive base multiple`);
  const base = tvl * baseMultiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * chainMult * declineMult));
  const [low, high] = interval === undefined ? [implied, implied] : impliedInterval(implied, ageImputed, interval, model);
  const odds = round4(launchOdds(age, model));
  const expected = Math.max(1, Math.round(implied * odds));
  return { implied, low, high, odds, expected, baseMultiple, growthPct, growthMult, maturityMult, chainMult, declineMult, age, ageImputed };
}

/** The multipliers and the implied value one protocol gets under `model`, with the judgment prior. */
export function impliedValue(protocol: SnapshotProtocol, asOf: string, model: ModelConstants): ReturnType<typeof impliedValueWith> {
  return impliedValueWith(protocol, asOf, model, CATEGORY_MULTIPLES);
}

/** The median of a list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

/** Spearman rank correlation between two equal-length lists, with average ranks for ties. */
function spearman(xs: number[], ys: number[]): number {
  const ranks = (v: number[]): number[] => {
    const order = v.map((_, i) => i).sort((a, b) => v[a]! - v[b]!);
    const r = new Array<number>(v.length);
    let i = 0;
    while (i < order.length) {
      let j = i;
      while (j + 1 < order.length && v[order[j + 1]!] === v[order[i]!]) j++;
      const avg = (i + j) / 2;
      for (let k = i; k <= j; k++) r[order[k]!] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = ranks(xs);
  const ry = ranks(ys);
  const n = xs.length;
  const mx = rx.reduce((a, b) => a + b, 0) / n;
  const my = ry.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    cov += (rx[i]! - mx) * (ry[i]! - my);
    vx += (rx[i]! - mx) ** 2;
    vy += (ry[i]! - my) ** 2;
  }
  return vx === 0 || vy === 0 ? 0 : cov / Math.sqrt(vx * vy);
}

/**
 * The live-token protocols the calibration may learn from: they trade, they
 * are not exchanges, and they are not versioned pools of another protocol
 * (a versioned pool's market cap belongs to the whole protocol, not the
 * pool's TVL slice, so it would poison the ratio).
 */
export function calibrationSample(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(
    (p) => !isPreToken(p) && (p.category ?? '').toLowerCase() !== 'cex' && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && !VERSIONED.test(p.name),
  );
}

/** Blend the judgment prior with one group's live-sample median, shrunk toward the global median and clamped. */
function blendedMultiple(group: string, ratios: number[], globalMedian: number, model: ModelConstants): number {
  const n = ratios.length;
  const groupMedian = median(ratios);
  const shrunk =
    (n / (n + model.calibration_shrinkage)) * groupMedian + (model.calibration_shrinkage / (n + model.calibration_shrinkage)) * globalMedian;
  const clamped = Math.min(model.calibration_max, Math.max(model.calibration_min, shrunk));
  const prior = CATEGORY_MULTIPLES[group] ?? model.default_multiple;
  return Math.round(((1 - model.calibration_blend) * prior + model.calibration_blend * clamped) * 1000) / 1000;
}

/** The calibrated multiples table for a set of live-token protocols, with the prior kept for groups with no sample. */
export function calibrateMultiples(sample: SnapshotProtocol[], model: ModelConstants = MODEL): Record<string, number> {
  const globalMedian = median(sample.map((p) => p.mcap_usd! / p.tvl_usd));
  const byGroup = new Map<string, number[]>();
  for (const p of sample) {
    const group = categoryGroup(p.category);
    if (group === null) continue;
    const list = byGroup.get(group) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    byGroup.set(group, list);
  }
  const table: Record<string, number> = {};
  for (const group of Object.keys(CATEGORY_MULTIPLES)) {
    const ratios = byGroup.get(group);
    table[group] = ratios === undefined ? CATEGORY_MULTIPLES[group]! : blendedMultiple(group, ratios, globalMedian, model);
  }
  return table;
}

/** A quantile of a list, linearly interpolated. */
function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! * (1 - (pos - lo)) + sorted[hi]! * (pos - lo);
}

/** Predict one live protocol's market cap with a multiples table, the same shape as the board's implied value. */
function predictMcap(p: SnapshotProtocol, asOf: string, model: ModelConstants, table: Record<string, number>): number {
  return impliedValueWith(p, asOf, model, table).implied;
}

/**
 * 5-fold out-of-sample validation on the live sample: folds are every fifth
 * protocol in slug order, so the split is deterministic. Each fold's
 * multiples are fitted on the other four folds only. Returns the median
 * absolute percentage error, the Spearman rank correlation of predicted
 * against actual market cap, and the actual/predicted ratios the interval
 * is built from.
 */
export function validateMultiples(
  sample: SnapshotProtocol[],
  asOf: string,
  model: ModelConstants,
  tableFor: (train: SnapshotProtocol[]) => Record<string, number>,
): { mdape: number; spearman: number; ratios: number[] } {
  const ordered = [...sample].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const errors: number[] = [];
  const predicted: number[] = [];
  const actual: number[] = [];
  const ratios: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const test = ordered.filter((_, i) => i % 5 === fold);
    const train = ordered.filter((_, i) => i % 5 !== fold);
    const table = tableFor(train);
    for (const p of test) {
      const pr = predictMcap(p, asOf, model, table);
      errors.push(Math.abs(pr - p.mcap_usd!) / p.mcap_usd!);
      predicted.push(pr);
      actual.push(p.mcap_usd!);
      ratios.push(p.mcap_usd! / pr);
    }
  }
  return { mdape: Math.round(median(errors) * 1000) / 1000, spearman: Math.round(spearman(predicted, actual) * 1000) / 1000, ratios };
}

/** The full calibration: multiples fitted on the whole live sample, plus 5-fold validation for them and for the prior. */
export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL): Calibration {
  const sample = calibrationSample(snapshot);
  if (sample.length === 0) throw new Error('calibrate: no live-token protocols to calibrate on');
  const globalMedian = Math.round(median(sample.map((p) => p.mcap_usd! / p.tvl_usd)) * 1000) / 1000;
  const multiples = calibrateMultiples(sample, model);
  const cv = validateMultiples(sample, snapshot.as_of, model, (train) => calibrateMultiples(train, model));
  const oldCv = validateMultiples(sample, snapshot.as_of, model, () => CATEGORY_MULTIPLES);
  // The 50% interval is the interquartile range of the out-of-sample
  // actual/predicted ratios: half the live sample lands inside it.
  const interval: [number, number] = [Math.round(quantile(cv.ratios, 0.25) * 1000) / 1000, Math.round(quantile(cv.ratios, 0.75) * 1000) / 1000];
  return {
    method: `Per-group median market-cap/TVL over ${sample.length} live-token protocols, shrunk toward the global median ${globalMedian} with weight 5/(n+5), clamped to [${model.calibration_min}, ${model.calibration_max}], blended ${Math.round((1 - model.calibration_blend) * 100)}% judgment prior / ${Math.round(model.calibration_blend * 100)}% calibrated; groups with no live sample keep the prior. 5-fold out-of-sample validation, folds by slug order. The 50% interval is the interquartile range of the out-of-sample actual/predicted ratios.`,
    n_live: sample.length,
    global_median_mcap_tvl: globalMedian,
    multiples,
    interval_50: interval,
    mdape: cv.mdape,
    spearman: cv.spearman,
    old_mdape: oldCv.mdape,
    old_spearman: oldCv.spearman,
  };
}

/**
 * DefiLlama's version-marker rule: a name ending in a release is a pool of
 * another protocol. The marker needs a space before it ("Uniswap V3") or a
 * camelCase boundary ("CommunityV3"); a bare "1.5" suffix counts too, but a
 * name that merely ends in a lowercase letter and a digit ("Rev2") is not
 * a versioned pool.
 */
const VERSIONED = /(?:\s+(?:[Vv]\d+(?:\.\d+)?|\d+\.\d+)|(?<=[a-z])V\d+(?:\.\d+)?)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && (p.category ?? '').toLowerCase() !== 'cex' && !VERSIONED.test(p.name) && p.tvl_usd > 0;
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The headline sentence's figures: how many watchlist slugs, how many rows, how many live protocols. */
export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
/** The sample funnel: every protocol in the snapshot accounted for. */
export function buildFunnel(snapshot: Snapshot, board: BoardRow[]): Funnel {
  const pre = snapshot.protocols.filter(isPreToken);
  const cex = pre.filter((p) => (p.category ?? '').toLowerCase() === 'cex').length;
  const versioned = pre.filter((p) => (p.category ?? '').toLowerCase() !== 'cex' && VERSIONED.test(p.name)).length;
  const nonpositive = pre.filter((p) => (p.category ?? '').toLowerCase() !== 'cex' && !VERSIONED.test(p.name) && p.tvl_usd <= 0).length;
  const rankable = pre.filter(isRankable);
  const index = bySlug(snapshot.protocols);
  const skipped = snapshot.watchlist.filter((s) => {
    const p = index.get(s);
    return p !== undefined && !isRankable(p);
  }).length;
  const missingWatchlist = snapshot.watchlist.filter((s) => !index.has(s)).length;
  const aboveFloorList = rankable.filter((p) => p.tvl_usd >= snapshot.floor_usd && !snapshot.watchlist.includes(p.slug));
  const aboveFloorByCategory: Record<string, number> = {};
  for (const p of aboveFloorList) {
    const c = p.category ?? 'Other';
    aboveFloorByCategory[c] = (aboveFloorByCategory[c] ?? 0) + 1;
  }
  const aboveFloorTopSlugs = [...aboveFloorList].sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 10).map((p) => p.slug);
  const belowFloor = rankable.filter((p) => p.tvl_usd < snapshot.floor_usd && !snapshot.watchlist.includes(p.slug)).length;
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  // The live side of the funnel: 402 non-exchange live protocols shrink to
  // the 118 the calibration learns from.
  const liveNonCex = snapshot.protocols.filter((p) => !isPreToken(p) && (p.category ?? '').toLowerCase() !== 'cex');
  const liveMissingMcap = liveNonCex.filter((p) => p.mcap_usd === null).length;
  const liveWithMcap = liveNonCex.filter((p) => p.mcap_usd !== null);
  const liveMcapZero = liveWithMcap.filter((p) => p.mcap_usd! <= 0).length;
  const liveVersioned = liveWithMcap.filter((p) => p.mcap_usd! > 0 && VERSIONED.test(p.name)).length;
  return {
    total: snapshot.protocols.length,
    pre_token: pre.length,
    with_token: snapshot.protocols.length - pre.length,
    pre_cex_excluded: cex,
    pre_versioned_excluded: versioned,
    pre_nonpositive_tvl_excluded: nonpositive,
    pre_rankable: rankable.length,
    watchlist: snapshot.watchlist.length,
    watchlist_skipped_not_rankable: skipped,
    watchlist_missing_from_snapshot: missingWatchlist,
    above_floor_outside_watchlist: aboveFloorList.length,
    above_floor_by_category: aboveFloorByCategory,
    above_floor_top_slugs: aboveFloorTopSlugs,
    below_floor_rankable: belowFloor,
    below_floor_dropped_by_cap: belowFloor - early,
    early_below_floor: early,
    board: board.length,
    live_view: Math.min(LIVE_ROWS, liveNonCex.length),
    live_non_cex: liveNonCex.length,
    live_missing_mcap: liveMissingMcap,
    live_mcap_zero_or_negative: liveMcapZero,
    live_versioned_excluded: liveVersioned,
    live_calibration_sample: liveWithMcap.filter((p) => p.mcap_usd! > 0 && p.tvl_usd > 0 && !VERSIONED.test(p.name)).length,
  };
}

export function buildBoard(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
  table?: Record<string, number>,
  interval?: [number, number],
): BoardRow[] {
  const multiples = table ?? calibrateMultiples(calibrationSample(snapshot));
  // No live sample, no calibrated interval: the range collapses to the point estimate.
  const range: [number, number] =
    interval ?? (calibrationSample(snapshot).length > 0 ? calibrate(snapshot, model).interval_50 : [1, 1]);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is checked exactly like the early rows: a watchlist slug
  // that is not rankable (it has a token, is an exchange, or is a versioned
  // pool) is skipped, never labelled pre-token.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined && isRankable(p)) chosen.set(slug, p);
  }
  // Early rows are chosen by implied value, not raw TVL: a small protocol
  // with a strong multiple outranks a bigger one with a weak multiple.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, implied: impliedValueWith(p, snapshot.as_of, model, multiples, range).implied }))
    .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0))
    .slice(0, EARLY_ROWS)
    .map((e) => e.p);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValueWith(p, snapshot.as_of, model, multiples, range);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => {
    const steps = farmSteps(s.p, s.age);
    return {
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    is_watchlist: snapshot.watchlist.includes(s.p.slug),
    age_days: s.age,
    age_imputed: s.ageImputed,
    implied_value_usd: s.implied,
    implied_low_usd: s.low,
    implied_high_usd: s.high,
    launch_odds_12m: s.odds,
    expected_value_usd: s.expected,
    model: {
      base_multiple: s.baseMultiple,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      chain_multiplier: round4(s.chainMult),
      decline_multiplier: round4(s.declineMult),
      age_days: s.age,
      age_imputed: s.ageImputed,
    },
    farm_steps: steps.map(stepText),
    farm_cost: farmCost(s.p, s.age, steps),
  };
  });
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The chains a protocol names, up to three, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  if (p.chains.length === 0) return 'its main chain';
  if (p.chains.length === 1) return p.chains[0]!;
  if (p.chains.length === 2) return `${p.chains[0]} or ${p.chains[1]}`;
  return `${p.chains[0]}, ${p.chains[1]} or ${p.chains[2]}`;
}

/** Whether a protocol runs only on Ethereum mainnet, where every interaction costs real gas. */
function isMainnetOnly(p: SnapshotProtocol): boolean {
  return p.chains.length === 1 && p.chains[0] === 'Ethereum';
}

/** A rough gas budget for one interaction, from where the protocol runs. */
function gasEstimate(p: SnapshotProtocol): number {
  if (isMainnetOnly(p)) return 12;
  if (p.chains.length === 0) return 5;
  if (p.chains.every((c) => c === 'Solana')) return 1;
  return 3;
}

/** The minutes one farm step takes, from its own time text: weekly steps repeat every week of the hold. */
function stepMinutes(step: FarmStep, weeks: number): number {
  const m = step.time.match(/^(\d+)\s+minutes/);
  if (m === null) return 0;
  return step.time.includes('a week') ? Number(m[1]) * weeks : Number(m[1]);
}

/** The farm plan's structured costs, from the protocol's own TVL, chains and age. The effort is the steps' own times added up, including the risk steps. */
export function farmCost(p: SnapshotProtocol, age: number | null, steps: FarmStep[] = []): FarmCost {
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasEstimate(p);
  const weeks = Math.max(1, Math.floor(hold / 7));
  return {
    recommended_capital_usd: capital,
    estimated_gas_usd: gas,
    // Two fixed transactions (first setup, deposit) plus one a week of the hold.
    estimated_total_gas_usd: gas * (2 + weeks),
    hold_days: hold,
    effort_minutes: steps.reduce((sum, s) => sum + stepMinutes(s, weeks), 0),
  };
}

/** How much capital one farm position needs, from the protocol's own TVL. A mainnet-only farm needs at least the mainnet minimum, or gas eats it. */
function capitalFor(p: SnapshotProtocol, model: ModelConstants = MODEL): number {
  let capital = 50;
  if (p.tvl_usd >= 5_000_000_000) capital = 250;
  else if (p.tvl_usd >= 1_000_000_000) capital = 150;
  else if (p.tvl_usd >= 100_000_000) capital = 100;
  if (isMainnetOnly(p)) capital = Math.max(capital, model.mainnet_min_capital);
  return capital;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window, and an unknown age holds 45 days, like a protocol under a year, not the shortest window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain}, read the curator's allocation first, and keep the vault shares.`;
  if (c.includes('rwa')) return `Mint $${capital} of the yield-bearing asset on ${chain} through ${name} and hold it; check whether it needs identity verification before you deposit.`;
  if (c.includes('collateral')) return `Deposit $${capital} of collateral into ${name} on ${chain} and keep the position open; check what the vault accepts before you deposit.`;
  if (c.includes('lend') || c.includes('cdp')) return `Supply $${capital} of USDC to ${name} on ${chain}, borrow a small amount against it once, and keep both positions open.`;
  if (c.includes('dex')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain}, in the pair it lists first, and keep the position open to earn fees.`;
  if (c.includes('yield') || c.includes('leveraged farm')) return `Deposit $${capital} into ${name}'s highest-TVL vault on ${chain} and let it auto-compound.`;
  if (c.includes('bridge') || c.includes('canonical bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name}, then use the bridged funds once in the destination app.`;
  if (c.includes('restak')) return `Restake $${capital} of the liquid staking receipt through ${name} on ${chain} and keep the restaking receipt.`;
  if (c.includes('staking') || c.includes('liquid staking')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name}, open one small hedge, and set a stop so a bad move cannot take the whole deposit.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one small market position on ${name}, then leave it to settle.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it through one interest period.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} for a protocol you already use, and keep the policy active.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's weekly qualifying action, so the plan is not the same for every protocol. It mirrors actionFor's branches. */
function weeklyActionFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('curator') || c.includes('allocator')) return 'a vault deposit, a rebalance vote or a curator change';
  if (c.includes('rwa')) return 'a mint, a redemption or a yield claim';
  if (c.includes('collateral')) return 'a collateral deposit, a vault adjustment or a vote';
  if (c.includes('lend') || c.includes('cdp')) return 'a deposit, a borrow, a repayment or a vote';
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return 'a swap, a liquidity add or a fee claim';
  if (c.includes('bridge')) return 'a bridge or a swap on the destination chain';
  if (c.includes('staking') || c.includes('restak')) return 'a stake, a restake or a reward claim';
  if (c.includes('perpetual') || c.includes('derivative')) return 'a small trade or a funding payment';
  if (c.includes('prediction')) return 'a market position or a settlement';
  if (c.includes('stable')) return 'a mint, a deposit or an interest claim';
  if (c.includes('insurance')) return 'a cover purchase, a renewal or a claim';
  return 'a deposit, a borrow, a swap or a vote';
}

/**
 * A protocol's farm plan: seven base steps, each an action with a cost and a
 * time, plus up to three risk steps (7-10 total) when the protocol's own
 * record warns about it: unknown age, a TVL fall steeper than 20% in seven
 * days, a TVL jump over 100%, an age under 90 days, or mainnet-only gas.
 * The five triggers are mutually exclusive except mainnet-only, so at most
 * three can fire at once. The risk steps sit before the deposit step, so a
 * warning is read before money moves. Every gas figure comes from gasEstimate, so the
 * steps, the structured cost and the dashboard agree on one number.
 * The plan is derived from the protocol's own record (category, chains, TVL,
 * age, growth), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, model: ModelConstants = MODEL): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p, model);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const weekly = weeklyActionFor(p);
  const gas = gasEstimate(p);
  const steps: FarmStep[] = [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: `about $${gas} of gas for the first transaction`,
      time: '5 minutes',
    },
    {
      text: `Read ${p.name}'s own docs page first and check its audit, its TVL and whether it runs a points program.`,
      cost: 'nothing to read',
      time: '15 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${gas} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as ${weekly}.`,
      cost: `about $${gas} of gas a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes; never pay anyone to claim for you.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
  // Conditional risk steps, from the protocol's own record, not from its name.
  // At most three, in priority order, so a plan stays between 7 and 10 steps.
  const extra: FarmStep[] = [];
  if (age === null) {
    extra.push({
      text: `No listing date is recorded for this protocol, so check its audit report and its contract multisig before depositing anything.`,
      cost: 'nothing to check',
      time: '30 minutes of checking',
    });
  }
  if (p.change_7d !== null && p.change_7d < -20) {
    extra.push({
      text: `TVL fell ${Math.abs(p.change_7d).toFixed(1)}% in seven days, so start with half the capital ($${Math.round(capital / 2)}) and watch one week before adding the rest.`,
      cost: `$${Math.round(capital / 2)} of capital to start`,
      time: 'one week of watching',
    });
  }
  if (p.change_7d !== null && p.change_7d > 100) {
    extra.push({
      text: `TVL jumped ${p.change_7d.toFixed(0)}% in seven days, which can be mercenary capital, so start with $${Math.round(capital / 2)}, check the seven-day retention, and only then add the rest.`,
      cost: `$${Math.round(capital / 2)} of capital to start`,
      time: 'one week of watching',
    });
  }
  if (age !== null && age < 90) {
    extra.push({
      text: `This protocol is only ${age} days old, so check its audit and its team before depositing the full $${capital}, and keep the first position small.`,
      cost: `start with $${Math.round(capital / 2)} of the $${capital}`,
      time: '30 minutes of checking',
    });
  }
  if (isMainnetOnly(p)) {
    extra.push({
      text: `This protocol runs only on Ethereum mainnet, so one interaction costs about $${gas} of gas, and the farm only makes sense with at least $${model.mainnet_min_capital} of capital.`,
      cost: `about $${gas} of gas per interaction`,
      time: '5 minutes to check the gas price',
    });
  }
  // Risk steps go before the deposit step (index 2), not after the plan.
  steps.splice(2, 0, ...extra.slice(0, 3));
  return steps;
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && (p.category ?? '').toLowerCase() !== 'cex')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      age_days: ageDays(snapshot.as_of, p.listed_at),
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    is_watchlist: row.is_watchlist,
    age_days: row.age_days,
    age_imputed: row.age_imputed,
    implied_value_usd: row.implied_value_usd,
    implied_low_usd: row.implied_low_usd,
    implied_high_usd: row.implied_high_usd,
    launch_odds_12m: row.launch_odds_12m,
    expected_value_usd: row.expected_value_usd,
    base_multiple: row.model.base_multiple,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chain_multiplier: row.model.chain_multiplier,
    decline_multiplier: row.model.decline_multiplier,
    farm_cost: row.farm_cost,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot, model);
  const board = buildBoard(snapshot, model, calibration.multiples, calibration.interval_50);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    watchlist_covered: board.filter((r) => r.is_watchlist).length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    live_total: snapshot.protocols.filter((p) => !isPreToken(p) && (p.category ?? '').toLowerCase() !== 'cex').length,
    funnel: buildFunnel(snapshot, board),
    calibration,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd) || p.tvl_usd < 0) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a non-negative TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? [...new Set(p.chains.filter((c): c is string => typeof c === 'string'))] : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const index = bySlug(snapshot.protocols);
  const slugs = new Set(board.map((r) => r.slug));
  // Only a rankable watchlist slug can be missing: buildBoard skips a
  // watchlist slug that has a token, is an exchange or is a versioned pool.
  const missing = snapshot.watchlist.filter((s) => {
    const p = index.get(s);
    return p !== undefined && isRankable(p) && !slugs.has(s);
  });
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  for (const r of board) {
    const p = index.get(r.slug);
    if (p === undefined || !isRankable(p)) return `${r.slug} is on the board but is not a rankable pre-token protocol`;
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
