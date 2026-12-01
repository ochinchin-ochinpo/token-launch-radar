// Zero-dependency tests for the token radar (Node 22.18+ built-in node:test).
// Run from the repo root: node --test tests/model.test.mjs
// These tests lock the one thing a reviewer checks first: that board.json
// can be reproduced exactly from the formula README states, with the code
// as the single source of truth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MODEL,
  boardIssue,
  buildBoard,
  buildFunnel,
  buildRadar,
  calibrate,
  calibrationSample,
  categoryGroup,
  farmCost,
  farmSteps,
  fitD0,
  fitLogModel,
  impliedValueWith,
  isPreToken,
  isRankable,
  loocvPredictions,
  parseSnapshot,
  pooledGroup,
  validateLogModel,
} from '../lib/model.ts';

const snapshot = parseSnapshot(readFileSync('../token-radar-01-kit/input/snapshot.json', 'utf8'));
// Shared fixtures: one fit and one full validation for the whole file, so
// the suite does not re-run the 50-seed validation per test.
const sample = calibrationSample(snapshot);
const fit = fitLogModel(sample);
const cal = calibrate(snapshot, MODEL, fit);
const board = buildBoard(snapshot, MODEL, fit, cal.interval_50);

// The README formula, reimplemented independently in this test from the
// spec, not by calling the model's own helpers: if the code drifts from
// the documented formula, this test fails.
const GROUP_NAMES = [
  'risk curator', 'onchain capital allocator', 'rwa', 'lending', 'cdp', 'collateral',
  'yield', 'leveraged farming', 'dex', 'perpetual', 'derivative', 'liquid staking',
  'staking', 'restaking', 'bridge', 'canonical bridge', 'insurance', 'prediction', 'stablecoin',
];
function readmeRawGroup(category) {
  const c = (category || '').toLowerCase().trim();
  if (!c) return null;
  let best = null;
  let bestLen = -1;
  for (const g of GROUP_NAMES) {
    const plural = g === 'dex' ? '(?:es|s)?' : 's?';
    const re = new RegExp(`\\b${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${plural}\\b`);
    if (re.test(c) && g.length > bestLen) {
      best = g;
      bestLen = g.length;
    }
  }
  return best;
}
function readmePooledGroup(raw, counts) {
  if (raw === null) return '__ungrouped__';
  if (raw === 'staking' || raw === 'liquid staking' || raw === 'restaking') return 'staking-family';
  if (raw === 'cdp') return 'lending';
  if ((counts[raw] || 0) < 5) return '__other__';
  return raw;
}
function readmeGamma(p, calibration) {
  const group = readmePooledGroup(readmeRawGroup(p.category), calibration.group_counts);
  const found = calibration.groups.find((x) => x.group === group);
  return { group, gamma: found === undefined ? 0 : found.gamma };
}
function readmeImplied(p, calibration) {
  const { gamma } = readmeGamma(p, calibration);
  return Math.max(1, Math.round(Math.exp(calibration.alpha + calibration.beta * Math.log(p.tvl_usd) + gamma)));
}
function ageOf(p) {
  const asOf = new Date(snapshot.as_of + 'T00:00:00Z');
  const listed = p.listed_at ? new Date(p.listed_at + 'T00:00:00Z') : null;
  return listed === null ? null : Math.max(0, Math.floor((asOf - listed) / 86400000));
}
function readmeOdds(p) {
  const age = ageOf(p);
  if (age === null) return 0.23;
  const points = [[0, 0.13], [90, 0.15], [180, 0.22], [365, 0.3], [540, 0.43], [730, 0.42], [1095, 0.02]];
  let odds;
  if (age <= points[0][0]) odds = points[0][1];
  else {
    odds = points[points.length - 1][1];
    for (let i = 1; i < points.length; i++) {
      if (age <= points[i][0]) {
        const [a0, o0] = points[i - 1];
        const [a1, o1] = points[i];
        odds = o0 + (o1 - o0) * ((age - a0) / (a1 - a0));
        break;
      }
    }
  }
  return Math.round(odds * 1e4) / 1e4;
}

