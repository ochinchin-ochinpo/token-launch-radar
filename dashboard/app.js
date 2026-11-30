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
  // radar-4: calibrated category multiple on TVL, growth capped at +30% (a triple-digit spike gets
  // the same 1.15 as +30%, never less), a linear decline ramp past -30%, a maturity curve on age with
  // unknown age discounted to 0.75, and a chain-diversity multiplier. Every constant comes from
  // DATA.model; nothing is hard-coded here.
  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function categoryGroup(category) {
    var c = (category || '').toLowerCase().trim();
    if (!c) return null;
    var best = null;
    var bestLen = -1;
    Object.keys(DATA.calibration.multiples).forEach(function (key) {
      var re = new RegExp('\\b' + escapeRegExp(key) + 's?\\b');
      if (re.test(c) && key.length > bestLen) { best = key; bestLen = key.length; }
    });
    return best;
  }
  function baseMultipleOf(row) {
    var group = categoryGroup(row.category);
    if (group === null) return 0.25;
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
  function intervalOf(implied, ageImputed, model) {
    var iv = DATA.calibration.interval_50 || [0.55, 1.8];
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
    if (p.chains.length === 2) return p.chains[0] + ' and ' + p.chains[1];
    return p.chains[0] + ', ' + p.chains[1] + ' and ' + p.chains[2];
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
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ', read the curator\'s allocation first, and keep the vault shares.';
    if (c.indexOf('rwa') >= 0) return 'Mint $' + capital + ' of the yield-bearing asset on ' + chain + ' through ' + name + ' and hold it; check whether it needs identity verification before you deposit.';
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ', borrow a small amount against it once, and keep both positions open.';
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
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'a deposit, a borrow, a repayment or a vote';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'a swap, a liquidity add or a fee claim';
    if (c.indexOf('bridge') >= 0) return 'a bridge or a swap on the destination chain';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'a stake, a restake or a reward claim';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'a small trade or a funding payment';
    if (c.indexOf('prediction') >= 0) return 'a market position or a settlement';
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
    steps.push.apply(steps, extra.slice(0, 3));
    return steps.map(stepText);
  }

  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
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
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'ev') { av = a.expected_value_usd; bv = b.expected_value_usd; }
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
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { state.category = select.value; writeHash(); render(); });
    var chainCounts = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainCounts[c] = (chainCounts[c] || 0) + 1; }); });
    var chains = Object.keys(chainCounts).sort(function (a, b) { return chainCounts[b] - chainCounts[a]; }).slice(0, 12);
    var chainSelect = el('select', { id: 'chain', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c + ' (' + chainCounts[c] + ')', selected: c === state.chain ? 'selected' : null }); })
    );
    chainSelect.addEventListener('change', function () { state.chain = chainSelect.value; render(); });
    var exportBtn = el('button', { class: 'button', type: 'button', text: 'Export filtered JSON', onclick: exportFiltered });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { state.tab = 'pre-token'; render(); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { state.tab = 'live'; render(); } });
    var watch = el('button', { type: 'button', 'aria-pressed': state.watchlistOnly ? 'true' : 'false', text: state.watchlistOnly ? 'Watchlist only: on' : 'Watchlist only', onclick: function () { state.watchlistOnly = !state.watchlistOnly; render(); } });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('label', { for: 'chain', text: 'Chain' }), chainSelect),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Scope' }), watch),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Export' }), exportBtn),
      el('span', { class: 'count', text: state.tab === 'pre-token' ? rows().length + ' rows shown' : DATA.live.length + ' live-token protocols' })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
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
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; writeHash(); render(); } })
      ));
    }
    var max = list.reduce(function (m, r) { return Math.max(m, r.implied_value_usd || 0); }, 1);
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
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('div', { class: 'name' },
            el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
            el('span', { class: 'sub', text: fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) })
          )
        )),
        el('td', { class: 'num', text: fmtUsd(r.expected_value_usd) }),
        el('td', null, el('span', { class: 'status', text: 'no token' }))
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
            el('th', { scope: 'col', text: 'Token' })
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
      el('p', { class: 'sub', text: 'The error is large in absolute terms: this model ranks candidates, it does not forecast prices. The 50% interval is the interquartile range of the out-of-sample actual/predicted ratios, so half the live sample lands inside it. The calibration improves the ranking only slightly over the judgment prior. The calibrated multiples are: ' + rows.map(function (x) { return x.k + ' ' + x.v; }).join(', ') + '.' })
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Token' }))),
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
        '50% range = implied x [' + (cal.interval_50 ? cal.interval_50[0] : 'n/a') + ', ' + (cal.interval_50 ? cal.interval_50[1] : 'n/a') + '], widened x' + m.interval_widen_low + ' / x' + m.interval_widen_high + ' when the age was imputed\n' +
        'expected = implied x launch_odds_12m(age)'
      ),
      el('p', { class: 'sub', text: 'Category multiples are calibrated on ' + (cal.n_live || 0) + ' live-token protocols in this snapshot: per-group median market-cap/TVL, shrunk toward the global median ' + (cal.global_median_mcap_tvl || 'n/a') + ' and blended 70% judgment / 30% calibrated, clamped to [' + m.calibration_min + ', ' + m.calibration_max + ']; five groups hit the 0.45 clamp. Five-fold out-of-sample validation gives a median error of ' + (cal.mdape === undefined ? 'n/a' : Math.round(cal.mdape * 100) + '%') + ' and Spearman ' + (cal.spearman === undefined ? 'n/a' : String(cal.spearman)) + ' (judgment prior alone: ' + (cal.old_mdape === undefined ? 'n/a' : Math.round(cal.old_mdape * 100) + '%') + ' / ' + String(cal.old_spearman) + '). The calibration improves the ranking only slightly over the prior. Growth is capped at +30% so one spike cannot outrank the board, and a triple-digit jump gets the same 1.15 as +30%: growth is monotone, never a cliff. Maturity rises from 0.65 under 90 days to 1.00 after three years; an unknown age is discounted to 0.75 and flagged. Launch odds are interpolated linearly, so one day never halves the expected value; they peak at 0.65 for one to two years and fall to 0.25 after three: survival is not launch intent. Chains add 1.04 for two and 1.08 for three or more. The 50% range is the interquartile range of the out-of-sample actual/predicted ratios. Farm plans are seven base steps plus up to three risk steps (unknown age, 7d fall over 20%, 7d jump over 100%, age under 90 days, mainnet-only gas); capital is $50/$100/$150/$250 by TVL, at least $200 for mainnet-only, hold 30/45/60 days by age, gas $12 mainnet-only, $1 all-Solana, $5 no chain, $3 otherwise, and the effort is the steps\' own times added up.' }),
      el('h3', { text: 'Sample funnel' }),
      el('p', { class: 'sub', text: 'Snapshot ' + (f.total || 0) + ' protocols: ' + (f.pre_token || 0) + ' pre-token and ' + (f.with_token || 0) + ' with a token. Pre-token minus ' + (f.pre_cex_excluded || 0) + ' exchanges and ' + (f.pre_versioned_excluded || 0) + ' versioned pools leaves ' + (f.pre_rankable || 0) + ' rankable. The board ranks ' + (f.board || 0) + ' of them: ' + (f.watchlist || 0) + ' watchlist (' + (f.watchlist_skipped_not_rankable || 0) + ' watchlist slugs skipped as not rankable) and ' + (f.early_below_floor || 0) + ' early below the floor, out of ' + (f.below_floor_rankable || 0) + ' rankable below the floor (' + (f.below_floor_dropped_by_cap || 0) + ' dropped by the early-rows cap). ' + (f.above_floor_outside_watchlist || 0) + ' rankable protocols above the floor sit outside the watchlist scope, most of them wrapped, bridged or custodial representations of assets that already have a token; that scope choice is a known limitation, and a few arguable candidates sit in it.' }),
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
      el('div', { class: 'waterfall' },
        [['Category', row.base_multiple / 0.45], ['Growth', row.growth_multiplier / 1.15], ['Maturity', row.maturity_multiplier], ['Chains', row.chain_multiplier / 1.08], ['Decline', row.decline_multiplier]].map(function (x) {
          return el('div', { class: 'mix-row' },
            el('span', { text: x[0] }),
            el('div', { class: 'bar mix-bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.round(x[1] * 100) + '%' })),
            el('span', { class: 'num', text: Math.round(x[1] * 100) + '%' })
          );
        })
      ),
      (function () {
        var recomputed = impliedOf(row, DATA.model);
        var odds = launchOddsOf(row.age_days, DATA.model);
        var iv = intervalOf(row.implied_value_usd, row.age_imputed, DATA.model);
        if (!isFinite(recomputed)) return el('p', { class: 'sub warn', text: 'Model ' + DATA.model_version + ': the page cannot recompute this row, because a figure is not finite.' });
        var checks = [];
        checks.push(recomputed === row.implied_value_usd ? 'implied matches board.json' : 'implied differs from the board: the data would be stale');
        checks.push(Math.abs(odds - row.launch_odds_12m) < 0.0005 ? 'launch odds match' : 'launch odds differ from the board');
        checks.push(iv[0] === row.implied_low_usd && iv[1] === row.implied_high_usd ? '50% range matches' : '50% range differs from the board');
        return el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the same function scores every protocol. The page recomputes this row as ' + fmtUsd(recomputed) + ', and ' + checks.join(', ') + '. This is an estimate, not a price.' });
      })(),
      (row.change_7d === null || row.age_days === null) ? el('p', { class: 'sub warn', text: 'Data note: ' + (row.change_7d === null ? 'seven-day growth is unreported, so the model assumes 0%. ' : '') + (row.age_days === null ? 'the listing date is unreported, so the model discounts maturity to 0.75 and widens the range.' : '') }) : null
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan' }),
      el('p', { class: 'sub', text: 'Capital $' + (row.farm_cost ? row.farm_cost.recommended_capital_usd : '?') + ', about $' + (row.farm_cost ? row.farm_cost.estimated_gas_usd : '?') + ' of gas per interaction, hold ' + (row.farm_cost ? row.farm_cost.hold_days : '?') + ' days, about ' + (row.farm_cost ? row.farm_cost.effort_minutes : '?') + ' minutes of effort.' }),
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

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(topStrip());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
    else shell.appendChild(calibrationPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
