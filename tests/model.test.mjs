// Zero-dependency tests for the token radar (Node 22.18+ built-in node:test).
// Run from the repo root: node --test tests/model.test.mjs
// These tests lock the one thing a reviewer checks first: that board.json
// can be reproduced exactly from the formula README states, with the code
// as the single source of truth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CATEGORY_MULTIPLES,
  MODEL,
  boardIssue,
  buildBoard,
  buildFunnel,
  buildRadar,
  calibrate,
  calibrateMultiples,
  calibrationSample,
  farmCost,
  farmSteps,
  impliedValueWith,
  isPreToken,
  isRankable,
  parseSnapshot,
  validateMultiples,
} from '../lib/model.ts';

const snapshot = parseSnapshot(readFileSync('../token-radar-01-kit/input/snapshot.json', 'utf8'));

// The README formula, reimplemented independently in this test from the
// spec, not by calling the model's own helpers: if the code drifts from
// the documented formula, this test fails.
function ageOf(p) {
  const asOf = new Date(snapshot.as_of + 'T00:00:00Z');
  const listed = p.listed_at ? new Date(p.listed_at + 'T00:00:00Z') : null;
  return listed === null ? null : Math.max(0, Math.floor((asOf - listed) / 86400000));
}
function readmeImplied(p, table) {
  const age = ageOf(p);
  const raw = typeof p.change_7d === 'number' ? p.change_7d : 0;
  const growth = Math.min(30, Math.max(-60, raw));
  const growthMult = 1 + (growth / 100) * 0.5;
  let decline = 1.0;
  if (growth < -30) decline = 1 - 0.1 * Math.min(1, (-growth - 30) / 30);
  let maturity;
  if (age === null) maturity = 0.75;
  else if (age < 90) maturity = 0.65;
  else if (age < 365) maturity = 0.65 + 0.25 * ((age - 90) / 275);
  else if (age < 1095) maturity = 0.9 + 0.1 * ((age - 365) / 730);
  else maturity = 1.0;
  const chains = p.chains.length >= 3 ? 1.08 : p.chains.length === 2 ? 1.04 : p.chains.length === 1 ? 1.0 : 0.95;
  const groups = Object.keys(table);
  let mult = 0.25;
  let bestLen = -1;
  for (const g of groups) {
    const plural = g === 'dex' ? '(?:es|s)?' : 's?';
    const re = new RegExp(`\\b${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${plural}\\b`);
    if (re.test((p.category || '').toLowerCase()) && g.length > bestLen) {
      mult = table[g];
      bestLen = g.length;
    }
  }
  return Math.max(1, Math.round(p.tvl_usd * mult * growthMult * maturity * chains * decline));
}
function readmeOdds(p) {
  const age = ageOf(p);
  if (age === null) return 0.35;
  const points = [[0, 0.2], [90, 0.45], [365, 0.65], [730, 0.45], [1095, 0.25]];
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
  const cal = calibrate(snapshot);
  const board = buildBoard(snapshot, MODEL, cal.multiples, cal.interval_50);
  for (const row of board) {
    const p = snapshot.protocols.find((x) => x.slug === row.slug);
    assert.equal(row.implied_value_usd, readmeImplied(p, cal.multiples), row.slug);
    // The model's own function agrees with the independent reimplementation.
    const v = impliedValueWith(p, snapshot.as_of, MODEL, cal.multiples, cal.interval_50);
    assert.equal(row.implied_value_usd, v.implied, row.slug);
    assert.ok(Math.abs(row.launch_odds_12m - readmeOdds(p)) < 1e-9, `${row.slug} odds ${row.launch_odds_12m} != ${readmeOdds(p)}`);
    const [lo, hi] = row.age_imputed
      ? [cal.interval_50[0] * MODEL.interval_widen_low, cal.interval_50[1] * MODEL.interval_widen_high]
      : cal.interval_50;
    assert.equal(row.implied_low_usd, Math.max(1, Math.round(row.implied_value_usd * lo)), row.slug);
    assert.equal(row.implied_high_usd, Math.max(1, Math.round(row.implied_value_usd * hi)), row.slug);
  }
});

