# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar: it ranks pre-token protocols by an implied value and
shows a reader how to farm each one. Built for the
[make.fun token-radar-01 bounty](https://make.fun/bounty/token-radar-01).

## What it does

`main.ts` reads the sealed snapshot at `/input/snapshot.json`, scores every
pre-token protocol with the radar-6 model, and writes:

- `/output/board.json` — 225 ranked rows (40 watchlist + 185 early rows
  below the $50M floor), each with an implied value, a 50% range, a
  12-month launch odds, an expected value and a farm plan with structured
  costs
- `/output/data.js` + `/output/dashboard/` — a static, no-network dashboard:
  sortable board (by implied value, expected value or effective multiple), search, category and
  chain filters, watchlist-only scope, filtered JSON export, a detail view
  per protocol with an effective-multiple waterfall and farm plan, and a live-token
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
exactly from the README formula, implied value must rise with TVL while
the multiple falls with size, launch odds must be continuous, the 50%
interval must cover about half the leave-one-out live sample, the log fit
must match the independent Python verification, the watchlist path
must refuse non-rankable slugs, the build must be deterministic, ranks
must be sequential, and the funnel must conserve every protocol.

## The model (radar-6)

Implied value estimates the circulating market cap a token would carry at
launch. It follows only from the snapshot's own figures, never from a
hand-written list of names. Every constant lives in `MODEL`
(`lib/model.ts`); the dashboard reads that same object, so a reader can
check the arithmetic row by row.

```
implied = max(1, round(exp(alpha + beta x ln(tvl_usd) + gamma_group)))
alpha = 8.415, beta = 0.447
effective_multiple = implied / tvl_usd
reference_multiple_100m = exp(alpha + (beta - 1) x ln(100,000,000) + gamma_group)
size_adjustment = (tvl_usd / 100,000,000)^(beta - 1)
expected = max(1, round(implied x launch_odds_12m(age)))
50% range = [max(1, round(implied x 0.222)), max(1, round(implied x 3.129))],
  widened x0.87 / x1.33 when the age was imputed
```

- **The fit:** a log-space power law, `ln(mcap) = alpha + beta x ln(tvl) +
  gamma_group`, fitted by L1 (least absolute deviations, by iteratively
  reweighted least squares, 25 rounds) on 118 live-token protocols in
  this snapshot, with an L2 penalty of 4 on the group intercepts only —
  the intercept and the slope are unpenalised, so the intercept absorbs
  the protocol-weighted mean and the fit stays centred (sample median log
  residual +0.019, median actual/predicted 1.027). The fitted intercepts,
  with live-protocol counts: canonical bridge +0.500 (n=8), bridge +0.296
  (n=10), other +0.250 (n=9), ungrouped +0.195 (n=26), RWA +0.174 (n=9),
  DEX +0.021 (n=11), yield −0.403 (n=13), lending −0.488 (n=17),
  staking-family −0.544 (n=15). No intercept hits the ±1.2 guardrail.
  A category maps to a group by whole-phrase match (plural allowed),
  never by bare substring.
- **Domain pooling:** staking, liquid staking and restaking merge into one
  staking family, CDP merges into lending, groups with fewer than 5 live
  protocols in the training fold pool into "other", and the 26 protocols
  matching no group get their own "ungrouped" bucket — never a flat
  default. The rule runs inside each training fold, so a test protocol's
  group never leaks into its own assignment. Pooling by raw category
  instead (a hard n<5 merge into one bucket) tested significantly worse
  in paired validation (+0.033 log-MAE, z=+2.61); splitting Basis Trading
  out of the ungrouped bucket tested no better (+0.005, z=+0.52).
- **Out-of-sample validation:** repeated stratified 5-fold
  cross-validation over 50 fixed seeds (metrics pooled over folds within
  a seed, then averaged; Spearman is the mean per-fold value, not the
  pooled out-of-fold value), plus leave-one-out as the deterministic
  check. The main metric is the median multiplicative error,
  exp(median|ln(actual/predicted)|); MdAPE is kept only as a legacy
  number, because it is asymmetric (a 10x underestimate scores 0.90, a
  10x overestimate scores 9.00).

  | Model | MdAPE | Spearman | Factor error | log-MAE | Q50 |
  |---|---|---|---|---|---|
  | radar-6, repeated CV (50 seeds) | 0.837 | 0.458 ± 0.035 | 3.531 | 1.506 | 1.019 |
  | radar-6, leave-one-out | 0.817 | 0.448 | 3.423 | 1.497 | 1.027 |
  | D0 baseline, repeated CV (no groups) | 0.851 | 0.349 | 3.373 | 1.561 | 1.141 |
  | radar-5 (old model), repeated CV | 0.893 | 0.404 | 4.602 | 1.741 | 1.036 |

  The radar-5 row is the independent Python replication of the same 50
  repeated splits (its Spearman is pooled per seed, where radar-6 and D0
  report the mean per-fold value); the other rows are the shipped
  TypeScript numbers. The group intercepts earn their keep on log error
  (paired delta vs D0 −0.048 log units) and ranking, though the gain is
  small at n=118; D0 wins the factor error alone, because the median
  absolute log error is the noisier of the two. The error is large in absolute terms: this
  model ranks candidates, it does not forecast prices — that is why every
  row carries a range instead of a single pretending number.
- **50% range:** the interquartile range of the leave-one-out
  actual/predicted market-cap ratios, [x0.222, x3.129], so half the live
  sample lands inside it. It is 14.1x wide, down from 20.8x in radar-5
  (comparing leave-one-out intervals).
  It is wide because live market-cap/TVL ratios spread over orders of
  magnitude: over three orders of magnitude of TVL the multiple falls
  about 9.7x, so a flat multiple would miss by about 3.1x at each end.
  When the age was imputed the range is widened x0.87 / x1.33.
- **Effective multiple:** the multiple at the protocol's own TVL, split
  at a $100M anchor: effective = reference x (TVL/$100M)^(beta−1). At
  beta 0.447, every 10x of TVL multiplies the multiple by 0.28x, so a
  $1B protocol is priced at roughly a quarter of the multiple a $100M
  protocol in the same group gets. The board table carries the column and
  sorts by it.
- **Deleted multipliers:** radar-5 scored with four hand-built
  multipliers — growth (capped at +30%), maturity (age curve), chain
  diversity and a decline ramp. Each was tested as a fitted covariate
  inside the log model on paired repeated cross-validation, and each made
  out-of-sample log error worse or flat: growth +0.033 (z=+1.91),
  maturity +0.016 (z=+4.43), chain −0.006 (z=−0.44), decline +0.062
  (z=+1.26), all four together +0.016 (z=+1.29). They were deleted
  rather than kept as decoration. Seven-day growth is still shown in the
  dashboard and still triggers farm risk steps, but it no longer moves
  the score; age now moves only the launch odds and the interval width,
  not the implied value.
- **Launch odds:** the chance of a launch in the next 12 months from age
  alone, linearly interpolated between 0 days: 0.13, 90 days: 0.15, six
  months: 0.22, a year: 0.30, 18 months: 0.43, two years: 0.42, three
  years: 0.02 and flat after, and 0.23 when age is unknown. The points
  follow the snapshot's own empirical 12-month hazard (round 3): the
  hazard rises with age to ~0.43 at 540–730 days, then collapses to ~0
  after three years — the old curve peaked at one year (0.65) and was
  ~2x too high at most ages. The 0.02 tail is a floor inside the
  bootstrap 90% interval, not a point estimate, because the post-3y
  hazard is not identified from this snapshot. Unknown age is a
  TVL-mixture estimate (0.23); it is biased high, since the unknown-age
  group is only 21% pre-token and skews older than TVL suggests. The
  field is named launch_odds_12m for board compatibility, but the value
  is a probability, not odds: expected value multiplies the implied
  value by it directly. Survival is not launch intent. Because the odds
  are interpolated, one day never halves the expected value. The board
  still ranks by implied value; expected value is the second dimension,
  and the dashboard can sort by it — sorting by expected value may
  reorder rows, which is by design.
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
model cannot see usage or intent, only TVL, group and age.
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