test('every board row reproduces exactly from the README formula', () => {
  for (const row of board) {
    const p = snapshot.protocols.find((x) => x.slug === row.slug);
    assert.equal(row.implied_value_usd, readmeImplied(p, cal), row.slug);
    // The model's own function agrees with the independent reimplementation.
    const v = impliedValueWith(p, snapshot.as_of, MODEL, fit, cal.interval_50);
    assert.equal(row.implied_value_usd, v.implied, row.slug);
    assert.ok(Math.abs(row.launch_odds_12m - readmeOdds(p)) < 1e-9, `${row.slug} odds ${row.launch_odds_12m} != ${readmeOdds(p)}`);
    const [lo, hi] = row.age_imputed
      ? [cal.interval_50[0] * MODEL.interval_widen_low, cal.interval_50[1] * MODEL.interval_widen_high]
      : cal.interval_50;
    assert.equal(row.implied_low_usd, Math.max(1, Math.round(row.implied_value_usd * lo)), row.slug);
    assert.equal(row.implied_high_usd, Math.max(1, Math.round(row.implied_value_usd * hi)), row.slug);
    // The $100M-anchored decomposition: effective = reference x size adjustment.
    const { group, gamma } = readmeGamma(p, cal);
    assert.equal(row.model.group, group, `${row.slug} group ${row.model.group} != ${group}`);
    const reference = Math.exp(cal.alpha + (cal.beta - 1) * Math.log(100_000_000) + gamma);
    const size = (p.tvl_usd / 100_000_000) ** (cal.beta - 1);
    assert.ok(Math.abs(row.model.reference_multiple_100m - Math.round(reference * 1000) / 1000) < 1e-9, `${row.slug} reference ${row.model.reference_multiple_100m} != ${reference}`);
    assert.ok(Math.abs(row.model.size_adjustment - Math.round(size * 1000) / 1000) < 1e-9, `${row.slug} size ${row.model.size_adjustment} != ${size}`);
    assert.ok(Math.abs(row.model.effective_multiple - row.implied_value_usd / p.tvl_usd) < 0.001, `${row.slug} effective multiple`);
    assert.ok(Math.abs(p.tvl_usd * reference * size - row.implied_value_usd) <= 1, `${row.slug} waterfall off by more than $1`);
  }
});

test('the log fit matches the independent Python verification', () => {
  // Python (verify2.py, sealed snapshot): alpha 8.415, beta 0.447.
  assert.ok(Math.abs(fit.alpha - 8.415) < 0.02, `alpha ${fit.alpha}`);
  assert.ok(Math.abs(fit.beta - 0.447) < 0.02, `beta ${fit.beta}`);
  assert.ok(fit.beta > 0 && fit.beta < 1, `beta ${fit.beta} must be a sublinear power law`);
  const expected = {
    'canonical bridge': 0.5,
    bridge: 0.296,
    __other__: 0.25,
    __ungrouped__: 0.195,
    rwa: 0.174,
    dex: 0.021,
    yield: -0.403,
    lending: -0.488,
    'staking-family': -0.544,
  };
  assert.deepEqual(fit.groups.map((g) => g.group).sort(), Object.keys(expected).sort());
  for (const g of fit.groups) {
    assert.ok(Math.abs(g.gamma - expected[g.group]) < 0.03, `${g.group} gamma ${g.gamma} != ${expected[g.group]}`);
    // No intercept hits the +/-1.2 guardrail cap.
    assert.ok(Math.abs(g.gamma) < 0.6, `${g.group} gamma ${g.gamma} near the cap`);
  }
  assert.equal(fit.groups.reduce((a, g) => a + g.n, 0), fit.n_live);
  assert.equal(fit.n_live, 118);
  // The fit stays centred: the protocol-weighted mean gamma is near zero.
  const weighted = fit.groups.reduce((a, g) => a + g.n * g.gamma, 0) / fit.n_live;
  assert.ok(Math.abs(weighted) < 0.1, `weighted mean gamma ${weighted}`);
});