test('growth is monotone: a bigger 7d jump never scores lower', () => {
  const base = { slug: 'x', name: 'X', category: 'Dexs', chains: ['Ethereum'], tvl_usd: 1e8, change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null };
  const table = calibrateMultiples(calibrationSample(snapshot));
  let prev = -Infinity;
  for (const change of [30, 60, 99, 100, 100.01, 101, 200, 4448]) {
    const v = impliedValueWith({ ...base, change_7d: change }, snapshot.as_of, MODEL, table).implied;
    assert.ok(v >= prev, `change ${change}% scored ${v}, below ${prev}`);
    prev = v;
  }
  // The cap is exactly 1.15 at +30% and a triple-digit spike gets the same.
  const at30 = impliedValueWith({ ...base, change_7d: 30 }, snapshot.as_of, MODEL, table);
  const at4448 = impliedValueWith({ ...base, change_7d: 4448 }, snapshot.as_of, MODEL, table);
  assert.equal(at4448.growthMult, at30.growthMult);
});

test('launch odds are continuous: one day never halves the expected value', () => {
  const base = { slug: 'x', name: 'X', category: 'Dexs', chains: ['Ethereum'], tvl_usd: 1e8, change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null };
  const table = calibrateMultiples(calibrationSample(snapshot));
  for (const day of [89, 364, 729, 1094]) {
    const listed = new Date(new Date(snapshot.as_of + 'T00:00:00Z').getTime() - day * 86400000).toISOString().slice(0, 10);
    const listedNext = new Date(new Date(snapshot.as_of + 'T00:00:00Z').getTime() - (day + 1) * 86400000).toISOString().slice(0, 10);
    const a = impliedValueWith({ ...base, listed_at: listed }, snapshot.as_of, MODEL, table);
    const b = impliedValueWith({ ...base, listed_at: listedNext }, snapshot.as_of, MODEL, table);
    assert.ok(Math.abs(a.odds - b.odds) < 0.01, `odds jump ${a.odds} -> ${b.odds} at day ${day}`);
  }
});

test('the 50% interval covers about half the out-of-sample live sample', () => {
  const cal = calibrate(snapshot);
  const cv = validateMultiples(calibrationSample(snapshot), snapshot.as_of, MODEL, (train) => calibrateMultiples(train));
  const inside = cv.ratios.filter((r) => r >= cal.interval_50[0] && r <= cal.interval_50[1]).length;
  const coverage = inside / cv.ratios.length;
  assert.ok(coverage >= 0.45 && coverage <= 0.55, `interval coverage ${coverage}`);
  assert.ok(cal.interval_50[0] < 1 && cal.interval_50[1] > 1, `interval ${cal.interval_50} does not straddle 1`);
});

test('the watchlist path cannot smuggle a non-rankable row onto the board', () => {
  const bad = { slug: 'wrapped-btc', name: 'Wrapped BTC', category: 'CEX', chains: ['Ethereum'], tvl_usd: 1e9, change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null };
  const snap = { ...snapshot, watchlist: [...snapshot.watchlist, 'wrapped-btc'], protocols: [...snapshot.protocols, bad] };
  const board = buildBoard(snap);
  assert.ok(!board.some((r) => r.slug === 'wrapped-btc'), 'a CEX watchlist slug reached the board');
  // A skipped watchlist slug is not a missing one: the board is correct, the funnel counts it.
  assert.equal(boardIssue(board, snap), null, 'boardIssue must not report a watchlist slug the board correctly skips');
  assert.equal(buildFunnel(snap, board).watchlist_skipped_not_rankable, 1, 'the skipped CEX slug must be counted');
  assert.equal(boardIssue(buildBoard(snapshot), snapshot), null);
  // A rankable slug that really is missing is still reported.
  const full = buildBoard(snapshot);
  const cut = full.filter((r) => r.slug !== full.find((x) => x.is_watchlist).slug);
  assert.ok(boardIssue(cut, snapshot) !== null, 'boardIssue should report a missing rankable watchlist slug');
});

