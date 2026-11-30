# Token Launch Radar

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![Rank](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![Reward](https://make.fun/badge/token-radar-01/ochinchin-ochinpo/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

A token launch radar: it ranks pre-token protocols by an implied value and
shows a reader how to farm each one. Built for the
[make.fun token-radar-01 bounty](https://make.fun/bounty/token-radar-01).

## What it does

`main.ts` reads the sealed snapshot at `/input/snapshot.json`, scores every
pre-token protocol with the radar-2 model, and writes:

- `/output/board.json` — 226 ranked rows (40 watchlist + 186 early rows
  below the $50M floor), each with an implied value and a farm plan
- `/output/data.js` + `/output/dashboard/` — a static, no-network dashboard:
  sortable board, search, category filter, watchlist-only scope, a detail
  view per protocol with its model breakdown and farm plan, and a live-token
  view set aside with market caps
- `/output/screenshots/` — board, detail and filtered views
- `/output/dossier.json` — the judge's dossier, built from the dashboard
  and screenshots

## The model (radar-2)

Implied value follows only from the snapshot's own figures, never from a
hand-written list of names:

```
implied = round(tvl_usd x category_multiple
  x (1 + clamp(change_7d, -60, 60) / 100 x 0.5)
  x maturity(age) x chain_bonus x decline)
```

- **Category multiple:** 0.16 for bridges up to 0.38 for risk curators and
  capital allocators, 0.25 default. Capital-allocation protocols turn TVL
  into a token claim more directly than a bridge or a staking wrapper.
- **Growth:** capped at +60% (the snapshot holds a 4448% seven-day spike,
  which must not outrank the board) and floored at -60%; a fall past -30%
  takes an extra 0.90 penalty.
- **Maturity:** 0.65 for protocols under 90 days, rising to 0.90 by a year
  and 1.00 after three years; unknown age counts as 365 days.
- **Chains:** 1.04 for two chains, 1.08 for three or more, 0.95 for none.
- **Farm plans:** seven steps per protocol, with cost and time, derived
  from the protocol's own category, chains, TVL and age — a curator's
  vault is farmed differently from a bridge or a lending market.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22.18+ required, standard library only, no network at run time.

## License

MIT — see `LICENSE`.