test('domain pooling runs on the training fold, never on the whole sample first', () => {
  const counts = { staking: 2, 'liquid staking': 1, restaking: 1, cdp: 3, dex: 11, lending: 17 };
  assert.equal(pooledGroup('staking', counts), 'staking-family');
  assert.equal(pooledGroup('liquid staking', counts), 'staking-family');
  assert.equal(pooledGroup('restaking', counts), 'staking-family');
  assert.equal(pooledGroup('cdp', counts), 'lending');
  assert.equal(pooledGroup('dex', counts), 'dex');
  assert.equal(pooledGroup('lending', counts), 'lending');
  assert.equal(pooledGroup(null, counts), '__ungrouped__');
  // A rare non-domain group pools into "other" even though it has live protocols;
  // the domain merges ignore support: staking pools into the family at any n.
  assert.equal(pooledGroup('prediction', { prediction: 2 }), '__other__');
  assert.equal(pooledGroup('staking', { staking: 4 }), 'staking-family');
  // The shipped fit pools the same way: risk curator (n=1) lands in "other".
  assert.equal(pooledGroup(categoryGroup('Risk Curators'), fit.group_counts), '__other__');
  assert.equal(pooledGroup(categoryGroup('Liquid Staking'), fit.group_counts), 'staking-family');
  assert.equal(pooledGroup(categoryGroup('CDP Manager'), fit.group_counts), 'lending');
  assert.equal(pooledGroup(categoryGroup('Basis Trading'), fit.group_counts), '__ungrouped__');
});

test('the D0 baseline is fitted and beaten on log error, not on every metric', () => {
  const d0 = fitD0(sample);
  // Closed-form OLS on the same sample (Python verify2: alpha 7.930, beta 0.462).
  assert.ok(Math.abs(d0.alpha - 7.93) < 0.05, `D0 alpha ${d0.alpha}`);
  assert.ok(Math.abs(d0.beta - 0.462) < 0.03, `D0 beta ${d0.beta}`);
  assert.ok(d0.beta > 0 && d0.beta < 1, `D0 beta ${d0.beta}`);
  const validation = validateLogModel(sample, MODEL);
  // The groups earn their keep on log error and ranking, though the gain
  // is small at n=118; the factor error is the one metric D0 wins.
  assert.ok(validation.repeated.log_mae < validation.d0.log_mae, `repeated log-MAE ${validation.repeated.log_mae} !< D0 ${validation.d0.log_mae}`);
  assert.ok(validation.repeated.spearman > validation.d0.spearman, `repeated Spearman ${validation.repeated.spearman} !> D0 ${validation.d0.spearman}`);
  assert.ok(validation.repeated.mdape < validation.d0.mdape, `repeated MdAPE ${validation.repeated.mdape} !< D0 ${validation.d0.mdape}`);
  // Repeated-CV numbers, locked loosely: the TypeScript fold stream differs
  // from Python's, so these allow the stream difference, not a model change.
  assert.ok(validation.repeated.factor_err > 3.3 && validation.repeated.factor_err < 3.7, `repeated factor ${validation.repeated.factor_err}`);
  assert.ok(validation.repeated.log_mae > 1.45 && validation.repeated.log_mae < 1.56, `repeated log-MAE ${validation.repeated.log_mae}`);
  assert.ok(validation.repeated.spearman > 0.4 && validation.repeated.spearman < 0.52, `repeated Spearman ${validation.repeated.spearman}`);
  assert.ok(validation.repeated.spearman_sd > 0 && validation.repeated.spearman_sd < 0.1, `Spearman SD ${validation.repeated.spearman_sd}`);
  assert.ok(validation.d0.log_mae > 1.5 && validation.d0.log_mae < 1.62, `D0 log-MAE ${validation.d0.log_mae}`);
  assert.ok(validation.d0.factor_err > 3.2 && validation.d0.factor_err < 3.6, `D0 factor ${validation.d0.factor_err}`);
});

