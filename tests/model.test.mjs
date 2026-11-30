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
  buildBoard,
  buildFunnel,
  calibrate,
  calibrateMultiples,
  calibrationSample,
  impliedValueWith,
  isPreToken,
  isRankable,
  parseSnapshot,
} from '../lib/model.ts';

const snapshot = parseSnapshot(readFileSync('../token-radar-01-kit/input/snapshot.json', 'utf8'));

// The README formula, reimplemented independently in this test from the
// spec, not by calling the model's own helpers: if the code drifts from
// the documented formula, this test fails.
function readmeImplied(p, table) {
  const asOf = new Date(snapshot.as_of + 'T00:00:00Z');
  const listed = p.listed_at ? new Date(p.listed_at + 'T00:00:00Z') : null;
  const age = listed === null ? null : Math.max(0, Math.floor((asOf - listed) / 86400000));
  const raw = typeof p.change_7d === 'number' ? p.change_7d : 0;
  const growth = Math.min(60, Math.max(-60, raw));
  const growthMult = raw > 100 ? 1.15 : 1 + (growth / 100) * 0.5;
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
    if ((p.category || '').toLowerCase().includes(g) && g.length > bestLen) {
      mult = table[g];
      bestLen = g.length;
    }
  }
  return Math.max(1, Math.round(p.tvl_usd * mult * growthMult * maturity * chains * decline));
}

test('every board row reproduces exactly from the README formula', () => {
  const table = calibrateMultiples(calibrationSample(snapshot));
  const board = buildBoard(snapshot, MODEL, table);
  for (const row of board) {
    const p = snapshot.protocols.find((x) => x.slug === row.slug);
    assert.equal(row.implied_value_usd, readmeImplied(p, table), row.slug);
    // The model's own function agrees with the independent reimplementation.
    assert.equal(row.implied_value_usd, impliedValueWith(p, snapshot.as_of, MODEL, table).implied, row.slug);
  }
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
  assert.equal(funnel.pre_token, funnel.board + funnel.pre_cex_excluded + funnel.pre_versioned_excluded + funnel.above_floor_outside_watchlist);
  assert.equal(funnel.pre_rankable, funnel.board + funnel.above_floor_outside_watchlist);
  assert.equal(funnel.watchlist, snapshot.watchlist.length);
  assert.equal(funnel.board, board.length);
  const pre = snapshot.protocols.filter(isPreToken);
  assert.equal(pre.filter(isRankable).length, funnel.pre_rankable);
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
