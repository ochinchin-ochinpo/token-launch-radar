# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar: it ranks pre-token protocols by an implied value and
shows a reader how to farm each one. Built for the
[make.fun token-radar-01 bounty](https://make.fun/bounty/token-radar-01).

## What it does

`main.ts` reads the sealed snapshot at `/input/snapshot.json`, scores every
pre-token protocol with the radar-4 model, and writes:

- `/output/board.json` — 225 ranked rows (40 watchlist + 185 early rows
  below the $50M floor), each with an implied value, a 50% range, a
  12-month launch odds, an expected value and a farm plan with structured
  costs
- `/output/data.js` + `/output/dashboard/` — a static, no-network dashboard:
  sortable board (by implied value or expected value), search, category and
  chain filters, watchlist-only scope, filtered JSON export, a detail view
  per protocol with a multiplier waterfall and farm plan, and a live-token
  view with the model's calibration panel
- `/output/screenshots/` — board, detail and filtered views
- `/output/dossier.json` — the judge's dossier, built from the dashboard
  and screenshots by the vendored make.fun library (`vendor/makefun-board.ts`,
  `buildDossier`): schema `makefun/dossier/v1`, `cover` 0 (the first
  screenshot by name), `images` (the screenshots), and `text` (a
  `## Dashboard` block listing the dashboard files, then a `## Source`
  block with every dashboard source file in full, capped at 65,536 bytes)

Tests: `node --test tests/model.test.mjs` (Node 22.18+ built-in, zero
dependencies). They lock the formula below: every board row must reproduce
exactly from the README formula, growth must be monotone (a bigger 7-day
jump never scores lower), launch odds must be continuous, the 50% interval
must cover about half the out-of-sample live sample, the watchlist path
must refuse non-rankable slugs, the build must be deterministic, ranks
must be sequential, and the funnel must conserve every protocol.

## The model (radar-5)

Implied value estimates the circulating market cap a token would carry at
launch. It follows only from the snapshot's own figures, never from a
hand-written list of names. Every constant lives in `MODEL`
(`lib/model.ts`); the dashboard reads that same object, so a reader can
check the arithmetic row by row.

```
implied = max(1, round(tvl_usd x category_multiple x growth_mult
  x maturity(age) x chain_bonus x decline))
growth_mult = 1 + clamp(change_7d, -60, 30) / 100 x 0.5
decline = 1.00 at -30%, ramping linearly to 0.90 at -60%
expected = max(1, round(implied x launch_odds_12m(age)))
50% range = [max(1, round(implied x 0.228)), max(1, round(implied x 4.668))],
  widened x0.87 / x1.33 when the age was imputed
```

- **Category multiple, calibrated:** the table below is the judgment prior
  blended 70/30 with the live-sample calibration: per-group median
  market-cap/TVL over 118 live-token protocols in this snapshot, shrunk
  toward the global median 0.241 with weight 5/(n+5), clamped to
  [0.10, 0.45]. Six groups hit the 0.45 clamp before blending (risk
  curator, collateral, derivative, bridge, canonical bridge, prediction). Groups with no
  live sample keep the prior. Calibrated: risk curator 0.401, capital
  allocator 0.319, RWA 0.331, lending 0.272, CDP 0.288, collateral 0.359,
  yield 0.272, leveraged farming 0.265, DEX 0.247, perpetual 0.22 (prior,
  no sample), derivative 0.289, liquid staking 0.174, staking 0.192,
  restaking 0.184, bridge 0.247, canonical bridge 0.247 (same as bridge),
  insurance 0.26 (prior, no sample), prediction 0.303, stablecoin 0.258,
  default 0.25. The judgment prior, for independent re-derivation: risk
  curator 0.38, capital allocator 0.38, RWA 0.36, lending 0.32, CDP 0.32,
  collateral 0.32, yield 0.30, leveraged farming 0.28, DEX 0.22,
  perpetual 0.22, derivative 0.22, liquid staking 0.20, staking 0.20,
  restaking 0.20, bridge 0.16, canonical bridge 0.16, insurance 0.26,
  prediction 0.24, stablecoin 0.28, default 0.25. A category maps to a
  group by whole-phrase match (plural allowed), never by bare substring.
- **Out-of-sample validation:** 5-fold, folds by slug order, multiples
  refitted on four folds only. Median absolute percentage error 0.900
  and Spearman rank correlation 0.406 (judgment prior alone: 0.903 /
  0.377). The calibration improves the ranking only slightly over the
  prior. The error is large in absolute terms: this model ranks
  candidates, it does not forecast prices — that is why every row carries
  a range instead of a single pretending number.
- **50% range:** the interquartile range of the out-of-sample
  actual/predicted market-cap ratios, [x0.228, x4.668], so half the live
  sample lands inside it. It is wide because live market-cap/TVL ratios
  spread over orders of magnitude. When the age was imputed the range is
  widened x0.87 / x1.33.
- **Growth:** capped at +30%, so the highest growth multiplier is 1.15
  and a triple-digit spike gets that same 1.15, never less. The snapshot
  holds a 4448% seven-day spike, which must not outrank the board — but
  the discount is monotone: growth is clamped, not cut, so growing more
  never values less. An unreported `change_7d` is treated as 0.
- **Decline:** linear, not a cliff — no penalty at -30%, growing linearly
  to 0.90 at -60%.
- **Maturity:** 0.65 for protocols under 90 days, rising linearly to 0.90
  by a year and 1.00 after three years; an unknown age is discounted to
  0.75 and flagged `age_imputed`, never rewarded with a year's maturity.
- **Launch odds:** the chance of a launch in the next 12 months from age
  alone, linearly interpolated between 0 days: 0.20, 90 days: 0.45, a
  year: 0.65, two years: 0.45, three years: 0.25, and 0.35 when age is
  unknown. Survival is not launch intent: odds rise from 0.20 at birth to
  0.65 at one year, then fall to 0.25 by three years. Because the odds are interpolated, one day never
  halves the expected value. The board still ranks by implied value;
  expected value is the second dimension, and the dashboard can sort by
  it — sorting by expected value may reorder rows, which is by design.
- **Chains:** 1.04 for two chains, 1.08 for three or more, 1.00 for one,
  0.95 for none.
- **Farm plans:** seven base steps per protocol, with cost and time,
  derived from the protocol's own category, chains, TVL and age — a
  curator's vault is farmed differently from a bridge or a lending
  market. Each row also carries structured costs
  (`recommended_capital_usd`, `estimated_gas_usd`,
  `estimated_total_gas_usd`, `hold_days`, `effort_minutes`). Capital is $250 at $5B+ TVL, $150 at $1B+, $100 at
  $100M+, $50 below, and at least $200 for mainnet-only protocols, where
  gas eats small positions. Hold is 60 days under 180 days old, 45 days
  under a year or when the age is unknown, 30 days otherwise. Gas per interaction is $12
  mainnet-only, $1 all-Solana, $5 with no chain, $3 otherwise, and every
  gas figure in the steps comes from that one estimate. The total gas
  across a plan is two fixed transactions plus one a week of the hold.
  Effort is the steps' own times added up, including risk steps (a weekly
  step counts once per whole week of the hold). Up to three extra risk
  steps (7–10 total) come before the deposit step and trigger from the protocol's own record: unknown age
  (check the audit and multisig first), a 7-day fall past 20% (start with
  half the capital), a 7-day jump past 100% (mercenary capital, check
  retention), age under 90 days (keep the first position small), and
  mainnet-only deployment (about $12 of gas per interaction, farm only
  with at least $200).