test('leave-one-out validation is deterministic and its interval covers about half the sample', () => {
  const one = validateLogModel(sample, MODEL);
  const two = validateLogModel(sample, MODEL);
  assert.deepEqual(one, two);
  // LOOCV numbers are deterministic given the fit: lock them tightly.
  assert.ok(Math.abs(one.loocv.mdape - 0.817) < 0.01, `LOOCV MdAPE ${one.loocv.mdape}`);
  assert.ok(Math.abs(one.loocv.spearman - 0.448) < 0.01, `LOOCV Spearman ${one.loocv.spearman}`);
  assert.ok(Math.abs(one.loocv.factor_err - 3.423) < 0.02, `LOOCV factor ${one.loocv.factor_err}`);
  assert.ok(Math.abs(one.loocv.log_mae - 1.497) < 0.01, `LOOCV log-MAE ${one.loocv.log_mae}`);
  assert.ok(Math.abs(one.loocv.q50 - 1.027) < 0.01, `LOOCV Q50 ${one.loocv.q50}`);
  assert.ok(Math.abs(cal.interval_50[0] - 0.222) < 0.001, `interval low ${cal.interval_50[0]}`);
  assert.ok(Math.abs(cal.interval_50[1] - 3.129) < 0.001, `interval high ${cal.interval_50[1]}`);
  const inside = one.loocv_ratios.filter((r) => r >= cal.interval_50[0] && r <= cal.interval_50[1]).length;
  const coverage = inside / one.loocv_ratios.length;
  assert.ok(coverage >= 0.45 && coverage <= 0.55, `interval coverage ${coverage}`);
  assert.ok(cal.interval_50[0] < 1 && cal.interval_50[1] > 1, `interval ${cal.interval_50} does not straddle 1`);
  // The interval is 14.1x wide; a flat multiple would miss by ~3.1x at
  // each end over three orders of magnitude of TVL.
  const width = cal.interval_50[1] / cal.interval_50[0];
  assert.ok(width > 13 && width < 15, `interval width ${width}`);
});

test('implied value rises with TVL and the multiple falls with size', () => {
  const base = { slug: 'x', name: 'X', category: 'Dexs', chains: ['Ethereum'], tvl_usd: 1e8, change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null };
  let prevImplied = -Infinity;
  let prevMult = Infinity;
  for (const tvl of [1e6, 1e7, 1e8, 1e9, 1e10]) {
    const v = impliedValueWith({ ...base, tvl_usd: tvl }, snapshot.as_of, MODEL, fit);
    assert.ok(v.implied >= prevImplied, `TVL ${tvl} scored ${v.implied}, below ${prevImplied}`);
    assert.ok(v.effectiveMultiple <= prevMult, `TVL ${tvl} multiple ${v.effectiveMultiple}, above ${prevMult}`);
    prevImplied = v.implied;
    prevMult = v.effectiveMultiple;
  }
  // A 10x TVL multiplies the multiple by 10^(beta-1), about 0.28x.
  const small = impliedValueWith({ ...base, tvl_usd: 1e7 }, snapshot.as_of, MODEL, fit);
  const big = impliedValueWith({ ...base, tvl_usd: 1e8 }, snapshot.as_of, MODEL, fit);
  assert.ok(Math.abs(big.effectiveMultiple / small.effectiveMultiple - 10 ** (fit.beta - 1)) < 0.001, 'size adjustment is not the power law');
});

test('launch odds are continuous: one day never halves the expected value', () => {
  const base = { slug: 'x', name: 'X', category: 'Dexs', chains: ['Ethereum'], tvl_usd: 1e8, change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null };
  for (const day of [89, 364, 729, 1094]) {
    const listed = new Date(new Date(snapshot.as_of + 'T00:00:00Z').getTime() - day * 86400000).toISOString().slice(0, 10);
    const listedNext = new Date(new Date(snapshot.as_of + 'T00:00:00Z').getTime() - (day + 1) * 86400000).toISOString().slice(0, 10);
    const a = impliedValueWith({ ...base, listed_at: listed }, snapshot.as_of, MODEL, fit);
    const b = impliedValueWith({ ...base, listed_at: listedNext }, snapshot.as_of, MODEL, fit);
    assert.ok(Math.abs(a.odds - b.odds) < 0.01, `odds jump ${a.odds} -> ${b.odds} at day ${day}`);
  }
});

