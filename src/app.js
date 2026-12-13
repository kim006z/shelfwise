/* Shelfwise — the interface.
 *
 * The page is a static file that reads three JSON files and the engine in
 * src/engine.js. There is no server, no build step and no network call after
 * the first load, so the live site is the same thing a judge can clone and
 * open. Everything that is slow (the 113-day replay, forty thousand model
 * refits) is precomputed by tools/benchmark.py into data/benchmark.json; what
 * happens in the browser is the part that must be interactive: tomorrow's
 * order, the scenarios that change it, and the rescue decision for each batch.
 */
(function () {
  'use strict';

  var S = window.Shelfwise;
  var LEVELS = [0.90, 0.95, 0.97];
  var ASSET_VERSION = '20261214i';   // bump with the asset query string in index.html

  var state = {
    view: 'today',
    store: 'store-a',
    levelIndex: 1,
    promo: false,
    rain: false,
    data: null,      // {skuList, history}
    bench: null,
    plan: null
  };

  var $ = function (sel) { return document.querySelector(sel); };
  var el = function (tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  /* ------------------------------------------------------------ formatting */

  function kg(value) {
    if (value === null || value === undefined) return '—';
    if (value >= 100) return Math.round(value).toLocaleString('en-US') + ' kg';
    if (value >= 10) return value.toFixed(1) + ' kg';
    return value.toFixed(2).replace(/0$/, '') + ' kg';
  }
  function pct(value, digits) {
    if (value === null || value === undefined) return '—';
    return (value * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }
  function won(value) {
    if (value === null || value === undefined) return '—';
    return '₩' + Math.round(value).toLocaleString('en-US');
  }
  function dateLabel(iso) {
    var d = new Date(iso + 'T00:00:00');
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  }
  function addDays(iso, n) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  /* ------------------------------------------------------------ data load */

  function load() {
    return Promise.all([
      fetch('data/skus.json?v=' + ASSET_VERSION).then(function (r) { return r.json(); }),
      fetch('data/history.json?v=' + ASSET_VERSION).then(function (r) { return r.json(); }),
      fetch('data/benchmark.json?v=' + ASSET_VERSION).then(function (r) { return r.json(); })
    ]).then(function (parts) {
      state.data = { skus: parts[0].skus, history: parts[1] };
      state.bench = parts[2];
      var params = new URLSearchParams(location.search);
      if (params.get('store')) state.store = params.get('store');
      if (params.get('view')) state.view = params.get('view');
      if (params.get('level') !== null) {
        var idx = LEVELS.indexOf(parseFloat(params.get('level')));
        if (idx >= 0) state.levelIndex = idx;
      }
      if (params.get('promo') === '1') state.promo = true;
      if (params.get('rain') === '1') state.rain = true;

      var select = $('#store-select');
      state.data.history.stores.forEach(function (store) {
        var opt = el('option', null, store.name + ' · ' + store.type);
        opt.value = store.id;
        select.appendChild(opt);
      });
      select.value = state.store;
      $('#level-range').value = String(state.levelIndex);
      $('#promo-toggle').checked = state.promo;
      $('#rain-toggle').checked = state.rain;

      select.addEventListener('change', function () {
        state.store = select.value;
        state.plan = null;
        render();
      });
      $('#level-range').addEventListener('input', function (e) {
        state.levelIndex = parseInt(e.target.value, 10);
        render();
      });
      $('#promo-toggle').addEventListener('change', function (e) {
        state.promo = e.target.checked;
        state.plan = null;
        render();
      });
      $('#rain-toggle').addEventListener('change', function (e) {
        state.rain = e.target.checked;
        state.plan = null;
        render();
      });
      Array.prototype.forEach.call(document.querySelectorAll('nav.tabs button'), function (btn) {
        btn.addEventListener('click', function () {
          state.view = btn.dataset.view;
          render();
        });
      });
      $('#print-manifest').addEventListener('click', function () {
        $('#manifest').hidden = false;
        window.print();
      });
      $('#drawer').addEventListener('click', function (e) {
        if (e.target.id === 'drawer' || e.target.classList.contains('close')) $('#drawer').hidden = true;
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') $('#drawer').hidden = true;
      });

      $('#footer-build').textContent = 'data ' + state.data.history.startDate + ' → ' + state.data.history.days[state.data.history.days.length - 1].date
        + ' · replay windows ' + state.bench.headline.days + ' days';
      render();
    }).catch(function (err) {
      document.querySelector('main').innerHTML =
        '<p class="lede">The data files did not load.</p><p class="sub">' + String(err) +
        ' — if you opened this file directly, serve the folder instead: <code>python3 -m http.server</code>.</p>';
    });
  }

  /* --------------------------------------------------------------- helpers */

  function storeSkus() {
    return state.data.skus.filter(function (s) { return s.store === state.store; });
  }
  function storeRow() {
    var id = state.store;
    return state.data.history.stores.filter(function (s) { return s.id === id; })[0];
  }
  function levelKey() { return LEVELS[state.levelIndex].toFixed(2); }
  function benchStore() {
    return state.bench.levels[levelKey()].stores.filter(function (s) { return s.id === state.store; })[0];
  }
  function benchSku(skuId) {
    var rows = benchStore().skus;
    for (var i = 0; i < rows.length; i++) if (rows[i].id === skuId) return rows[i];
    return null;
  }

  /** Weather rows plus a tomorrow row, with the scenario switches applied. */
  function weatherWithTomorrow() {
    var days = state.data.history.days.slice();
    var last = days[days.length - 1];
    var tomorrow = {
      date: addDays(last.date, 1),
      tempC: last.tempC + (state.rain ? -2.5 : 0),
      rainMm: state.rain ? 6 : 0,
      promo: state.promo
    };
    days.push(tomorrow);
    return days;
  }

  function currentPlan() {
    if (state.plan) return state.plan;
    var weather = weatherWithTomorrow();
    var day = weather.length - 1;
    var skus = storeSkus();
    var history = {}, onHand = {};
    skus.forEach(function (sku) {
      history[sku.id] = state.data.history.demand[sku.id];
      var row = benchSku(sku.id);
      onHand[sku.id] = row ? row.remaining : 0;
    });
    state.plan = S.planDay({ day: day, skus: skus, history: history, weather: weather, onHand: onHand });
    return state.plan;
  }

  /* ------------------------------------------------------------- rendering */

  function render() {
    Array.prototype.forEach.call(document.querySelectorAll('nav.tabs button'), function (btn) {
      btn.setAttribute('aria-selected', btn.dataset.view === state.view ? 'true' : 'false');
    });
    ['today', 'rescue', 'backtest', 'method'].forEach(function (view) {
      $('#view-' + view).hidden = view !== state.view;
    });
    $('#level-value').textContent = Math.round(LEVELS[state.levelIndex] * 100) + '%';

    if (state.view === 'today') renderToday();
    if (state.view === 'rescue') renderRescue();
    if (state.view === 'backtest') renderBacktest();
    if (state.view === 'method') renderMethod();
  }

  function statCard(kind, label, value, detail) {
    var card = el('div', 'card stat' + (kind ? ' ' + kind : ''));
    card.appendChild(el('div', 'k', label));
    card.appendChild(el('div', 'v', value));
    if (detail) card.appendChild(el('div', 'd', detail));
    return card;
  }

  /* ----------------------------------------------------------------- TODAY */

  function renderToday() {
    var plan = currentPlan();
    var stats = $('#today-stats');
    stats.innerHTML = '';

    var cost = plan.totals.cost;
    var expectedWaste = plan.totals.expectedWasteKg;
    var atRisk = plan.orders.filter(function (o) { return o.qty > 0; }).length;
    var baselineRow = benchStore().totals;

    stats.appendChild(statCard('', 'Order value', won(cost), atRisk + ' products · ' + plan.orders.length + ' on the sheet'));
    stats.appendChild(statCard('good', 'Binned · Shelfwise', kg(baselineRow.binnedSmart),
      'last ' + state.bench.headline.days + ' days, this shop'));
    stats.appendChild(statCard('', 'Binned · usual ordering', kg(baselineRow.binnedBase),
      (baselineRow.cutPct * 100).toFixed(1) + '% more food thrown away'));
    stats.appendChild(statCard('', 'Availability', pct(baselineRow.fillSmart),
      'planned at ' + Math.round(LEVELS[state.levelIndex] * 100) + '% service level'));

    $('#plan-date').textContent = 'Planning ' + dateLabel(plan.date) +
      (plan.weather ? ' · ' + (plan.weather.tempC).toFixed(1) + ' °C' + (plan.weather.rainMm ? ', wet' : '') : '');

    var today = state.data.history.days[state.data.history.days.length - 1];
    $('#today-lede').textContent = "Tomorrow at " + storeRow().name + ' — ' + dateLabel(plan.date) + ', ' +
      (plan.weather ? plan.weather.tempC.toFixed(1) + ' °C' : '') + (plan.weather && plan.weather.rainMm > 0 ? ', raining' : '') +
      (state.promo ? ', promotion running' : '') + '.';
    $('#today-sub').textContent = 'Last week the same weekday sold ' +
      Math.round(meanOf(lastWeekSameWeekday())) + ' units of the busiest line. ' +
      'The forecast below is what this shop should order tomorrow, and why.';

    var methods = {};
    plan.orders.forEach(function (o) { methods[o.method] = (methods[o.method] || 0) + 1; });
    $('#method-chips').textContent = Object.keys(methods).map(function (k) {
      return methods[k] + '× ' + k;
    }).join(' · ');

    var tbody = $('#order-table tbody');
    tbody.innerHTML = '';
    plan.orders.slice().sort(function (a, b) { return b.qty * b.sku.cost - a.qty * a.sku.cost; }).forEach(function (order) {
      var tr = el('tr');
      tr.addEventListener('click', function () { openDrawer(order.sku.id); });
      var name = el('td');
      var wrap = el('div', 'name');
      wrap.appendChild(el('b', null, order.sku.name));
      wrap.appendChild(el('span', null, order.sku.id + ' · ' + order.sku.category + ' · ' + order.sku.shelfLifeDays + 'd'));
      name.appendChild(wrap);
      tr.appendChild(name);

      var forecastCell = el('td', 'num', order.forecast.toFixed(1));
      tr.appendChild(forecastCell);
      var methodCell = el('td');
      methodCell.appendChild(el('span', 'chip' + (order.method === 'poisson-glm' ? ' green' : ''), shortMethod(order.method)));
      tr.appendChild(methodCell);
      tr.appendChild(el('td', 'num', String(order.onHand)));
      tr.appendChild(el('td', 'num', String(order.qty)));
      tr.appendChild(el('td', 'num', kg(order.expectedWasteKg)));
      tr.appendChild(el('td', 'num', pct(order.fillRate, 0)));
      var why = el('td');
      why.appendChild(el('span', 'reason', order.reasons.length ? order.reasons.join(' · ') : 'weekday and shelf-life pattern only'));
      tr.appendChild(why);
      tbody.appendChild(tr);
    });

    var tfoot = $('#order-table tfoot');
    tfoot.innerHTML = '';
    var totalRow = el('tr', 'total');
    totalRow.appendChild(el('td', null, 'Total'));
    totalRow.appendChild(el('td'));
    totalRow.appendChild(el('td'));
    totalRow.appendChild(el('td'));
    totalRow.appendChild(el('td', 'num', won(plan.totals.cost)));
    totalRow.appendChild(el('td', 'num', kg(plan.totals.expectedWasteKg)));
    totalRow.appendChild(el('td'));
    totalRow.appendChild(el('td', 'reason', 'expected waste if this plan is followed'));
    tfoot.appendChild(totalRow);
  }

  function shortMethod(method) {
    if (method === 'poisson-glm') return 'weather + promo';
    if (method === 'holt-winters') return 'holt-winters';
    if (method === 'seasonal-naive') return 'last week';
    if (method === 'croston' || method === 'croston-lumpy') return 'croston';
    return method;
  }

  function lastWeekSameWeekday() {
    var series = state.data.history.demand[storeSkus()[0].id];
    return series.slice(-14, -7);
  }
  function meanOf(list) { return S.mean(list); }

  /* ---------------------------------------------------------------- RESCUE */

  function rescueItems() {
    // Tonight's shelf, projected from tomorrow's plan: what arrives in the
    // morning minus what the forecast says will sell, plus what is already on
    // the shelf. A batch only enters the queue if it will not clear.
    var plan = currentPlan();
    var items = [];
    plan.orders.forEach(function (order) {
      var sku = order.sku;
      if (sku.shelfLifeDays > 3) return;
      var morning = order.onHand + order.qty;
      var leftover = Math.max(0, Math.round(morning - order.forecast));
      if (leftover < 1) return;
      var row = benchSku(sku.id);
      var dailyRate = row ? row.demand / Math.max(1, state.bench.headline.days) : order.forecast;
      var hoursLeft = 6;
      var daysLeft = Math.max(0, sku.shelfLifeDays - 1);
      var eveningRate = Math.max(0.03, (dailyRate / 13) * 0.55);
      var lambda = eveningRate * (hoursLeft + daysLeft * 8);
      var odds = S.sellThrough(leftover, lambda);
      var ladder = S.markdownLadder({
        units: leftover, hoursLeft: hoursLeft, hoursToExpiry: Math.max(4, daysLeft * 12 + hoursLeft),
        price: sku.price, demandPerHour: eveningRate
      });
      var atRisk = Math.max(1, Math.round(odds.expectedLeftover));
      var verdict = S.donationCheck({
        sku: sku,
        batch: { units: atRisk, daysLeft: daysLeft, tempC: sku.storage === 'chilled' ? 4 : 20, sealed: true },
        centre: { capacityKg: 40, collectsAt: 18 },
        kg: atRisk * sku.unitKg
      });
      items.push({
        sku: sku, units: leftover, kg: leftover * sku.unitKg, ladder: ladder, verdict: verdict,
        odds: odds, residual: atRisk, daysLeft: daysLeft
      });
    });
    return items.sort(function (a, b) { return (a.odds.pSellOut - b.odds.pSellOut); });
  }

  function renderRescue() {
    var items = rescueItems();
    var totalKg = items.reduce(function (a, i) { return a + i.kg; }, 0);
    var recoverable = items.reduce(function (a, i) { return a + i.ladder.revenue; }, 0);
    var donateKg = items.reduce(function (a, i) { return a + (i.verdict.eligible && i.residual > 0 ? i.verdict.kg : 0); }, 0);
    var atRiskUnits = items.reduce(function (a, i) { return a + i.residual; }, 0);

    var stats = $('#rescue-stats');
    stats.innerHTML = '';
    stats.appendChild(statCard('warn', 'At risk tonight', kg(totalKg),
      items.length + ' batches · ' + atRiskUnits + ' units expected to be left over'));
    stats.appendChild(statCard('good', 'Recoverable through markdown', won(recoverable), 'at the ladder prices below'));
    stats.appendChild(statCard('', 'Eligible for the food bank', kg(donateKg),
      donateKg >= 0.4 ? Math.floor(donateKg / 0.4) + ' meals' : 'cold chain or shelf life says no'));

    var list = $('#rescue-list');
    list.innerHTML = '';
    items.slice(0, 12).forEach(function (item) {
      var card = el('div', 'card rescue-card');
      var left = el('div');
      var head = el('div');
      head.style.cssText = 'display:flex;align-items:baseline;gap:10px;flex-wrap:wrap';
      var h4 = el('h4', null, item.sku.name);
      head.appendChild(h4);
      head.appendChild(el('span', 'chip' + (item.daysLeft >= 1 ? ' amber' : ' red'),
        item.daysLeft >= 1 ? item.daysLeft + (item.daysLeft === 1 ? ' day left' : ' days left') : 'last hours'));
      head.appendChild(el('span', 'chip' + (item.odds.pSellOut > 0.6 ? ' green' : (item.odds.pSellOut > 0.3 ? ' amber' : ' red')),
        Math.round(item.odds.pSellOut * 100) + '% sell-through'));
      head.appendChild(el('span', 'chip', item.units + ' units · ' + kg(item.kg)));
      left.appendChild(head);
      left.appendChild(el('p', 'reason', 'projected at 18:00 · ' + item.sku.id + ' · ' + item.sku.category +
        ' · cost ' + won(item.sku.cost) + ' · shelf price ' + won(item.sku.price)));

      var ladder = el('div', 'ladder');
      item.ladder.steps.forEach(function (step, i) {
        var s = el('div', 'step');
        s.appendChild(el('b', null, won(step.price)));
        s.appendChild(el('span', null, '-' + Math.round(step.discount * 100) + '% · ~' + step.expectedUnits + ' units'));
        ladder.appendChild(s);
      });
      if (!item.ladder.steps.length) ladder.appendChild(el('span', 'reason', 'no time left for a markdown'));
      left.appendChild(ladder);

      var right = el('div');
      var verdict = el('div', 'verdict' + (item.verdict.eligible ? '' : ' no'));
      var headline;
      if (item.odds.pSellOut > 0.6) headline = 'On track — ' + Math.round(item.odds.pSellOut * 100) + '% chance it clears at full price';
      else if (item.residual < 1) headline = 'Thin risk — ' + item.odds.expectedLeftover.toFixed(1) + ' units expected over';
      else if (item.verdict.eligible) headline = 'Food bank: yes, ' + kg(item.verdict.kg) + ' tonight';
      else headline = 'Food bank: no, markdown only';
      verdict.appendChild(el('b', null, headline));
      if (item.odds.pSellOut <= 0.6 && item.residual >= 1 && !item.verdict.eligible) {
        var ul = el('ul');
        item.verdict.reasons.slice(0, 3).forEach(function (r) { ul.appendChild(el('li', null, r)); });
        verdict.appendChild(ul);
      } else if (item.odds.pSellOut <= 0.6 && item.residual >= 1) {
        verdict.appendChild(el('p', 'reason', Math.round(item.residual) + ' units can go on tonight’s collection.'));
      }
      right.appendChild(verdict);
      var fill = el('p', 'reason', 'Expected leftover ' + item.odds.expectedLeftover.toFixed(1) + ' units · ' +
        'markdown recovers ' + pct(item.ladder.recoveryRate, 0) + ' of full price.');
      right.appendChild(fill);

      card.appendChild(left);
      card.appendChild(right);
      list.appendChild(card);
    });

    var manifestBody = $('#manifest-table tbody');
    manifestBody.innerHTML = '';
    items.filter(function (i) { return i.verdict.eligible && i.residual > 0; }).forEach(function (i) {
      var tr = el('tr');
      tr.appendChild(el('td', null, i.sku.name + ' (' + i.sku.id + ')'));
      tr.appendChild(el('td', 'num', String(i.residual)));
      tr.appendChild(el('td', 'num', kg(i.verdict.kg)));
      tr.appendChild(el('td', null, i.sku.storage));
      tr.appendChild(el('td', null, 'tomorrow, before 18:00'));
      manifestBody.appendChild(tr);
    });
  }

  function routeLabel(item) {
    return item.daysLeft >= 1 ? 'compost' : 'compost (nothing sellable left)';
  }

  /* -------------------------------------------------------------- BACKTEST */

  function renderBacktest() {
    var level = state.bench.levels[levelKey()];
    var store = benchStore();
    var t = store.totals;
    var stats = $('#backtest-stats');
    stats.innerHTML = '';
    stats.appendChild(statCard('good', 'Binned · Shelfwise', kg(t.binnedSmart),
      'over ' + level.window.days + ' days, ' + store.skus.length + ' products'));
    stats.appendChild(statCard('', 'Binned · usual ordering', kg(t.binnedBase),
      'calibrated to the same availability'));
    stats.appendChild(statCard('good', 'Difference', pct(t.cutPct, 1),
      'less food thrown away at ' + pct(t.fillSmart) + ' availability'));
    stats.appendChild(statCard('', 'Markdown revenue kept', won(t.markdownRevenue),
      kg(t.rescuedKg) + ' rescued, ' + kg(t.donatedKg) + ' donated'));

    $('#backtest-sub').textContent = 'Sixteen weeks at ' + store.name + ' (' + store.type + '), ' + store.skus.length +
      ' products, ' + Math.round(t.demand).toLocaleString('en-US') + ' units of demand. The baseline is tuned per SKU to reach ' +
      pct(t.fillBase) + ' availability; Shelfwise reached ' + pct(t.fillSmart) + '.';

    drawWasteChart(level.daily);

    var tbody = $('#sku-table tbody');
    tbody.innerHTML = '';
    store.skus.slice().sort(function (a, b) { return b.binnedBase - a.binnedBase; }).forEach(function (row) {
      var tr = el('tr');
      tr.addEventListener('click', function () { openDrawer(row.id); });
      var nameCell = el('td');
      var wrap = el('div', 'name');
      wrap.appendChild(el('b', null, row.name));
      wrap.appendChild(el('span', null, row.id + ' · ' + row.category));
      nameCell.appendChild(wrap);
      tr.appendChild(nameCell);
      tr.appendChild(el('td', null, row.shelfLifeDays + ' d'));
      tr.appendChild(el('td', 'num', Math.round(row.demand).toLocaleString('en-US')));
      tr.appendChild(el('td', 'num', kg(row.binnedBase)));
      var smartCell = el('td', 'num');
      smartCell.appendChild(el('span', 'chip' + (row.binnedSmart < row.binnedBase ? ' green' : (row.binnedSmart > row.binnedBase ? ' amber' : '')), kg(row.binnedSmart)));
      tr.appendChild(smartCell);
      tr.appendChild(el('td', 'num', row.rescuedKg ? kg(row.rescuedKg) : '—'));
      tr.appendChild(el('td', 'num', pct(row.fillSmart, 0)));
      tbody.appendChild(tr);
    });

    var frontier = $('#frontier');
    frontier.innerHTML = '';
    [0.90, 0.95, 0.97].forEach(function (lv, i) {
      var res = state.bench.levels[lv.toFixed(2)];
      var totals = res.totals;
      var card = el('div');
      card.appendChild(el('div', 'k', Math.round(lv * 100) + '% service level'));
      card.appendChild(el('div', 'v', kg(totals.binnedSmart) + ' binned'));
      card.appendChild(el('div', 'd', pct(totals.fillSmart) + ' availability · baseline ' + kg(totals.binnedBase) +
        ' (' + pct(totals.cutPct) + ' more)'));
      if (i === state.levelIndex) card.style.borderColor = 'var(--green)';
      frontier.appendChild(card);
    });
  }

  function drawWasteChart(daily) {
    var svg = $('#waste-chart');
    var W = 900, H = 240, padL = 44, padR = 8, padT = 12, padB = 26;
    var max = Math.max.apply(null, daily.map(function (d) { return Math.max(d.smart, d.base); })) * 1.12 || 1;
    var slot = (W - padL - padR) / daily.length;
    var barW = Math.max(2, slot * 0.36);
    var parts = [];
    parts.push('<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" stroke="#ddd6c7"/>');
    [0.5, 1].forEach(function (fraction) {
      var y = H - padB - (H - padT - padB) * fraction;
      parts.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="#ebe5d8"/>');
      parts.push('<text x="' + (padL - 6) + '" y="' + (y + 3) + '" text-anchor="end">' + (max * fraction).toFixed(1) + '</text>');
    });
    daily.forEach(function (d, i) {
      var x = padL + i * slot;
      var hSmart = (d.smart / max) * (H - padT - padB);
      var hBase = (d.base / max) * (H - padT - padB);
      parts.push('<rect x="' + (x + slot * 0.1) + '" y="' + (H - padB - hBase) + '" width="' + barW + '" height="' + Math.max(0, hBase) + '" fill="#c9a06a" rx="1"/>');
      parts.push('<rect x="' + (x + slot * 0.1 + barW) + '" y="' + (H - padB - hSmart) + '" width="' + barW + '" height="' + Math.max(0, hSmart) + '" fill="#1f6b4a" rx="1"/>');
      if (i % 7 === 0) {
        var anchor = (i > daily.length - 8) ? ' text-anchor="end"' : '';
        parts.push('<text x="' + (x + slot * 0.1) + '" y="' + (H - padB + 14) + '"' + anchor + '>' + d.date.slice(5) + '</text>');
      }
    });
    parts.push('<text x="4" y="12">kg/day</text>');
    svg.innerHTML = parts.join('');
  }

  /* ---------------------------------------------------------------- METHOD */

  function renderMethod() {
    var h = state.bench.headline;
    $('#method-numbers').innerHTML = 'In the ' + h.days + '-day replay over ' + h.skus + ' products (' +
      h.demandUnits.toLocaleString('en-US') + ' units of demand), Shelfwise binned <b>' + kg(h.binnedSmartKg) +
      '</b> against <b>' + kg(h.binnedBaseKg) + '</b> for the calibrated baseline — <b>' + h.cutPct + '% less</b> — at ' +
      pct(h.fillSmart) + ' availability versus ' + pct(h.fillBase) + '. The rescue layer marked down ' +
      kg(h.rescuedKg - h.donatedKg) + ' and donated ' + kg(h.donatedKg) + ' (' + h.meals + ' meals), keeping ' +
      won(h.markdownRevenue) + ' of price on food that would otherwise have been thrown out. Avoiding and diverting that food keeps roughly ' +
      Math.round(h.co2eKg).toLocaleString('en-US') + ' kg CO₂e out of the air.';
  }

  /* ---------------------------------------------------------------- DRAWER */

  function openDrawer(skuId) {
    var sku = state.data.skus.filter(function (s) { return s.id === skuId; })[0];
    if (!sku) return;
    var series = state.data.history.demand[skuId];
    var weather = weatherWithTomorrow();
    var f = S.forecastSeries(series, 2, { weather: weather, dow0: 0 });
    var row = benchSku(skuId);
    var onHand = row ? row.remaining : 0;
    var plan = S.orderQuantity({ mu: f.values[0], sd: f.sd, sku: sku, onHand: onHand });
    var profile = S.weekdayFactors(series, 6);
    var names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

    var panel = $('#drawer-panel');
    panel.innerHTML = '';
    var close = el('button', 'close', 'Close');
    close.addEventListener('click', function () { $('#drawer').hidden = true; });
    panel.appendChild(close);
    panel.appendChild(el('h2', null, sku.name));
    panel.appendChild(el('p', 'reason', sku.id + ' · ' + sku.category + ' · ' + sku.shelfLifeDays +
      '-day shelf life · ' + kg(sku.unitKg) + ' per unit · cost ' + won(sku.cost) + ' · price ' + won(sku.price)));

    var kv = el('dl', 'kv');
    [['Forecast tomorrow', f.values[0].toFixed(1) + ' units'],
     ['Model', f.method + ' (validation WAPE ' + pct(f.validationWape) + ')'],
     ['Demand class', f.classification.kind + ' (ADI ' + f.classification.adi + ', CV² ' + f.classification.cv2 + ')'],
     ['Spread (σ)', f.sd.toFixed(2)],
     ['On the shelf now', onHand.toFixed(0) + ' units'],
     ['Order', plan.qty + ' units'],
     ['Expected waste', kg(plan.expectedWasteKg)],
     ['Expected fill', pct(plan.fillRate)],
     ['Carry-over kept', pct(plan.carry, 0) + ' of an unsold unit survives']].forEach(function (pair) {
      kv.appendChild(el('dt', null, pair[0]));
      kv.appendChild(el('dd', null, pair[1]));
    });
    panel.appendChild(kv);

    panel.appendChild(el('h3', null, 'Last 28 days and the next two'));
    panel.appendChild(sparkline(series.slice(-28), f.values));
    panel.appendChild(el('h3', null, 'Weekday profile learned from this SKU'));
    panel.appendChild(weekdayBars(profile, names));
    $('#drawer').hidden = false;
  }

  function sparkline(history, forecast) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 500 120');
    svg.setAttribute('class', 'chart');
    var all = history.concat(forecast);
    var max = Math.max.apply(null, all) * 1.15 || 1;
    var stepX = 500 / (all.length - 1);
    var points = all.map(function (v, i) {
      return (i * stepX).toFixed(1) + ',' + (110 - (v / max) * 96).toFixed(1);
    });
    var path = points.slice(0, history.length).join(' ');
    var future = points.slice(history.length - 1).join(' ');
    svg.innerHTML =
      '<polyline points="' + path + '" fill="none" stroke="#8b8577" stroke-width="1.6"/>' +
      '<polyline points="' + future + '" fill="none" stroke="#1f6b4a" stroke-width="2" stroke-dasharray="4 3"/>' +
      '<line x1="0" y1="110" x2="500" y2="110" stroke="#ddd6c7"/>';
    return svg;
  }

  function weekdayBars(factors, names) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 500 110');
    svg.setAttribute('class', 'chart');
    var max = Math.max.apply(null, factors) * 1.15;
    var parts = [];
    factors.forEach(function (f, i) {
      var h = (f / max) * 78;
      var x = 14 + i * 68;
      parts.push('<rect x="' + x + '" y="' + (88 - h) + '" width="34" height="' + h + '" fill="' + (f >= 1 ? '#1f6b4a' : '#c9a06a') + '" rx="2"/>');
      parts.push('<text x="' + (x + 17) + '" y="102" text-anchor="middle">' + names[i] + '</text>');
      parts.push('<text x="' + (x + 17) + '" y="' + (82 - h) + '" text-anchor="middle">' + f.toFixed(2) + '</text>');
    });
    svg.innerHTML = parts.join('');
    return svg;
  }

  load();
})();
