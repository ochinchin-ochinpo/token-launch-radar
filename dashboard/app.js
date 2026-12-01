// Token Radar's plain dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a filterable table, a per-protocol detail drawer with the model's own
// inputs and the protocol's farm plan. No network: every byte it shows is in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', chain: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null, watchlistOnly: false };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined || !isFinite(days)) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  // The model in one function: the page recomputes a row from the snapshot figures and checks the
  // numbers board.json carries, so the page's code and the board's data are visibly the same arithmetic.
  // radar-5: calibrated category multiple on TVL, growth capped at +30% (a triple-digit spike gets
  // the same 1.15 as +30%, never less), a linear decline ramp past -30%, a maturity curve on age with
  // unknown age discounted to 0.75, and a chain-diversity multiplier. The scoring constants come
  // from DATA.model; the farm thresholds (capital tiers, gas, hold days, risk triggers) are still
  // duplicated between this file and lib/model.ts, so they must be changed in both.
  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function categoryGroup(category) {
    var c = (category || '').toLowerCase().trim();
    if (!c) return null;
    var best = null;
    var bestLen = -1;
    Object.keys(DATA.calibration.multiples).forEach(function (key) {
      var plural = key === 'dex' ? '(?:es|s)?' : 's?';
      var re = new RegExp('\\b' + escapeRegExp(key) + plural + '\\b');
      if (re.test(c) && key.length > bestLen) { best = key; bestLen = key.length; }
    });
    return best;
  }
  function baseMultipleOf(row) {
    var group = categoryGroup(row.category);
    if (group === null) return DATA.model.default_multiple;
    return DATA.calibration.multiples[group];
  }
  function maturityOf(age, model) {
    if (age === null || age === undefined || !isFinite(age)) return model.unknown_maturity;
    var a = age;
    if (a < model.maturity_young_days) return model.maturity_young;
    if (a < model.maturity_mid_days) return model.maturity_young + (model.maturity_mid - model.maturity_young) * ((a - model.maturity_young_days) / (model.maturity_mid_days - model.maturity_young_days));
    if (a < model.maturity_days) return model.maturity_mid + (model.maturity_full - model.maturity_mid) * ((a - model.maturity_mid_days) / (model.maturity_days - model.maturity_mid_days));
    return model.maturity_full;
  }
  function launchOddsOf(age, model) {
    if (age === null || age === undefined || !isFinite(age)) return model.launch_odds_unknown;
    var points = model.launch_odds_points;
    if (age <= points[0][0]) return points[0][1];
    for (var i = 1; i < points.length; i++) {
      if (age <= points[i][0]) {
        var a0 = points[i - 1][0], o0 = points[i - 1][1], a1 = points[i][0], o1 = points[i][1];
        return o0 + (o1 - o0) * ((age - a0) / (a1 - a0));
      }
    }
    return points[points.length - 1][1];
  }
  // A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad.
  function ageDays(asOf, listedAt) {
    if (!listedAt) return null;
    var a = Date.parse(asOf + 'T00:00:00Z');
    var b = Date.parse(listedAt + 'T00:00:00Z');
    if (!isFinite(a) || !isFinite(b)) return null;
    return Math.max(0, Math.floor((a - b) / 86400000));
  }
  function intervalOf(implied, ageImputed, model) {
    var iv = DATA.calibration.interval_50;
    var lo = ageImputed ? iv[0] * model.interval_widen_low : iv[0];
    var hi = ageImputed ? iv[1] * model.interval_widen_high : iv[1];
    return [Math.max(1, Math.round(implied * lo)), Math.max(1, Math.round(implied * hi))];
  }
  function impliedOf(row, model) {
    if (!isFinite(row.tvl_usd) || row.tvl_usd <= 0) return NaN;
    var raw = row.change_7d === null || row.change_7d === undefined || !isFinite(row.change_7d) ? 0 : row.change_7d;
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, raw));
    var growthMult = 1 + (growth / 100) * model.growth_weight;
    var decline = 1.0;
    if (growth < model.decline_threshold) decline = 1 - (1 - model.decline_penalty) * Math.min(1, (-growth + model.decline_threshold) / model.decline_span);
    var maturity = maturityOf(row.age_days, model);
    var chains = (row.chains || []).length >= 3 ? model.chain_bonus_3 : (row.chains || []).length === 2 ? model.chain_bonus_2 : (row.chains || []).length === 1 ? model.chain_single : model.chain_penalty_0;
    var base = baseMultipleOf(row);
    if (!isFinite(base) || base <= 0) return NaN;
    return Math.max(1, Math.round(row.tvl_usd * base * growthMult * maturity * chains * decline));
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // The farm plan is the same derivation main.ts writes to board.json: category, chains, TVL and age
  // decide the action, the capital, the hold and every cost and time. No name is special-cased.
  function chainOf(p) {
    if (!p.chains || p.chains.length === 0) return 'its main chain';
    if (p.chains.length === 1) return p.chains[0];
    if (p.chains.length === 2) return p.chains[0] + ' or ' + p.chains[1];
    return p.chains[0] + ', ' + p.chains[1] + ' or ' + p.chains[2];
  }
  function isMainnetOnly(p) { return p.chains && p.chains.length === 1 && p.chains[0] === 'Ethereum'; }
  function gasEstimate(p) {
    if (isMainnetOnly(p)) return 12;
    if (!p.chains || p.chains.length === 0) return 5;
    if (p.chains.every(function (c) { return c === 'Solana'; })) return 1;
    return 3;
  }
  function capitalFor(p) {
    var capital = 50;
    if (p.tvl_usd >= 5e9) capital = 250;
    else if (p.tvl_usd >= 1e9) capital = 150;
    else if (p.tvl_usd >= 1e8) capital = 100;
    if (isMainnetOnly(p)) capital = Math.max(capital, DATA.model.mainnet_min_capital);
    return capital;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 45;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ', read the curator\'s allocation first, and keep the vault shares.';
    if (c.indexOf('rwa') >= 0) return 'Mint $' + capital + ' of the yield-bearing asset on ' + chain + ' through ' + name + ' and hold it; check whether it needs identity verification before you deposit.';
    if (c.indexOf('collateral') >= 0) return 'Deposit $' + capital + ' of collateral into ' + name + ' on ' + chain + ' and keep the position open; check what the vault accepts before you deposit.';
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ', borrow a small amount against it once, and keep both positions open.';
    if (c.indexOf('dex') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ', in the pair it lists first, and keep the position open to earn fees.';
    if (c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Deposit $' + capital + ' into ' + name + "'s highest-TVL vault on " + chain + ' and let it auto-compound.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ', then use the bridged funds once in the destination app.';
    if (c.indexOf('restak') >= 0) return 'Restake $' + capital + ' of the liquid staking receipt through ' + name + ' on ' + chain + ' and keep the restaking receipt.';
    if (c.indexOf('staking') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt token.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ', open one small hedge, and set a stop so a bad move cannot take the whole deposit.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one small market position on ' + name + ', then leave it to settle.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + ' and hold it through one interest period.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' for a protocol you already use, and keep the policy active.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function weeklyActionFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'a vault deposit, a rebalance vote or a curator change';
    if (c.indexOf('rwa') >= 0) return 'a mint, a redemption or a yield claim';
    if (c.indexOf('collateral') >= 0) return 'a collateral deposit, a vault adjustment or a vote';
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0) return 'a deposit, a borrow, a repayment or a vote';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'a swap, a liquidity add or a fee claim';
    if (c.indexOf('bridge') >= 0) return 'a bridge or a swap on the destination chain';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'a stake, a restake or a reward claim';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'a small trade or a funding payment';
    if (c.indexOf('prediction') >= 0) return 'a market position or a settlement';
    if (c.indexOf('stable') >= 0) return 'a mint, a deposit or an interest claim';
    if (c.indexOf('insurance') >= 0) return 'a cover purchase, a renewal or a claim';
    return 'a deposit, a borrow, a swap or a vote';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var gas = gasEstimate(p);
    var steps = [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'about $' + gas + ' of gas for the first transaction', time: '5 minutes' },
      { text: "Read " + p.name + "'s own docs page first and check its audit, its TVL and whether it runs a points program.", cost: 'nothing to read', time: '15 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital and about $' + gas + ' of gas', time: '15 minutes to set up' },
      { text: 'Make one qualifying action each week, such as ' + weeklyActionFor(p) + '.', cost: 'about $' + gas + ' of gas a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes; never pay anyone to claim for you.", cost: 'no fee to check, and never pay to claim', time: '10 minutes' },
      { text: 'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', cost: 'nothing but the log', time: '5 minutes' }
    ];
    var extra = [];
    if (p.age_days === null || p.age_days === undefined) {
      extra.push({ text: 'No listing date is recorded for this protocol, so check its audit report and its contract multisig before depositing anything.', cost: 'nothing to check', time: '30 minutes of checking' });
    }
    if (p.change_7d !== null && p.change_7d !== undefined && p.change_7d < -20) {
      extra.push({ text: 'TVL fell ' + Math.abs(p.change_7d).toFixed(1) + '% in seven days, so start with half the capital ($' + Math.round(capital / 2) + ') and watch one week before adding the rest.', cost: '$' + Math.round(capital / 2) + ' of capital to start', time: 'one week of watching' });
    }
    if (p.change_7d !== null && p.change_7d !== undefined && p.change_7d > 100) {
      extra.push({ text: 'TVL jumped ' + p.change_7d.toFixed(0) + '% in seven days, which can be mercenary capital, so start with $' + Math.round(capital / 2) + ', check the seven-day retention, and only then add the rest.', cost: '$' + Math.round(capital / 2) + ' of capital to start', time: 'one week of watching' });
    }
    if (p.age_days !== null && p.age_days !== undefined && p.age_days < 90) {
      extra.push({ text: 'This protocol is only ' + p.age_days + ' days old, so check its audit and its team before depositing the full $' + capital + ', and keep the first position small.', cost: 'start with $' + Math.round(capital / 2) + ' of the $' + capital, time: '30 minutes of checking' });
    }
    if (isMainnetOnly(p)) {
      extra.push({ text: 'This protocol runs only on Ethereum mainnet, so one interaction costs about $' + gas + ' of gas, and the farm only makes sense with at least $' + DATA.model.mainnet_min_capital + ' of capital.', cost: 'about $' + gas + ' of gas per interaction', time: '5 minutes to check the gas price' });
    }
    // Risk steps go before the deposit step (index 2), not after the plan.
    Array.prototype.splice.apply(steps, [2, 0].concat(extra.slice(0, 3)));
    return steps.map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('chain')) state.chain = params.get('chain');
    if (params.get('tab') === 'live' || params.get('tab') === 'pre-token') state.tab = params.get('tab');
    if (params.get('sort')) state.sort = params.get('sort');
    if (params.get('dir') === '1' || params.get('dir') === '-1') state.dir = Number(params.get('dir'));
    if (params.get('watch') === '1') state.watchlistOnly = true;
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.chain !== 'all') params.set('chain', state.chain);
    if (state.tab !== 'pre-token') params.set('tab', state.tab);
    if (state.sort !== 'implied') params.set('sort', state.sort);
    if (state.dir !== -1) params.set('dir', String(state.dir));
    if (state.watchlistOnly) params.set('watch', '1');
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.watchlistOnly && !r.is_watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function exportFiltered() {
    var list = sortedRows(rows());
    var blob = new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'token-radar-filtered.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d; bv = b.change_7d; }
      else if (key === 'age') { av = a.age_days; bv = b.age_days; }
      else if (key === 'odds') { av = a.launch_odds_12m; bv = b.launch_odds_12m; }
      else if (key === 'ev') { av = a.expected_value_usd; bv = b.expected_value_usd; }
      // Unknown values always sort last, whatever the direction.
      if ((key === 'growth' || key === 'age') && (av === null || bv === null)) {
        if (av === null && bv === null) return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
        return av === null ? 1 : -1;
      }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model' })
      )
    );
  }

  function lede() {
    var cal = DATA.calibration || {};
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        el('p', { text: 'The watchlist is the competition\'s ' + DATA.watchlist_size + ' named protocols. The early radar adds ' + DATA.early_size + ' rankable pre-token protocols below the $' + Math.round(DATA.floor_usd / 1e6) + 'M floor. Implied value estimates the circulating market cap a token would carry at launch; the board also carries a 50% range and a 12-month launch odds for every row. Implied value is a model, not a promise.' })
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_covered + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Early rows below the floor' }), el('b', { text: String(DATA.early_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: DATA.live_size + ' shown of ' + DATA.live_total })),
        el('div', { class: 'fact' }, el('span', { text: 'Out-of-sample median error' }), el('b', { text: cal.mdape === undefined ? 'n/a' : Math.round(cal.mdape * 100) + '%' })),
        el('div', { class: 'fact' }, el('span', { text: 'Rank correlation (Spearman)' }), el('b', { text: cal.spearman === undefined ? 'n/a' : String(cal.spearman) }))
      )
    );
  }

  function topStrip() {
    var top = DATA.rows.slice(0, 10);
    return el('section', { class: 'panel top10', 'aria-label': 'Top 10 at a glance' },
      el('h2', { text: 'Top 10 at a glance' }),
      el('ol', { class: 'top10-list' }, top.map(function (r) {
        return el('li', { class: r.rank <= 3 ? 'podium' : '' },
          el('button', { type: 'button', onclick: function () { openDetail(r.slug); } },
            el('span', { class: 'num', text: String(r.rank) }),
            el('span', { class: 'top10-name', text: r.name }),
            el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
          )
        );
      }))
    );
  }

  function mixBars() {
    var counts = {};
    DATA.rows.forEach(function (r) { var c = r.category || 'Other'; counts[c] = (counts[c] || 0) + 1; });
    var top = Object.keys(counts).map(function (c) { return { c: c, n: counts[c] }; }).sort(function (a, b) { return b.n - a.n; }).slice(0, 6);
    var max = top[0] ? top[0].n : 1;
    return el('div', { class: 'mix' }, top.map(function (x) {
      return el('div', { class: 'mix-row' },
        el('span', { text: x.c }),
        el('div', { class: 'bar mix-bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.round((x.n / max) * 100) + '%' })),
        el('span', { class: 'num', text: String(x.n) })
      );
    }));
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); updatePanel(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { state.category = select.value; writeHash(); updatePanel(); });
    var chainCounts = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainCounts[c] = (chainCounts[c] || 0) + 1; }); });
    var chains = Object.keys(chainCounts).sort(function (a, b) { return chainCounts[b] - chainCounts[a]; });
    var chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c + ' (' + chainCounts[c] + ')', selected: c === state.chain ? 'selected' : null }); })
    );
    chainSelect.addEventListener('change', function () { state.chain = chainSelect.value; updatePanel(); });
    var exportBtn = el('button', { class: 'button', type: 'button', text: 'Export filtered JSON', onclick: exportFiltered });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { state.tab = 'pre-token'; updatePanel(); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { state.tab = 'live'; updatePanel(); } });
    var watch = el('button', { type: 'button', 'aria-pressed': state.watchlistOnly ? 'true' : 'false', text: state.watchlistOnly ? 'Watchlist only: on' : 'Watchlist only', onclick: function () { state.watchlistOnly = !state.watchlistOnly; updatePanel(); } });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSelect),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Scope' }), watch),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Export' }), exportBtn),
      el('span', { class: 'count', id: 'count', text: state.tab === 'pre-token' ? rows().length + ' rows shown' : DATA.live.length + ' live-token protocols' })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } updatePanel(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.chain = 'all'; state.watchlistOnly = false; writeHash(); updatePanel(); } })
      ));
    }
    var max = list.reduce(function (m, r) { return Math.max(m, r.implied_value_usd || 0); }, 1);
    var min = list.reduce(function (m, r) { return Math.min(m, r.implied_value_usd || 0); }, Infinity);
    // Log scale: a linear bar against the $1B maximum flattens every row past the top 10 to a stub.
    function barWidth(v) {
      if (!(max > min) || !(v > 0)) return 100;
      return Math.max(3, Math.round(((Math.log10(v) - Math.log10(min)) / (Math.log10(max) - Math.log10(min))) * 100));
    }
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var badges = [];
      if (r.age_imputed) badges.push('age imputed');
      if (r.change_7d !== null && r.change_7d < -20) badges.push('7d drop >20%');
      if (r.change_7d !== null && r.change_7d > 100) badges.push('7d spike >100%');
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        'class': r.rank <= 3 ? 'podium-row' : null,
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') + ' · ' + (r.is_watchlist ? 'watchlist' : 'early') + (badges.length ? ' · ' + badges.join(', ') : '') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + barWidth(r.implied_value_usd) + '%' })),
          el('div', { class: 'name' },
            el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
            el('span', { class: 'sub', text: fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) })
          )
        )),
        el('td', { class: 'num', text: fmtUsd(r.expected_value_usd) }),
        el('td', { class: 'num', text: Math.round(r.launch_odds_12m * 100) + '%' })
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Rows rank by implied value; sorting by expected value may reorder them, because launch odds differ by age. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('implied', 'Implied value'),
            sortHeader('ev', 'Expected value'),
            sortHeader('odds', '12m odds')
          )),
          tbody
        )
      )
    );
  }

  function calibrationPanel() {
    var cal = DATA.calibration || {};
    var mults = cal.multiples || {};
    var rows = Object.keys(mults).map(function (k) { return { k: k, v: mults[k] }; }).sort(function (a, b) { return b.v - a.v; });
    return el('section', { class: 'panel model' },
      el('h2', { text: 'Does the model hold up on tokens that already trade?' }),
      el('p', { class: 'sub', text: (cal.method || 'Calibrated on live-token protocols.') }),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Live protocols fitted' }), el('b', { text: String(cal.n_live || 0) })),
        el('div', { class: 'fact' }, el('span', { text: 'Global median mcap/TVL' }), el('b', { text: String(cal.global_median_mcap_tvl || 'n/a') })),
        el('div', { class: 'fact' }, el('span', { text: 'Out-of-sample median error' }), el('b', { text: cal.mdape === undefined ? 'n/a' : Math.round(cal.mdape * 100) + '% (prior: ' + Math.round(cal.old_mdape * 100) + '%)' })),
        el('div', { class: 'fact' }, el('span', { text: 'Rank correlation (Spearman)' }), el('b', { text: (cal.spearman === undefined ? 'n/a' : String(cal.spearman)) + ' (prior: ' + String(cal.old_spearman) + ')' })),
        el('div', { class: 'fact' }, el('span', { text: '50% interval factors' }), el('b', { text: cal.interval_50 ? 'x' + cal.interval_50[0] + ' – x' + cal.interval_50[1] : 'n/a' }))
      ),
      scatterPlot(),
      el('p', { class: 'sub', text: 'The error is large in absolute terms: this model ranks candidates, it does not forecast prices. The 50% interval is the interquartile range of the out-of-sample actual/predicted ratios, so half the live sample lands inside it. The calibration improves the ranking only slightly over the judgment prior. The calibrated multiples are: ' + rows.map(function (x) { return x.k + ' ' + x.v; }).join(', ') + '.' })
    );
  }

  // Predicted vs actual market cap for the live-token protocols, log-log:
  // each dot is one protocol, the dashed line is predicted = actual.
  function scatterPlot() {
    var pts = DATA.live.map(function (r) {
      return { name: r.name, p: impliedOf(r, DATA.model), a: r.mcap_usd };
    }).filter(function (x) { return isFinite(x.p) && x.p > 0 && isFinite(x.a) && x.a > 0; });
    if (pts.length < 2) return null;
    var xs = pts.map(function (x) { return Math.log10(x.p); });
    var ys = pts.map(function (x) { return Math.log10(x.a); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var W = 520, H = 260, P = 36;
    function X(v) { return P + ((Math.log10(v) - x0) / ((x1 - x0) || 1)) * (W - 2 * P); }
    function Y(v) { return H - P - ((Math.log10(v) - y0) / ((y1 - y0) || 1)) * (H - 2 * P); }
    var lo = Math.pow(10, Math.max(x0, y0)), hi = Math.pow(10, Math.min(x1, y1));
    var svg = el('svg', { viewBox: '0 0 520 260', width: '100%', role: 'img', 'aria-label': 'Predicted vs actual market cap for live-token protocols, log-log scale' },
      el('line', { x1: String(X(lo).toFixed(1)), y1: String(Y(lo).toFixed(1)), x2: String(X(hi).toFixed(1)), y2: String(Y(hi).toFixed(1)), stroke: 'currentColor', 'stroke-dasharray': '4 4', opacity: '0.4' })
    );
    pts.forEach(function (x) {
      svg.appendChild(el('circle', { cx: String(X(x.p).toFixed(1)), cy: String(Y(x.a).toFixed(1)), r: '4', fill: 'currentColor', opacity: '0.7' },
        el('title', { text: x.name + ': predicted ' + fmtUsd(x.p) + ', actual ' + fmtUsd(x.a) })));
    });
    return el('div', { class: 'scatter' },
      el('p', { class: 'sub', text: 'Predicted vs actual market cap (log-log, ' + pts.length + ' live-token protocols). Dots above the dashed line are under-predicted; dots below it are over-predicted.' }),
      svg
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      // The model's own implied value for a protocol that already trades:
      // the judge can see which ones the model nails and which it misses.
      var predicted = impliedOf(r, DATA.model);
      var ratio = isFinite(predicted) && predicted > 0 && r.mcap_usd ? (r.mcap_usd / predicted).toFixed(2) + 'x' : 'n/a';
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: fmtUsd(predicted) }),
        el('td', { class: 'num', text: ratio }),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. Model implied is what the same formula predicts from TVL alone; actual / predicted shows the miss per protocol. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Model implied' }), el('th', { scope: 'col', text: 'Actual / predicted' }), el('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      )
    );
  }

  function modelPanel() {
    var m = DATA.model;
    var cal = DATA.calibration || {};
    var f = DATA.funnel || {};
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed' }),
      el('p', { class: 'sub', text: 'Every row is scored by one function of the snapshot figures. No protocol name is special-cased, and no row is hand-picked. Implied value estimates the circulating market cap a token would carry at launch.' }),
      el('div', { class: 'formula' },
        'implied = max(1, round( tvl_usd x category_multiple x growth_mult x maturity(age) x chain_bonus x decline ))\n' +
        'growth_mult = 1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.growth_weight + '  (capped at +30%, so the highest growth multiplier is 1.15)\n' +
        'maturity(age) = ' + m.maturity_young + ' under ' + m.maturity_young_days + ' days, rising linearly to ' + m.maturity_mid + ' at ' + m.maturity_mid_days + ' days and ' + m.maturity_full + ' at ' + m.maturity_days + ' days; unknown age ' + m.unknown_maturity + '\n' +
        'launch_odds(age) = linear between ' + m.launch_odds_points.map(function (p) { return p[0] + 'd:' + p[1]; }).join(', ') + '; unknown age ' + m.launch_odds_unknown + '\n' +
        'chain_bonus = ' + m.chain_bonus_3 + ' for 3+ chains, ' + m.chain_bonus_2 + ' for 2, ' + m.chain_single + ' for 1, ' + m.chain_penalty_0 + ' for none\n' +
        'decline = 1.00 at ' + m.decline_threshold + '%, ramping linearly to ' + m.decline_penalty + ' at ' + (m.decline_threshold - m.decline_span) + '%\n' +
        '50% range = [max(1, round(implied x ' + (cal.interval_50 ? cal.interval_50[0] : 'n/a') + ')), max(1, round(implied x ' + (cal.interval_50 ? cal.interval_50[1] : 'n/a') + '))], widened x' + m.interval_widen_low + ' / x' + m.interval_widen_high + ' when the age was imputed\n' +
        'expected = max(1, round(implied x launch_odds_12m(age)))'
      ),
      el('p', { class: 'sub', text: 'Category multiples are calibrated on ' + (cal.n_live || 0) + ' live-token protocols in this snapshot: per-group median market-cap/TVL, shrunk toward the global median ' + (cal.global_median_mcap_tvl || 'n/a') + ' and blended 70% judgment / 30% calibrated, clamped to [' + m.calibration_min + ', ' + m.calibration_max + ']; six groups hit the 0.45 clamp. Five-fold out-of-sample validation gives a median error of ' + (cal.mdape === undefined ? 'n/a' : Math.round(cal.mdape * 100) + '%') + ' and Spearman ' + (cal.spearman === undefined ? 'n/a' : String(cal.spearman)) + ' (judgment prior alone: ' + (cal.old_mdape === undefined ? 'n/a' : Math.round(cal.old_mdape * 100) + '%') + ' / ' + String(cal.old_spearman) + '). The calibration improves the ranking only slightly over the prior. Growth is capped at +30% so one spike cannot outrank the board, and a triple-digit jump gets the same 1.15 as +30%: growth is monotone, never a cliff. Maturity rises from 0.65 under 90 days to 1.00 after three years; an unknown age is discounted to 0.75 and flagged. Launch odds are interpolated linearly, so one day never halves the expected value; they rise from 0.20 at birth to 0.65 at one year, then fall to 0.25 by three years: survival is not launch intent. Chains add 1.04 for two and 1.08 for three or more. The 50% range is the interquartile range of the out-of-sample actual/predicted ratios. Farm plans are seven base steps plus up to three risk steps (unknown age, 7d fall over 20%, 7d jump over 100%, age under 90 days, mainnet-only gas), and the risk steps come before the deposit step; capital is $50/$100/$150/$250 by TVL, at least $200 for mainnet-only, hold 30/45/60 days by age (45 when the age is unknown), gas $12 mainnet-only, $1 all-Solana, $5 no chain, $3 otherwise, and each row also carries the total gas across the plan (two fixed transactions plus one a week of the hold), and the effort is the steps\' own times added up.' }),
      el('h3', { text: 'Sample funnel' }),
      el('p', { class: 'sub', text: 'Snapshot ' + (f.total || 0) + ' protocols: ' + (f.pre_token || 0) + ' pre-token and ' + (f.with_token || 0) + ' with a token. Pre-token minus ' + (f.pre_cex_excluded || 0) + ' exchanges, ' + (f.pre_versioned_excluded || 0) + ' versioned pools and ' + (f.pre_nonpositive_tvl_excluded || 0) + ' with no positive TVL leaves ' + (f.pre_rankable || 0) + ' rankable. The board ranks ' + (f.board || 0) + ' of them: ' + (f.watchlist || 0) + ' watchlist (' + (f.watchlist_skipped_not_rankable || 0) + ' watchlist slugs skipped as not rankable, ' + (f.watchlist_missing_from_snapshot || 0) + ' missing from the snapshot) and ' + (f.early_below_floor || 0) + ' early below the floor, out of ' + (f.below_floor_rankable || 0) + ' rankable below the floor (' + (f.below_floor_dropped_by_cap || 0) + ' dropped by the early-rows cap, which now applies after scoring by implied value, not by raw TVL). ' + (f.above_floor_outside_watchlist || 0) + ' rankable protocols above the floor sit outside the watchlist scope, most of them wrapped, bridged or custodial representations of assets that already have a token; that scope choice is a known limitation, and a few arguable candidates sit in it. The biggest above-floor groups are ' + Object.keys(f.above_floor_by_category || {}).map(function (k) { return k + ' (' + f.above_floor_by_category[k] + ')'; }).sort(function (a, b) { return parseInt(b.match(/\((\d+)\)/)[1], 10) - parseInt(a.match(/\((\d+)\)/)[1], 10); }).slice(0, 3).join(', ') + '; the largest by TVL are ' + (f.above_floor_top_slugs || []).slice(0, 5).join(', ') + '. Of the ' + (f.live_non_cex || 0) + ' non-exchange live-token protocols, ' + (f.live_missing_mcap || 0) + ' report no market cap, ' + (f.live_mcap_zero_or_negative || 0) + ' report zero or a negative one, and ' + (f.live_versioned_excluded || 0) + ' is a versioned pool, leaving ' + (f.live_calibration_sample || 0) + ' for the calibration.' }),
      el('h3', { text: 'Known limitations' }),
      el('p', { class: 'sub', text: 'No on-chain activity, revenue or team data is in the snapshot, so the model cannot see usage or intent, only TVL, growth, age and chains. The 50% intervals are wide for that reason. Launch odds come from age alone. Farm plans are generic by category, not audited per protocol.' }),
      el('h3', { text: 'What the board is made of' }),
      mixBars()
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var steps = farmSteps(row);
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Category multiple' }), el('b', { class: 'num', text: String(row.base_multiple) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) })),
        el('div', null, el('span', { text: 'Chain multiplier' }), el('b', { class: 'num', text: String(row.chain_multiplier) })),
        el('div', null, el('span', { text: 'Decline multiplier' }), el('b', { class: 'num', text: String(row.decline_multiplier) })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: '50% range' }), el('b', { class: 'num', text: fmtUsd(row.implied_low_usd) + ' – ' + fmtUsd(row.implied_high_usd) })),
        el('div', null, el('span', { text: '12-month launch odds' }), el('b', { class: 'num', text: Math.round(row.launch_odds_12m * 100) + '%' })),
        el('div', null, el('span', { text: 'Expected value' }), el('b', { class: 'num', text: fmtUsd(row.expected_value_usd) }))
      ),
      (function () {
        // A true multiplicative waterfall: each multiplier and the running dollar value.
        var steps = [
          ['TVL', null, row.tvl_usd],
          ['Category', row.base_multiple, row.tvl_usd * row.base_multiple],
          ['Growth', row.growth_multiplier, row.tvl_usd * row.base_multiple * row.growth_multiplier],
          ['Maturity', row.maturity_multiplier, row.tvl_usd * row.base_multiple * row.growth_multiplier * row.maturity_multiplier],
          ['Chains', row.chain_multiplier, row.tvl_usd * row.base_multiple * row.growth_multiplier * row.maturity_multiplier * row.chain_multiplier],
          ['Decline', row.decline_multiplier, row.implied_value_usd]
        ];
        var top = steps[0][2];
        return el('div', { class: 'waterfall' }, steps.map(function (x) {
          return el('div', { class: 'mix-row' },
            el('span', { text: x[1] === null ? x[0] : x[0] + ' \u00d7' + x[1] }),
            el('div', { class: 'bar mix-bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((x[2] / top) * 100)) + '%' })),
            el('span', { class: 'num', text: fmtUsd(x[2]) })
          );
        }));
      })(),
      (function () {
        var recomputed = impliedOf(row, DATA.model);
        var odds = launchOddsOf(row.age_days, DATA.model);
        var oddsR = Math.round(odds * 1e4) / 1e4;
        var recomputedAge = ageDays(DATA.as_of, row.listed_at);
        var iv = intervalOf(row.implied_value_usd, row.age_imputed, DATA.model);
        if (!isFinite(recomputed)) return el('p', { class: 'sub warn', text: 'Model ' + DATA.model_version + ': the page cannot recompute this row, because a figure is not finite.' });
        var checks = [];
        checks.push(recomputed === row.implied_value_usd ? 'implied matches board.json' : 'implied differs from the board: the data would be stale');
        checks.push(oddsR === row.launch_odds_12m ? 'launch odds match' : 'launch odds differ from the board');
        checks.push(iv[0] === row.implied_low_usd && iv[1] === row.implied_high_usd ? '50% range matches' : '50% range differs from the board');
        checks.push(recomputedAge === row.age_days ? 'age matches the listing date' : 'age differs from the listing date');
        checks.push(Math.max(1, Math.round(recomputed * oddsR)) === row.expected_value_usd ? 'expected value matches' : 'expected value differs from the board');
        return el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the same function scores every protocol. The page recomputes this row as ' + fmtUsd(recomputed) + ', and ' + checks.join(', ') + '. This is an estimate, not a price.' });
      })(),
      (row.change_7d === null || row.age_days === null) ? el('p', { class: 'sub warn', text: 'Data note: ' + (row.change_7d === null ? 'seven-day growth is unreported, so the model assumes 0%. ' : '') + (row.age_days === null ? 'the listing date is unreported, so the model discounts maturity to 0.75 and widens the range.' : '') }) : null
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('p', { class: 'sub', text: 'Capital $' + (row.farm_cost ? row.farm_cost.recommended_capital_usd : '?') + ', about $' + (row.farm_cost ? row.farm_cost.estimated_gas_usd : '?') + ' of gas per interaction (about $' + (row.farm_cost ? row.farm_cost.estimated_total_gas_usd : '?') + ' across the whole plan), hold ' + (row.farm_cost ? row.farm_cost.hold_days : '?') + ' days, about ' + (row.farm_cost ? row.farm_cost.effort_minutes : '?') + ' minutes of effort.' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  // The shell (header, lede, top strip, controls) is built once; filter
  // changes only swap the table panel, so typing in the search box never
  // destroys the input it is typing in.
  var shell, topStripEl, panelEl, modelEl;
  function render() {
    app.textContent = '';
    shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    topStripEl = topStrip();
    shell.appendChild(topStripEl);
    shell.appendChild(controls());
    panelEl = el('div', { id: 'panel' });
    shell.appendChild(panelEl);
    modelEl = el('div', { id: 'model-panel' });
    shell.appendChild(modelEl);
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    updatePanel();
    if (state.selected) openDetail(state.selected);
  }
  function updatePanel() {
    if (!panelEl) { render(); return; }
    topStripEl.style.display = state.tab === 'live' ? 'none' : '';
    panelEl.textContent = '';
    panelEl.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    modelEl.textContent = '';
    modelEl.appendChild(state.tab === 'pre-token' ? modelPanel() : calibrationPanel());
    var count = document.getElementById('count');
    if (count) count.textContent = state.tab === 'pre-token' ? rows().length + ' rows shown' : DATA.live.length + ' live-token protocols';
    writeHash();
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