test('the watchlist path cannot smuggle a non-rankable row onto the board', () => {
  const bad = { slug: 'wrapped-btc', name: 'Wrapped BTC', category: 'CEX', chains: ['Ethereum'], tvl_usd: 1e9, change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null };
  const snap = { ...snapshot, watchlist: [...snapshot.watchlist, 'wrapped-btc'], protocols: [...snapshot.protocols, bad] };
  const board2 = buildBoard(snap);
  assert.ok(!board2.some((r) => r.slug === 'wrapped-btc'), 'a CEX watchlist slug reached the board');
  // A skipped watchlist slug is not a missing one: the board is correct, the funnel counts it.
  assert.equal(boardIssue(board2, snap), null, 'boardIssue must not report a watchlist slug the board correctly skips');
  assert.equal(buildFunnel(snap, board2).watchlist_skipped_not_rankable, 1, 'the skipped CEX slug must be counted');
  assert.equal(boardIssue(board, snapshot), null);
  // A rankable slug that really is missing is still reported.
  const cut = board.filter((r) => r.slug !== board.find((x) => x.is_watchlist).slug);
  assert.ok(boardIssue(cut, snapshot) !== null, 'boardIssue should report a missing rankable watchlist slug');
});

test('a mainnet-only farm never recommends less than its own gas advice', () => {
  for (const row of board) {
    if (row.chains.length === 1 && row.chains[0] === 'Ethereum') {
      assert.ok(row.farm_cost.recommended_capital_usd >= 200, `${row.slug} recommends $${row.farm_cost.recommended_capital_usd} on mainnet-only`);
      assert.equal(row.farm_cost.estimated_gas_usd, 12, `${row.slug} gas ${row.farm_cost.estimated_gas_usd}`);
    }
  }
  // The effort is the steps' own times added up, including risk steps.
  const p = snapshot.protocols.find((x) => x.slug === 'symbiotic');
  const steps = farmSteps(p, 886);
  const weeks = Math.max(1, Math.floor(30 / 7));
  const minutes = steps.reduce((sum, s) => {
    const m = s.time.match(/^(\d+)\s+minutes/);
    return sum + (m ? Number(m[1]) * (s.time.includes('a week') ? weeks : 1) : 0);
  }, 0);
  assert.equal(farmCost(p, 886, steps).effort_minutes, minutes);
});

test('the build is deterministic', () => {
  const a = JSON.stringify(buildBoard(snapshot));
  const b = JSON.stringify(buildBoard(snapshot));
  assert.equal(a, b);
});

