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
    const re = new RegExp(`\\b${g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`);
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
  const points = [[0, 0.25], [90, 0.55], [365, 0.65], [730, 0.45], [1095, 0.25]];
  if (age <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (age <= points[i][0]) {
      const [a0, o0] = points[i - 1];
      const [a1, o1] = points[i];
      return o0 + (o1 - o0) * ((age - a0) / (a1 - a0));
    }
  }
  return points[points.length - 1][1];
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
      ? [cal.interval_50[0] * 0.7, cal.interval_50[1] * 1.4]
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
  assert.notEqual(boardIssue(board, snap), null, 'boardIssue should report the missing watchlist slug');
  assert.equal(boardIssue(buildBoard(snapshot), snapshot), null);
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
  const weeks = Math.max(1, Math.round(30 / 7));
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
  assert.equal(funnel.total, snapshot.protocols.length);
  assert.equal(funnel.pre_token + funnel.with_token, funnel.total);
  assert.equal(funnel.pre_token, funnel.pre_rankable + funnel.pre_cex_excluded + funnel.pre_versioned_excluded);
  assert.equal(funnel.pre_rankable, funnel.board + funnel.above_floor_outside_watchlist + funnel.below_floor_dropped_by_cap);
  assert.equal(funnel.below_floor_rankable, funnel.early_below_floor + funnel.below_floor_dropped_by_cap);
  assert.equal(funnel.watchlist, snapshot.watchlist.length);
  assert.equal(funnel.watchlist_skipped_not_rankable, 0);
  assert.equal(funnel.board, board.length);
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
