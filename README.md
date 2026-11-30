# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar: it ranks pre-token protocols by an implied value and
shows a reader how to farm each one. Built for the
[make.fun token-radar-01 bounty](https://make.fun/bounty/token-radar-01).

## What it does

`main.ts` reads the sealed snapshot at `/input/snapshot.json`, scores every
pre-token protocol with the radar-3 model, and writes:

- `/output/board.json` — 226 ranked rows (40 watchlist + 186 early rows
  below the $50M floor), each with an implied value, a 90% range, a
  12-month launch odds, an expected value and a farm plan with structured
  costs
- `/output/data.js` + `/output/dashboard/` — a static, no-network dashboard:
  sortable board (by implied value or expected value), search, category and
  chain filters, watchlist-only scope, filtered JSON export, a detail view
  per protocol with a multiplier waterfall and farm plan, and a live-token
  view with the model's calibration panel
- `/output/screenshots/` — board, detail and filtered views
- `/output/dossier.json` — the judge's dossier, built from the dashboard
  and screenshots

Tests: `node --test tests/model.test.mjs` (Node 22.18+ built-in, zero
dependencies). They lock the formula below: every board row must reproduce
exactly from the README formula, the build must be deterministic, ranks
must be sequential, and the funnel must conserve every protocol.

## The model (radar-3)

Implied value estimates the circulating market cap a token would carry at
launch. It follows only from the snapshot's own figures, never from a
hand-written list of names:

```
implied = round(tvl_usd x category_multiple x growth_mult
  x maturity(age) x chain_bonus x decline)
growth_mult = 1.15 if change_7d > 100,
  else 1 + clamp(change_7d, -60, 60) / 100 x 0.5
decline = 1.00 at -30%, ramping smoothly to 0.90 at -60%
expected = implied x launch_odds_12m(age)
90% range = [implied x 0.55, implied x 1.8], widened to [0.4, 2.4]
  when the age was imputed
```

- **Category multiple, calibrated:** the table below is the judgment prior
  blended 70/30 with the live-sample calibration: per-group median
  market-cap/TVL over 118 live-token protocols in this snapshot, shrunk
  toward the global median 0.241 with weight 5/(n+5), clamped to
  [0.10, 0.45]. Groups with no live sample keep the prior (perpetual
  0.22, insurance 0.26). Risk curator 0.401, capital allocator 0.319,
  RWA 0.331, lending 0.272, CDP 0.288, collateral 0.359, yield 0.272,
  leveraged farming 0.265, DEX 0.243, derivatives 0.289, liquid staking
  0.174, staking 0.192, restaking 0.184, bridge 0.247, prediction 0.303,
  stablecoin 0.258, default 0.25.
- **Out-of-sample validation:** 5-fold, folds by slug order, multiples
  refitted on four folds only. Median absolute percentage error 0.900
  and Spearman rank correlation 0.405 (judgment prior alone: 0.903 /
  0.376). The error is large in absolute terms: this model ranks
  candidates, it does not forecast prices — that is why every row carries
  a range instead of a single pretending number.
- **Growth:** capped at +60% (the snapshot holds a 4448% seven-day spike,
  which must not outrank the board); a triple-digit jump is discounted to
  a 1.15 multiplier as a likely listing artifact.
- **Decline:** smooth, not a cliff — no penalty at -30%, growing linearly
  to 0.90 at -60%.
- **Maturity:** 0.65 for protocols under 90 days, rising to 0.90 by a year
  and 1.00 after three years; an unknown age is discounted to 0.75 and
  flagged `age_imputed`, never rewarded with a year's maturity.
- **Launch odds:** the chance of a launch in the next 12 months from age
  alone — 0.25 under 90 days, 0.55 to a year, 0.65 to two years, 0.45 to
  three, 0.25 after, 0.35 when age is unknown. Survival is not launch
  intent: odds peak at one to two years and fall after three. The board
  still ranks by implied value; expected value is the second dimension,
  and the dashboard can sort by it.
- **Chains:** 1.04 for two chains, 1.08 for three or more, 0.95 for none.
- **Farm plans:** seven steps per protocol, with cost and time, derived
  from the protocol's own category, chains, TVL and age — a curator's
  vault is farmed differently from a bridge or a lending market. Each
  row also carries structured costs (`recommended_capital_usd`,
  `estimated_gas_usd`, `hold_days`, `effort_minutes`). Up to three extra
  risk steps trigger from the protocol's own record: unknown age (check
  the audit and multisig first), a 7-day fall past 20% (start with half
  the capital), a 7-day jump past 100% (mercenary capital, check
  retention), age under 90 days (keep the first position small), and
  mainnet-only deployment (about $12 of gas per interaction).

## Sample funnel

| Step | Count |
|---|---|
| Protocols in the snapshot | 758 |
| Pre-token (no mcap, no CoinGecko id, no symbol) | 342 |
| With a token | 416 |
| Pre-token, exchanges excluded | −42 |
| Pre-token, versioned pools excluded | −11 |
| Rankable pre-token | 289 |
| Board rows (40 watchlist + 186 early below the floor) | 226 |
| Rankable above the floor, outside the watchlist scope | 63 |

The 63 above-floor protocols outside the watchlist are a known limitation:
most are wrapped, bridged or custodial representations of assets that
already have a token (WBTC, Binance staked ETH, Coinbase Bridge), and a
few arguable candidates sit in the same group. The live-token view shows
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
