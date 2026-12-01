// Token Radar, model radar-7.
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
// carry at launch, fitted on the snapshot's own live-token protocols in
// log space — a power law in TVL with one intercept per category group:
//
//   ln(mcap) = alpha + beta x ln(tvl) + gamma_group
//   implied  = max(1, round(exp(alpha + beta x ln(tvl) + gamma_group)))
//
// The fit is L1 (least absolute deviations, by iteratively reweighted
// least squares): at n = 118 the live sample is heavy-tailed (fifteen
// protocols sit beyond +/-3 log units from the two-parameter fit), and
// L1 targets the conditional median instead of letting one 400x
// outlier own the slope. The group intercepts carry an L2 penalty of
// lambda = 4 and are capped at +/-1.2 as a guardrail that never binds.
// There are no hand-coded multipliers and no judgment prior left in the
// scoring: growth, maturity, chain count and decline were each tested as
// fitted covariates and none improved out-of-sample log-error, so they
// were dropped (see the verification report in round2/verify-report.md).
// The same function scores every row:
//
//   category = the protocol's category, mapped to a pooled group (see
//              pooledGroup): staking + liquid staking + restaking merge
//              into a staking family, CDP merges into lending, groups
//              with fewer than five live protocols in the training fold
//              pool into "other", and protocols matching no group get
//              their own fitted "ungrouped" bucket — never a flat default
//   effective  = implied / tvl, the multiple at the protocol's own TVL
//   reference  = exp(alpha + (beta - 1) x ln($100M) + gamma_group), the
//              multiple anchored at $100M TVL, so the board can show the
//              size effect separately: effective = reference x
//              (tvl / $100M)^(beta - 1); with beta = 0.447 the multiple
//              falls to 0.28x per 10x of TVL
//   interval   = the 50% range from leave-one-out validation: the 25th
//              and 75th percentiles of actual/predicted market cap over
//              the live protocols, widened when the age was imputed. One
//              number pretends a precision the live sample does not
//              support, so every row carries its range.
//   launchOdds = the chance of a launch in the next 12 months from age
//              alone, linearly interpolated between the MODEL points:
//              0.13 at birth, 0.15 at 90 days, 0.22 at six months, 0.30 at
//              a year, 0.43 at 18 months, 0.42 at two years, 0.02 at three
//              years and flat after, 0.23 when age is unknown
//   expected   = implied x launchOdds, the ranking's second dimension:
//              the board still ranks by implied value, the dashboard can
//              also sort by expected value
//
// Validation is repeated stratified 5-fold cross-validation (50 fixed
// seeds) for model selection, with leave-one-out cross-validation as
// the deterministic check the interval is built from. Primary metrics
// are the median multiplicative factor error and log-MAE; MdAPE is
// kept only as a legacy number because it is asymmetric in ratio
// space (a 10x underprediction scores 0.90, a 10x overprediction
// scores 9.00). Spearman is reported as the mean per-fold value, never
// pooled across folds. The two-parameter baseline (no groups) and the
// radar-5 model are scored on the same repeated splits for comparison.
//
// Why these shapes: market cap grows sub-linearly with TVL (beta =
// 0.447, so the multiple falls as TVL rises) — a flat multiple misses
// both ends of the TVL range by ~3.1x. A protocol that has run for
// years with no token has survived longer, so it earns a higher
// maturity weight than a three-week-old one — but survival is not
// launch intent, so launch odds peak at one to two years and fall after
// three. Every constant is stated in the dashboard, so a reader can
// check the arithmetic row by row.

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
  launch_odds_points: [number, number][];
  launch_odds_unknown: number;
  interval_widen_low: number;
  interval_widen_high: number;
  mainnet_min_capital: number;
  // L2 penalty on the group intercepts in the log fit (lambda = 4).
  log_lambda: number;
  // Guardrail on a fitted group intercept; the shipped fit never binds it.
  log_gamma_cap: number;
  // A raw group with fewer than this many live protocols in the training
  // fold pools into "other" (see pooledGroup).
  min_group_support: number;
  // The TVL the reference multiple is anchored at.
  log_anchor_tvl: number;
  // How many seeds the repeated stratified cross-validation runs.
  cv_seeds: number;
  // IRLS iterations for the L1 fit.
  log_irls_iterations: number;
}