## Sample funnel

| Step | Count |
|---|---|
| Protocols in the snapshot | 758 |
| Pre-token (no mcap, no CoinGecko id, no symbol) | 342 |
| With a token | 416 |
| Pre-token, exchanges excluded (category CEX, case-insensitive) | −42 |
| Pre-token, versioned pools excluded | −12 |
| Rankable pre-token | 288 |
| Board rows (40 watchlist + 185 early below the floor) | 225 |
| Rankable above the floor, outside the watchlist scope | 63 |
| Rankable below the floor, not on the board (early-rows cap) | 0 |

A versioned pool is a name ending in a release marker after a space or a
camelCase boundary (`V3`, `v2`, `1.5`, e.g. `Uniswap V3`,
`CommunityV3`); a name that merely ends in a lowercase letter and a digit
(`Rev2`) is not one. The board ranks every watchlist slug that is rankable;
a watchlist slug that has a token, is an exchange, or is a versioned pool
is skipped and counted, never labelled pre-token. Early rows are capped
at 260 (`EARLY_ROWS`); this snapshot has 185 rankable below the floor,
so the cap does not bite. The cap applies after scoring by implied value,
not by raw TVL.

The calibration learns from 118 live-token protocols: of the 402
non-exchange protocols that already trade, 269 report no market cap, 14
report zero or a negative one, and 1 is a versioned pool (Aave V2).

The 63 above-floor protocols outside the watchlist are a known limitation:
most are wrapped, bridged or custodial representations of assets that
already have a token (WBTC, Binance staked ETH, Coinbase Bridge), and a
few arguable candidates sit in the same group. The largest groups are
Liquid Staking (18), Bridge (15) and Canonical Bridge (8); the largest by
TVL are WBTC, Binance staked ETH and Coinbase Bridge. The live-token view shows
the top 24 of 402 non-exchange protocols that already trade.

## Known limitations

No on-chain activity, revenue or team data is in the snapshot, so the
model cannot see usage or intent, only TVL, growth, age and chains.
Launch odds come from age alone. Farm plans are generic by category, not
audited per protocol.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
node --test tests/model.test.mjs
```

Node 22.18+ required, standard library only, no network at run time.

## License

MIT — see `LICENSE`.