test('a mainnet-only farm never recommends less than its own gas advice', () => {
  const board = buildBoard(snapshot);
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
  const board = buildBoard(snapshot);
  assert.ok(board.length >= 100 && board.length <= 4000, `board has ${board.length} rows`);
  board.forEach((r, i) => {
    assert.equal(r.rank, i + 1);
    if (i > 0) assert.ok(r.implied_value_usd <= board[i - 1].implied_value_usd, `${r.slug} outranks row ${i}`);
    assert.ok(Number.isSafeInteger(r.implied_value_usd) && r.implied_value_usd > 0);
    assert.ok(r.implied_low_usd < r.implied_value_usd && r.implied_value_usd < r.implied_high_usd);
    assert.ok(r.launch_odds_12m > 0 && r.launch_odds_12m <= 1);
    assert.equal(r.expected_value_usd, Math.max(1, Math.round(r.implied_value_usd * r.launch_odds_12m)));
    assert.equal(r.age_imputed, r.age_days === null);
    assert.ok(r.farm_steps.length >= 3 && r.farm_steps.length <= 12, `${r.slug} has ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) assert.ok(s.length >= 20 && s.length <= 600, `${r.slug} has a farm step of ${s.length} characters`);
    assert.ok(r.farm_cost.recommended_capital_usd > 0 && r.farm_cost.estimated_gas_usd > 0 && r.farm_cost.hold_days > 0 && r.farm_cost.effort_minutes > 0);
  });
  assert.ok(board[0].implied_value_usd !== board[board.length - 1].implied_value_usd, 'all rows share one implied value');
});

test('the watchlist is fully covered', () => {
  const board = buildBoard(snapshot);
  const slugs = new Set(board.map((r) => r.slug));
  for (const slug of snapshot.watchlist) assert.ok(slugs.has(slug), `missing watchlist slug ${slug}`);
});

test('the funnel conserves every protocol', () => {
  const board = buildBoard(snapshot);
  const funnel = buildFunnel(snapshot, board);
  const cal = calibrate(snapshot);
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

test('calibration is bounded and beats the prior on rank correlation', () => {
  const cal = calibrate(snapshot);
  assert.ok(cal.n_live >= 100, `only ${cal.n_live} live protocols`);
  for (const [group, value] of Object.entries(cal.multiples)) {
    assert.ok(value >= 0.1 && value <= 0.45, `${group} multiple ${value} outside [0.10, 0.45]`);
  }
  assert.ok(cal.mdape > 0 && cal.mdape < 1, `MdAPE ${cal.mdape}`);
  assert.ok(cal.spearman > 0.3, `Spearman ${cal.spearman}`);
  assert.ok(cal.spearman >= cal.old_spearman, `calibrated Spearman ${cal.spearman} below prior ${cal.old_spearman}`);
});

test('six groups hit the calibration clamp, canonical bridge included', () => {
  const cal = calibrate(snapshot);
  const clamped = Object.entries(cal.multiples)
    .filter(([g, v]) => Math.abs(v - (0.7 * CATEGORY_MULTIPLES[g] + 0.3 * 0.45)) < 0.0005)
    .map(([g]) => g)
    .sort();
  assert.deepEqual(clamped, ['bridge', 'canonical bridge', 'collateral', 'derivative', 'prediction', 'risk curator']);
  assert.equal(cal.multiples['canonical bridge'], cal.multiples.bridge);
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
  const board = buildBoard(snapshot);
  for (const row of board) {
    assert.equal(row.launch_odds_12m, Math.round(row.launch_odds_12m * 1e4) / 1e4, `${row.slug} odds not rounded`);
  }
  const p = snapshot.protocols.find((x) => x.slug === 'symbiotic');
  assert.equal(farmCost(p, null, []).hold_days, 45);
  assert.equal(farmCost(p, 100, []).hold_days, 60);
  assert.equal(farmCost(p, 886, []).hold_days, 30);
});

test('farm cost agrees with the farm steps it prices', () => {
  const board = buildBoard(snapshot);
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
    // Odd rows: small TVL, strong multiple (risk curator 0.38 prior).
    // Even rows: bigger TVL, weak multiple (liquid staking 0.20 prior).
    const strong = i % 2 === 1;
    protocols.push({
      slug: `syn-${i}`, name: `Syn ${i}`,
      category: strong ? 'Risk Curators' : 'Liquid Staking',
      chains: ['Ethereum'], tvl_usd: strong ? 10_000_000 + i * 1000 : 12_000_000 + i * 1000,
      change_7d: 0, mcap_usd: null, listed_at: '2026-01-01', gecko_id: null, symbol: null,
    });
  }
  const snap = { as_of: '2026-11-14', source: 'synthetic', floor_usd: 50_000_000, protocols, watchlist: [] };
  const board = buildBoard(snap, MODEL, undefined, [0.228, 4.668]);
  assert.equal(board.length, 260, `board has ${board.length} rows, not the 260 cap`);
  // The smallest strong row outranks every weak row on implied value, so it
  // must survive the cap; the biggest weak row must not.
  assert.ok(board.some((r) => r.slug === 'syn-1'), 'small strong row dropped by the cap');
  assert.ok(!board.some((r) => r.slug === 'syn-0'), 'big weak row outranked a stronger small one');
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