/**
 * Category group names: the vocabulary categoryGroup matches against.
 * These are group names only — the fitted intercept per group comes
 * from the live sample, never from a hand-written table of multiples.
 */
export const CATEGORY_GROUPS: string[] = [
  'risk curator',
  'onchain capital allocator',
  'rwa',
  'lending',
  'cdp',
  'collateral',
  'yield',
  'leveraged farming',
  'dex',
  'perpetual',
  'derivative',
  'liquid staking',
  'staking',
  'restaking',
  'bridge',
  'canonical bridge',
  'insurance',
  'prediction',
  'stablecoin',
];


export const MODEL: ModelConstants = {
  // Launch odds, linearly interpolated between these [age_days, odds]
  // points, so a single day never halves the expected value. The points
  // follow the snapshot's own empirical 12-month hazard (round 3): it
  // rises with age to ~0.43 at 540-730 days, then collapses to ~0 after
  // three years. The 0.02 tail is a floor inside the bootstrap 90%
  // interval, not a point estimate. Unknown age is a TVL-mixture
  // estimate (0.23), biased high: the unknown-age group is only 21%
  // pre-token, so its protocols skew older than TVL suggests.
  launch_odds_points: [
    [0, 0.13],
    [90, 0.15],
    [180, 0.22],
    [365, 0.3],
    [540, 0.43],
    [730, 0.42],
    [1095, 0.02],
  ],
  launch_odds_unknown: 0.23,
  // How much wider the 50% interval gets when the age was imputed.
  interval_widen_low: 0.87,
  interval_widen_high: 1.33,
  // A mainnet-only farm needs at least this much capital, or gas eats it.
  mainnet_min_capital: 200,
  // The log fit's constants (see the header): L2 penalty 4 on the group
  // intercepts, gamma guardrail +/-1.2, groups below 5 live protocols
  // pool into "other", reference multiple anchored at $100M TVL.
  log_lambda: 4,
  log_gamma_cap: 1.2,
  min_group_support: 5,
  log_anchor_tvl: 100_000_000,
  // Repeated stratified 5-fold cross-validation runs 50 fixed seeds.
  cv_seeds: 50,
  // IRLS iterations for the L1 (least absolute deviations) fit.
  log_irls_iterations: 25,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-7';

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
    effective_multiple: number;
    reference_multiple_100m: number;
    size_adjustment: number;
    group: string;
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
  effective_multiple: number;
  reference_multiple_100m: number;
  size_adjustment: number;
  group: string;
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

/** The log-space calibration behind the implied values. */
export interface Calibration {
  method: string;
  n_live: number;
  // The fitted power law: ln(mcap) = alpha + beta x ln(tvl) + gamma_group.
  alpha: number;
  beta: number;
  // One fitted intercept per pooled group, with its live-protocol count.
  groups: { group: string; gamma: number; n: number }[];
  // Raw group -> live-protocol count, so the dashboard can apply the
  // same pooling rule the fit used.
  group_counts: Record<string, number>;
  interval_50: [number, number];
  // Leave-one-out validation (deterministic; the interval is built from it).
  loocv_mdape: number;
  loocv_spearman: number;
  loocv_factor_err: number;
  loocv_log_mae: number;
  loocv_q50: number;
  // Repeated stratified 5-fold validation, 50 fixed seeds (means).
  cv_mdape: number;
  cv_spearman: number;
  cv_spearman_sd: number;
  cv_factor_err: number;
  cv_log_mae: number;
  cv_q50: number;
  // The two-parameter baseline (no groups) on the same repeated splits.
  d0_mdape: number;
  d0_spearman: number;
  d0_factor_err: number;
  d0_log_mae: number;
  d0_q50: number;
  // Legacy aliases the dashboard's lede facts read: the deterministic
  // LOOCV median error and the repeated-CV mean per-fold Spearman.
  mdape: number;
  spearman: number;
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

/** The chance of a token launch in the next 12 months, from age alone, linearly interpolated between MODEL's points. Despite the name this is a 12-month probability, not odds: it multiplies the implied value directly. The curve rises from 0.13 at birth to 0.43 at 18 months, then falls to 0.02 by three years and stays there; survival is not intent. */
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
  for (const key of CATEGORY_GROUPS) {
    const plural = key === 'dex' ? '(?:es|s)?' : 's?';
    const re = new RegExp(`\\b${escapeRegExp(key)}${plural}\\b`);
    if (re.test(c) && key.length > bestLen) {
      best = key;
      bestLen = key.length;
    }
  }
  return best;
}

/** A fitted log model: the power law plus one intercept per pooled group. */
export interface LogFit {
  alpha: number;
  beta: number;
  gammas: Record<string, number>;
  groups: { group: string; gamma: number; n: number }[];
  group_counts: Record<string, number>;
  n_live: number;
}

/**
 * The pooled group a raw category group lands in, given the training
 * fold's live-protocol counts. Staking, liquid staking and restaking
 * merge into one staking family, CDP merges into lending, groups with
 * fewer than min_group_support live protocols pool into "other", and
 * protocols matching no group get their own "ungrouped" bucket — never
 * a flat default. The rule runs on the training fold's counts only, so
 * a test protocol's group never leaks into its own assignment.
 */
export function pooledGroup(raw: string | null, counts: Record<string, number>, model: ModelConstants = MODEL): string {
  if (raw === null) return '__ungrouped__';
  if (raw === 'staking' || raw === 'liquid staking' || raw === 'restaking') return 'staking-family';
  if (raw === 'cdp') return 'lending';
  if ((counts[raw] ?? 0) < model.min_group_support) return '__other__';
  return raw;
}

/** Raw group counts over a set of live-token protocols. */
function groupCounts(sample: SnapshotProtocol[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of sample) {
    const g = categoryGroup(p.category) ?? '__none__';
    counts[g] = (counts[g] ?? 0) + 1;
  }
  return counts;
}

/** Solve a small dense linear system by Gaussian elimination with partial pivoting. */
function solveLinear(matrix: number[][], rhs: number[]): number[] {
  const n = rhs.length;
  const a = matrix.map((row, i) => [...row, rhs[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]) > Math.abs(a[pivot]![col])) pivot = r;
    if (Math.abs(a[pivot]![col]) < 1e-12) throw new Error('solveLinear: singular system');
    if (pivot !== col) {
      const tmp = a[col]!;
      a[col] = a[pivot]!;
      a[pivot] = tmp;
    }
    for (let r = col + 1; r < n; r++) {
      const factor = a[r]![col] / a[col]![col];
      for (let c = col; c <= n; c++) a[r]![c] -= factor * a[col]![c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let sum = a[row]![n]!;
    for (let c = row + 1; c < n; c++) sum -= a[row]![c] * x[c]!;
    x[row] = sum / a[row]![row]!;
  }
  return x;
}

/**
 * Fit ln(mcap) = alpha + beta x ln(tvl) + gamma_group on a live sample
 * by L1 (least absolute deviations, by iteratively reweighted least
 * squares), with an L2 penalty of log_lambda on the group intercepts
 * only — the intercept and the slope are unpenalised, so the intercept
 * absorbs the protocol-weighted mean and the fit stays centred. Group
 * intercepts are capped at +/-log_gamma_cap as a guardrail.
 */
export function fitLogModel(sample: SnapshotProtocol[], model: ModelConstants = MODEL): LogFit {
  if (sample.length === 0) throw new Error('fitLogModel: no live-token protocols to fit on');
  const counts = groupCounts(sample);
  const pooled = (p: SnapshotProtocol): string => pooledGroup(categoryGroup(p.category), counts, model);
  const groups = [...new Set(sample.map(pooled))].sort();
  const index = new Map(groups.map((g, i) => [g, i]));
  const pDim = 2 + groups.length;
  const rows = sample.map((p) => {
    const row = new Array<number>(pDim).fill(0);
    row[0] = 1;
    row[1] = Math.log(p.tvl_usd);
    row[2 + index.get(pooled(p))!] = 1;
    return row;
  });
  const y = sample.map((p) => Math.log(p.mcap_usd!));
  const normalEquations = (weights: number[]): { ata: number[][]; atb: number[] } => {
    const ata: number[][] = Array.from({ length: pDim }, () => new Array<number>(pDim).fill(0));
    const atb = new Array<number>(pDim).fill(0);
    for (let i = 0; i < sample.length; i++) {
      const w = weights[i]!;
      for (let r = 0; r < pDim; r++) {
        atb[r] += w * rows[i]![r]! * y[i]!;
        for (let c = 0; c < pDim; c++) ata[r]![c] += w * rows[i]![r]! * rows[i]![c]!;
      }
    }
    for (let j = 2; j < pDim; j++) ata[j]![j] += model.log_lambda;
    return { ata, atb };
  };
  const ones = new Array<number>(sample.length).fill(1);
  const initial = normalEquations(ones);
  let theta = solveLinear(initial.ata, initial.atb);
  for (let iter = 0; iter < model.log_irls_iterations; iter++) {
    const residuals = sample.map((p, i) => {
      let pred = 0;
      for (let j = 0; j < pDim; j++) pred += rows[i]![j]! * theta[j]!;
      return y[i]! - pred;
    });
    const med = median(residuals);
    const mad = median(residuals.map((r) => Math.abs(r - med)));
    const scale = Math.max(1.4826 * mad, 0.1);
    const weights = residuals.map((r) => 1 / Math.max(Math.abs(r), 0.1 * scale));
    const { ata, atb } = normalEquations(weights);
    theta = solveLinear(ata, atb);
  }
  const gammas: Record<string, number> = {};
  for (const g of groups) {
    const v = theta[2 + index.get(g)!]!;
    gammas[g] = Math.min(model.log_gamma_cap, Math.max(-model.log_gamma_cap, v));
  }
  return {
    alpha: theta[0]!,
    beta: theta[1]!,
    gammas,
    groups: groups.map((g) => ({ group: g, gamma: gammas[g]!, n: sample.filter((p) => pooled(p) === g).length })),
    group_counts: counts,
    n_live: sample.length,
  };
}

/** The log-model implied value one protocol gets under `model`, with a fitted log model and the validation's 50% interval factors. */
export function impliedValueWith(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  fit: LogFit,
  interval?: [number, number],
): {
  implied: number;
  low: number;
  high: number;
  odds: number;
  expected: number;
  effectiveMultiple: number;
  referenceMultiple: number;
  sizeAdjustment: number;
  group: string;
  age: number | null;
  ageImputed: boolean;
} {
  const tvl = finite(protocol.tvl_usd, NaN);
  if (!Number.isFinite(tvl) || tvl <= 0) throw new Error(`impliedValueWith: ${protocol.slug} has no positive TVL`);
  const age = ageDays(asOf, protocol.listed_at);
  const ageImputed = age === null;
  const group = pooledGroup(categoryGroup(protocol.category), fit.group_counts, model);
  const gamma = fit.gammas[group] ?? 0;
  const logImplied = fit.alpha + fit.beta * Math.log(tvl) + gamma;
  const implied = Math.max(1, Math.round(Math.exp(logImplied)));
  // The multiple at the protocol's own TVL, and its $100M-anchored split:
  // effective = reference x (tvl / anchor)^(beta - 1).
  const referenceMultiple = Math.exp(fit.alpha + (fit.beta - 1) * Math.log(model.log_anchor_tvl) + gamma);
  const sizeAdjustment = (tvl / model.log_anchor_tvl) ** (fit.beta - 1);
  const effectiveMultiple = implied / tvl;
  const [low, high] = interval === undefined ? [implied, implied] : impliedInterval(implied, ageImputed, interval, model);
  const odds = round4(launchOdds(age, model));
  const expected = Math.max(1, Math.round(implied * odds));
  return { implied, low, high, odds, expected, effectiveMultiple, referenceMultiple, sizeAdjustment, group, age, ageImputed };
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

/** A mulberry32 seeded PRNG: the repeated cross-validation is deterministic. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Stratified 5-fold split: within each raw group, protocols are shuffled
 * by the seed and dealt round-robin, so every fold holds every group.
 * Pooling runs on the training fold's counts only, inside fitLogModel.
 */
export function stratifiedFolds(sample: SnapshotProtocol[], seed: number): SnapshotProtocol[][] {
  const rng = mulberry32(seed);
  const folds: SnapshotProtocol[][] = [[], [], [], [], []];
  const byGroup = new Map<string, SnapshotProtocol[]>();
  for (const p of sample) {
    const g = categoryGroup(p.category) ?? '__none__';
    const list = byGroup.get(g) ?? [];
    list.push(p);
    byGroup.set(g, list);
  }
  for (const g of [...byGroup.keys()].sort()) {
    const items = [...byGroup.get(g)!];
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [items[i], items[j]] = [items[j]!, items[i]!];
    }
    items.forEach((p, i) => folds[i % 5]!.push(p));
  }
  return folds;
}

/** Validation metrics over paired predictions and actuals. factor_err is the median multiplicative error, exp(median|ln(actual/predicted)|); q50 is the median actual/predicted ratio, so it shows systematic bias. */
export interface ValidationMetrics {
  mdape: number;
  spearman: number;
  factor_err: number;
  log_mae: number;
  q50: number;
}

export function validationMetrics(predicted: number[], actual: number[]): ValidationMetrics {
  const errors = predicted.map((pr, i) => Math.abs(pr - actual[i]!) / actual[i]!);
  const logErrors = predicted.map((pr, i) => Math.abs(Math.log(pr / actual[i]!)));
  const ratios = actual.map((ac, i) => ac / predicted[i]!);
  return {
    mdape: Math.round(median(errors) * 1000) / 1000,
    spearman: Math.round(spearman(predicted, actual) * 1000) / 1000,
    factor_err: Math.round(Math.exp(median(logErrors)) * 1000) / 1000,
    log_mae: Math.round((logErrors.reduce((a, b) => a + b, 0) / logErrors.length) * 1000) / 1000,
    q50: Math.round(median(ratios) * 1000) / 1000,
  };
}

/** The two-parameter baseline: ln(mcap) = alpha + beta x ln(tvl), no groups, fitted by closed-form OLS. */
export function fitD0(sample: SnapshotProtocol[]): { alpha: number; beta: number } {
  const xs = sample.map((p) => Math.log(p.tvl_usd));
  const ys = sample.map((p) => Math.log(p.mcap_usd!));
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < xs.length; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
  }
  const beta = sxx === 0 ? 0 : sxy / sxx;
  return { alpha: my - beta * mx, beta };
}

/** Predict one live protocol's market cap with a fitted log model. */
function predictLogMcap(p: SnapshotProtocol, fit: LogFit, model: ModelConstants): number {
  const group = pooledGroup(categoryGroup(p.category), fit.group_counts, model);
  return Math.max(1, Math.round(Math.exp(fit.alpha + fit.beta * Math.log(p.tvl_usd) + (fit.gammas[group] ?? 0))));
}

/** Leave-one-out predictions for a fit factory: each protocol is predicted by a model fitted on all the others. */
export function loocvPredictions(
  sample: SnapshotProtocol[],
  fitFor: (train: SnapshotProtocol[]) => { predict: (p: SnapshotProtocol) => number },
): { predicted: number[]; actual: number[]; ratios: number[] } {
  const predicted: number[] = [];
  const actual: number[] = [];
  const ratios: number[] = [];
  for (let i = 0; i < sample.length; i++) {
    const train = sample.filter((_, j) => j !== i);
    const fit = fitFor(train);
    const pr = fit.predict(sample[i]!);
    predicted.push(pr);
    actual.push(sample[i]!.mcap_usd!);
    ratios.push(sample[i]!.mcap_usd! / pr);
  }
  return { predicted, actual, ratios };
}

/**
 * The full validation of the log model: repeated stratified 5-fold
 * cross-validation over cv_seeds fixed seeds (metrics pooled over folds
 * within a seed, then averaged over seeds; Spearman is the mean per-fold
 * Spearman, not the pooled out-of-fold value), leave-one-out as the
 * deterministic check, and the D0 baseline on the same repeated splits.
 */
export function validateLogModel(
  sample: SnapshotProtocol[],
  model: ModelConstants,
): {
  repeated: ValidationMetrics & { spearman_sd: number };
  loocv: ValidationMetrics;
  loocv_ratios: number[];
  d0: ValidationMetrics;
} {
  const seedMetrics: ValidationMetrics[] = [];
  const seedSpearman: number[] = [];
  const seedD0: ValidationMetrics[] = [];
  for (let seed = 0; seed < model.cv_seeds; seed++) {
    const folds = stratifiedFolds(sample, seed);
    const predicted: number[] = [];
    const actual: number[] = [];
    const foldSpearman: number[] = [];
    const predictedD0: number[] = [];
    const actualD0: number[] = [];
    for (let f = 0; f < 5; f++) {
      const test = folds[f]!;
      const train = folds.flatMap((fo, j) => (j === f ? [] : fo));
      const fit = fitLogModel(train, model);
      const pr: number[] = [];
      const ac: number[] = [];
      for (const p of test) {
        pr.push(predictLogMcap(p, fit, model));
        ac.push(p.mcap_usd!);
      }
      foldSpearman.push(spearman(pr, ac));
      predicted.push(...pr);
      actual.push(...ac);
      const d0 = fitD0(train);
      for (const p of test) {
        predictedD0.push(Math.max(1, Math.round(Math.exp(d0.alpha + d0.beta * Math.log(p.tvl_usd)))));
        actualD0.push(p.mcap_usd!);
      }
    }
    seedSpearman.push(foldSpearman.reduce((a, b) => a + b, 0) / foldSpearman.length);
    const m = validationMetrics(predicted, actual);
    m.spearman = Math.round((foldSpearman.reduce((a, b) => a + b, 0) / foldSpearman.length) * 1000) / 1000;
    seedMetrics.push(m);
    seedD0.push(validationMetrics(predictedD0, actualD0));
  }
  const mean = (key: keyof ValidationMetrics): number =>
    Math.round((seedMetrics.reduce((a, m) => a + m[key], 0) / seedMetrics.length) * 1000) / 1000;
  const meanD0 = (key: keyof ValidationMetrics): number =>
    Math.round((seedD0.reduce((a, m) => a + m[key], 0) / seedD0.length) * 1000) / 1000;
  const spearmanMean = seedSpearman.reduce((a, b) => a + b, 0) / seedSpearman.length;
  const spearmanSd = Math.sqrt(seedSpearman.reduce((a, s) => a + (s - spearmanMean) ** 2, 0) / seedSpearman.length);
  const loocv = loocvPredictions(sample, (train) => {
    const fit = fitLogModel(train, model);
    return { predict: (p: SnapshotProtocol) => predictLogMcap(p, fit, model) };
  });
  return {
    repeated: {
      mdape: mean('mdape'),
      spearman: Math.round(spearmanMean * 1000) / 1000,
      spearman_sd: Math.round(spearmanSd * 1000) / 1000,
      factor_err: mean('factor_err'),
      log_mae: mean('log_mae'),
      q50: mean('q50'),
    },
    loocv: validationMetrics(loocv.predicted, loocv.actual),
    loocv_ratios: loocv.ratios,
    d0: { mdape: meanD0('mdape'), spearman: meanD0('spearman'), factor_err: meanD0('factor_err'), log_mae: meanD0('log_mae'), q50: meanD0('q50') },
  };
}

/** A quantile of a list, linearly interpolated. */
function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! * (1 - (pos - lo)) + sorted[hi]! * (pos - lo);
}