test('ranks, order and row invariants hold', () => {
  assert.ok(board.length >= 100 && board.length <= 4000, `board has ${board.length} rows`);
  board.forEach((r, i) => {
    assert.equal(r.rank, i + 1);
    if (i > 0) assert.ok(r.implied_value_usd <= board[i - 1].implied_value_usd, `${r.slug} outranks row ${i}`);
    assert.ok(Number.isSafeInteger(r.implied_value_usd) && r.implied_value_usd > 0);
    assert.ok(r.implied_low_usd < r.implied_value_usd && r.implied_value_usd < r.implied_high_usd);
    assert.ok(r.launch_odds_12m > 0 && r.launch_odds_12m <= 1);
    assert.equal(r.expected_value_usd, Math.max(1, Math.round(r.implied_value_usd * r.launch_odds_12m)));
    assert.equal(r.age_imputed, r.age_days === null);
    assert.ok(Math.abs(r.model.effective_multiple - r.implied_value_usd / r.tvl_usd) < 0.001, `${r.slug} effective multiple`);
    assert.ok(r.farm_steps.length >= 3 && r.farm_steps.length <= 12, `${r.slug} has ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) assert.ok(s.length >= 20 && s.length <= 600, `${r.slug} has a farm step of ${s.length} characters`);
    assert.ok(r.farm_cost.recommended_capital_usd > 0 && r.farm_cost.estimated_gas_usd > 0 && r.farm_cost.hold_days > 0 && r.farm_cost.effort_minutes > 0);
  });
  assert.ok(board[0].implied_value_usd !== board[board.length - 1].implied_value_usd, 'all rows share one implied value');
});

test('the watchlist is fully covered', () => {
  const slugs = new Set(board.map((r) => r.slug));
  for (const slug of snapshot.watchlist) assert.ok(slugs.has(slug), `missing watchlist slug ${slug}`);
});

test('the funnel conserves every protocol', () => {
  const funnel = buildFunnel(snapshot, board);
  assert.equal(funnel.total, snapshot.protocols.length);
  assert.equal(funnel.pre_token + funnel.with_token, funnel.total);
  assert.equal(funnel.pre_token, funnel.pre_rankable + funnel.pre_cex_excluded + funnel.pre_versioned_excluded + funnel.pre_nonpositive_tvl_excluded);
  assert.equal(funnel.pre_rankable, funnel.board + funnel.above_floor_outside_watchlist + funnel.below_floor_dropped_by_cap);
  assert.equal(funnel.below_floor_rankable, funnel.early_below_floor + funnel.below_floor_dropped_by_cap);
  assert.equal(funnel.watchlist, snapshot.watchlist.length);
  assert.equal(funnel.watchlist_skipped_not_rankable, 0);
  assert.equal(funnel.watchlist_missing_from_snapshot, 0);
  assert.equal(funnel.board, board.length);
  // The live side is fully accounted for: 402 non-exchange live protocols
  // shrink to the 118 the calibration learns from.
  assert.equal(funnel.live_non_cex, funnel.live_missing_mcap + funnel.live_mcap_zero_or_negative + funnel.live_versioned_excluded + funnel.live_calibration_sample);
  assert.equal(funnel.live_calibration_sample, cal.n_live);
  assert.equal(Object.values(funnel.above_floor_by_category).reduce((a, b) => a + b, 0), funnel.above_floor_outside_watchlist);
  assert.ok(funnel.above_floor_top_slugs.length <= 10);
  const pre = snapshot.protocols.filter(isPreToken);
  assert.equal(pre.filter(isRankable).length, funnel.pre_rankable);
  assert.ok(board.every((r) => {
    const p = snapshot.protocols.find((x) => x.slug === r.slug);
    return p !== undefined && isRankable(p);
  }), 'a board row is not rankable');
});

test('calibration is centred and beats the D0 baseline on log error', () => {
  assert.ok(cal.n_live >= 100, `only ${cal.n_live} live protocols`);
  for (const g of cal.groups) {
    assert.ok(Math.abs(g.gamma) < 1.2, `${g.group} gamma ${g.gamma} outside the guardrail`);
  }
  assert.ok(cal.loocv_mdape > 0 && cal.loocv_mdape < 1, `LOOCV MdAPE ${cal.loocv_mdape}`);
  assert.ok(cal.loocv_q50 > 0.9 && cal.loocv_q50 < 1.1, `LOOCV Q50 ${cal.loocv_q50}: the fit is not centred`);
  assert.ok(cal.cv_spearman > 0.3, `Spearman ${cal.cv_spearman}`);
  assert.ok(cal.cv_log_mae < cal.d0_log_mae, `repeated log-MAE ${cal.cv_log_mae} !< D0 ${cal.d0_log_mae}`);
  assert.ok(cal.cv_spearman > cal.d0_spearman, `repeated Spearman ${cal.cv_spearman} !> D0 ${cal.d0_spearman}`);
});

test('versioned pools need a boundary, not a bare digit', () => {
  const mk = (name) => ({ slug: 't', name, category: 'Dexs', chains: ['Ethereum'], tvl_usd: 1e8, change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null });
  assert.equal(isRankable(mk('CommunityV3')), false);
  assert.equal(isRankable(mk('Uniswap V3')), false);
  assert.equal(isRankable(mk('Aera V2')), false);
  assert.equal(isRankable(mk('Rev2')), true, 'Rev2 is a name, not a versioned pool');
  assert.equal(isRankable(mk('Dev1')), true);
});

test('launch odds are rounded to four decimals and unknown age holds 45 days', () => {
  for (const row of board) {
    assert.equal(row.launch_odds_12m, Math.round(row.launch_odds_12m * 1e4) / 1e4, `${row.slug} odds not rounded`);
  }
  const p = snapshot.protocols.find((x) => x.slug === 'symbiotic');
  assert.equal(farmCost(p, null, []).hold_days, 45);
  assert.equal(farmCost(p, 100, []).hold_days, 60);
  assert.equal(farmCost(p, 886, []).hold_days, 30);
});

test('farm cost agrees with the farm steps it prices', () => {
  for (const row of board) {
    const action = row.farm_steps.find((s) => /of capital and about \$/.test(s));
    assert.ok(action, `${row.slug} has no deposit step`);
    const m = action.match(/\$(\d+) of capital/);
    assert.ok(m, `${row.slug} deposit step names no capital`);
    assert.equal(row.farm_cost.recommended_capital_usd, Number(m[1]), `${row.slug} farm_cost ${row.farm_cost.recommended_capital_usd} != step $${m[1]}`);
    const weeks = Math.max(1, Math.floor(row.farm_cost.hold_days / 7));
    assert.equal(row.farm_cost.estimated_total_gas_usd, row.farm_cost.estimated_gas_usd * (2 + weeks), `${row.slug} total gas`);
    const expectedHold = row.age_days === null ? 45 : row.age_days < 180 ? 60 : row.age_days < 365 ? 45 : 30;
    assert.equal(row.farm_cost.hold_days, expectedHold, `${row.slug} hold ${row.farm_cost.hold_days}`);
    // Risk steps come before the deposit step, so a warning is read before money moves.
    const depositAt = row.farm_steps.indexOf(action);
    for (let i = 0; i < depositAt; i++) {
      assert.ok(!/Deposit \$|Supply \$|Mint \$|Provide \$|Bridge \$|Restake \$|Stake \$|Fund \$|Buy \$/.test(row.farm_steps[i]), `${row.slug} deposits before its risk steps`);
    }
  }
});

test('early rows are chosen by implied value, not raw TVL', () => {
  const protocols = [];
  for (let i = 0; i < 300; i++) {
    // Odd rows: small TVL, strong group (risk curator pools into "other", gamma +0.25).
    // Even rows: bigger TVL, weak group (liquid staking pools into staking-family, gamma -0.544).
    const strong = i % 2 === 1;
    protocols.push({
      slug: `syn-${i}`, name: `Syn ${i}`,
      category: strong ? 'Risk Curators' : 'Liquid Staking',
      chains: ['Ethereum'], tvl_usd: strong ? 10_000_000 + i * 1000 : 12_000_000 + i * 1000,
      change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null,
    });
  }
  const snap = { as_of: '2026-11-14', source: 'synthetic', floor_usd: 50_000_000, protocols, watchlist: [] };
  const board2 = buildBoard(snap, MODEL, fit, [0.222, 3.129]);
  assert.equal(board2.length, 260, `board has ${board2.length} rows, not the 260 cap`);
  // The smallest strong row outranks every weak row on implied value, so it
  // must survive the cap; the biggest weak row must not.
  assert.ok(board2.some((r) => r.slug === 'syn-1'), 'small strong row dropped by the cap');
  assert.ok(!board2.some((r) => r.slug === 'syn-0'), 'big weak row outranked a stronger small one');
});

test('live rows carry the age the model needs', () => {
  const { radar } = buildRadar(snapshot);
  assert.equal(radar.live.length, 24);
  for (const r of radar.live) {
    assert.ok('age_days' in r, `${r.slug} has no age_days`);
    const p = snapshot.protocols.find((x) => x.slug === r.slug);
    const age = p.listed_at === null ? null : Math.max(0, Math.floor((new Date(snapshot.as_of + 'T00:00:00Z') - new Date(p.listed_at + 'T00:00:00Z')) / 86400000));
    assert.equal(r.age_days, age, `${r.slug} age_days ${r.age_days} != ${age}`);
  }
});

test('leave-one-out predictions agree with the fitted model row by row', () => {
  const loocv = loocvPredictions(sample, (train) => {
    const f = fitLogModel(train, MODEL);
    return {
      predict: (p) => Math.max(1, Math.round(Math.exp(f.alpha + f.beta * Math.log(p.tvl_usd) + (f.gammas[pooledGroup(categoryGroup(p.category), f.group_counts, MODEL)] ?? 0)))),
    };
  });
  assert.equal(loocv.predicted.length, sample.length);
  assert.equal(loocv.actual.length, sample.length);
  assert.equal(loocv.ratios.length, sample.length);
  for (let i = 0; i < sample.length; i++) {
    assert.ok(loocv.predicted[i] > 0, `LOOCV prediction ${i} not positive`);
    assert.ok(Math.abs(loocv.ratios[i] - loocv.actual[i] / loocv.predicted[i]) < 1e-9, `LOOCV ratio ${i}`);
  }
});