/** The full calibration: the log model fitted on the whole live sample, plus repeated stratified 5-fold validation, leave-one-out as the deterministic check, and the D0 baseline. The 50% interval is the interquartile range of the leave-one-out actual/predicted ratios. */
export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL, fit?: LogFit): Calibration {
  const sample = calibrationSample(snapshot);
  if (sample.length === 0) throw new Error('calibrate: no live-token protocols to calibrate on');
  const fitted = fit ?? fitLogModel(sample, model);
  const validation = validateLogModel(sample, model);
  const interval: [number, number] = [Math.round(quantile(validation.loocv_ratios, 0.25) * 1000) / 1000, Math.round(quantile(validation.loocv_ratios, 0.75) * 1000) / 1000];
  return {
    method: `Log-space L1 fit ln(mcap) = ${Math.round(fitted.alpha * 1000) / 1000} + ${Math.round(fitted.beta * 1000) / 1000} x ln(tvl) + gamma_group on ${sample.length} live-token protocols (L2 penalty ${model.log_lambda} on the group intercepts, capped at +/-${model.log_gamma_cap}); domain pooling (staking family, CDP into lending, groups below ${model.min_group_support} live protocols into "other", no-group protocols in their own "ungrouped" bucket). Validation: repeated stratified 5-fold cross-validation over ${model.cv_seeds} fixed seeds, plus leave-one-out cross-validation as the deterministic check. The 50% interval is the interquartile range of the leave-one-out actual/predicted ratios.`,
    n_live: sample.length,
    alpha: fitted.alpha,
    beta: fitted.beta,
    groups: fitted.groups,
    group_counts: fitted.group_counts,
    interval_50: interval,
    loocv_mdape: validation.loocv.mdape,
    loocv_spearman: validation.loocv.spearman,
    loocv_factor_err: validation.loocv.factor_err,
    loocv_log_mae: validation.loocv.log_mae,
    loocv_q50: validation.loocv.q50,
    cv_mdape: validation.repeated.mdape,
    cv_spearman: validation.repeated.spearman,
    cv_spearman_sd: validation.repeated.spearman_sd,
    cv_factor_err: validation.repeated.factor_err,
    cv_log_mae: validation.repeated.log_mae,
    cv_q50: validation.repeated.q50,
    d0_mdape: validation.d0.mdape,
    d0_spearman: validation.d0.spearman,
    d0_factor_err: validation.d0.factor_err,
    d0_log_mae: validation.d0.log_mae,
    d0_q50: validation.d0.q50,
    mdape: validation.loocv.mdape,
    spearman: validation.repeated.spearman,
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
  fit?: LogFit,
  interval?: [number, number],
): BoardRow[] {
  const sample = calibrationSample(snapshot);
  const fitted = fit ?? (sample.length > 0 ? fitLogModel(sample, model) : null);
  // No live sample, no calibrated interval: the range collapses to the point estimate.
  const range: [number, number] =
    interval ??
    (sample.length > 0
      ? (() => {
          const loocv = loocvPredictions(sample, (train) => {
            const f = fitLogModel(train, model);
            return { predict: (p: SnapshotProtocol) => predictLogMcap(p, f, model) };
          });
          return [Math.round(quantile(loocv.ratios, 0.25) * 1000) / 1000, Math.round(quantile(loocv.ratios, 0.75) * 1000) / 1000] as [number, number];
        })()
      : [1, 1]);
  if (fitted === null) throw new Error('buildBoard: no live-token protocols to fit on');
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
    .map((p) => ({ p, implied: impliedValueWith(p, snapshot.as_of, model, fitted, range).implied }))
    .sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0))
    .slice(0, EARLY_ROWS)
    .map((e) => e.p);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValueWith(p, snapshot.as_of, model, fitted, range);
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
      effective_multiple: Math.round(s.effectiveMultiple * 1000) / 1000,
      reference_multiple_100m: Math.round(s.referenceMultiple * 1000) / 1000,
      size_adjustment: Math.round(s.sizeAdjustment * 1000) / 1000,
      group: s.group,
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
    effective_multiple: row.model.effective_multiple,
    reference_multiple_100m: row.model.reference_multiple_100m,
    size_adjustment: row.model.size_adjustment,
    group: row.model.group,
    farm_cost: row.farm_cost,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const sample = calibrationSample(snapshot);
  const fit = fitLogModel(sample, model);
  const calibration = calibrate(snapshot, model, fit);
  const board = buildBoard(snapshot, model, fit, calibration.interval_50);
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
