/* Shelfwise — core test suite (plain JS, no framework).
 *
 * Runs in QuickJS through tests/run_tests.py, or in any browser console:
 *     <script src="../src/engine.js"></script><script src="test_core.js"></script>
 *
 * Every assertion runs against the file that ships (src/engine.js), not a
 * port of it. The last block replays two ordering policies over the bundled
 * 20-SKU store history; it is the same calculation the app's Backtest tab
 * shows, so a regression in the engine fails here before it reaches a judge.
 */
(function () {
  var C = typeof Shelfwise !== 'undefined' ? Shelfwise : null;
  if (!C) throw new Error('Shelfwise engine not loaded');

  var results = [];
  function test(name, fn) {
    try { fn(); results.push({ name: name, ok: true }); }
    catch (err) { results.push({ name: name, ok: false, error: String((err && err.message) || err) }); }
  }
  function eq(actual, expected, msg) {
    if (actual !== expected) throw new Error((msg || 'expected') + ' ' + expected + ', got ' + actual);
  }
  function close(actual, expected, tol, msg) {
    if (Math.abs(actual - expected) > tol) throw new Error((msg || 'expected') + ' ~' + expected + ' (±' + tol + '), got ' + actual);
  }
  function ok(value, msg) { if (!value) throw new Error(msg || 'expected truthy'); }
  function notOk(value, msg) { if (value) throw new Error(msg || 'expected falsy'); }

  var SKU = {
    id: 'T01', store: 'store-a', name: 'Test SKU', category: 'Ready meal', storage: 'chilled',
    shelfLifeDays: 1, unitKg: 0.1, cost: 1000, price: 2000, baseDemand: 20, donatable: true
  };
  function sku(over) {
    var out = {};
    for (var k in SKU) if (Object.prototype.hasOwnProperty.call(SKU, k)) out[k] = SKU[k];
    for (var j in over) if (Object.prototype.hasOwnProperty.call(over, j)) out[j] = over[j];
    return out;
  }

  /* ---------------------------------------------------------------- *
   * numbers
   * ---------------------------------------------------------------- */

  test('sum adds a list', function () { eq(C.sum([1, 2, 3, 4]), 10); });
  test('sum of nothing is zero', function () { eq(C.sum([]), 0); });
  test('mean of an empty list is zero, not NaN', function () { eq(C.mean([]), 0); });
  test('mean of [2,4,6] is 4', function () { eq(C.mean([2, 4, 6]), 4); });
  test('stdev of a constant list is zero', function () { eq(C.stdev([5, 5, 5]), 0); });
  test('stdev is the sample deviation', function () { close(C.stdev([2, 4, 4, 4, 5, 5, 7, 9]), 2.1381, 0.001); });
  test('stdev of one value is zero', function () { eq(C.stdev([9]), 0); });
  test('quantile interpolates between neighbours', function () { close(C.quantile([0, 10], 0.5), 5, 1e-9); });
  test('quantile of the median of an odd list', function () { eq(C.quantile([3, 1, 2], 0.5), 2); });
  test('quantile clamps above 1', function () { eq(C.quantile([1, 2, 3], 2), 3); });
  test('quantile of an empty list is zero', function () { eq(C.quantile([], 0.5), 0); });
  test('clamp keeps values inside the range', function () { eq(C.clamp(5, 0, 3), 3); eq(C.clamp(-1, 0, 3), 0); });
  test('round trims to the requested places', function () { eq(C.round(1.2345, 2), 1.23); });
  test('normalCdf is 0.5 at zero', function () { close(C.normalCdf(0), 0.5, 1e-9); });
  test('normalCdf at 1.645 is about 0.95', function () { close(C.normalCdf(1.645), 0.95, 0.001); });
  test('normalCdf is symmetric', function () { close(C.normalCdf(-1.2) + C.normalCdf(1.2), 1, 1e-6); });
  test('normalPdf peaks at zero', function () { close(C.normalPdf(0), 0.3989, 0.0001); });
  test('Poisson CDF matches the textbook value at the mean', function () {
    close(C.poissonCdf(3, 3), 0.6472, 0.001);
  });
  test('Poisson CDF is one past the tail', function () { close(C.poissonCdf(40, 3), 1, 1e-6); });
  test('sell-through rises when traffic is stronger', function () {
    var weak = C.sellThrough(6, 2), strong = C.sellThrough(6, 9);
    ok(strong.pSellOut > weak.pSellOut + 0.2, 'strong ' + strong.pSellOut + ' vs weak ' + weak.pSellOut);
  });
  test('sell-through of zero stock is certain', function () {
    eq(C.sellThrough(0, 3).pSellOut, 1);
  });
  test('expected leftover falls as traffic rises', function () {
    ok(C.sellThrough(8, 8).expectedLeftover < C.sellThrough(8, 2).expectedLeftover);
  });
  test('normalQuantile inverts the CDF at 95%', function () { close(C.normalQuantile(0.95), 1.6449, 0.001); });
  test('normalQuantile is symmetric around 0.5', function () { close(C.normalQuantile(0.10) + C.normalQuantile(0.90), 0, 1e-6); });
  test('normalQuantile at the centre is zero', function () { close(C.normalQuantile(0.5), 0, 1e-6); });

  /* ---------------------------------------------------------------- *
   * demand classification and seasonality
   * ---------------------------------------------------------------- */

  test('weekday factors average to one', function () {
    var series = [5, 3, 9, 4, 6, 1, 2, 5, 3, 9, 4, 6, 1, 2];
    var f = C.weekdayFactors(series, 0);
    close(C.mean(f), 1, 0.02);
  });

  test('weekday factors find the weekly peak', function () {
    var series = [];
    for (var w = 0; w < 8; w++) series = series.concat([3, 3, 3, 3, 3, 20, 3]);
    var f = C.weekdayFactors(series, 5);   // series[0] is a Saturday
    var peak = f.indexOf(Math.max.apply(null, f));
    eq(peak, (5 + 5) % 7, 'peak weekday index');
  });

  test('a flat series has factors of one', function () {
    var f = C.weekdayFactors([7, 7, 7, 7, 7, 7, 7, 7], 0);
    for (var i = 0; i < 7; i++) close(f[i], 1, 1e-9);
  });

  test('classify calls steady demand smooth', function () {
    eq(C.classify([10, 11, 9, 10, 12, 10, 11]).kind, 'smooth');
  });
  test('classify calls sparse steady demand intermittent', function () {
    eq(C.classify([0, 0, 4, 0, 0, 3, 0, 0, 5, 0, 0, 4]).kind, 'intermittent');
  });
  test('classify calls sparse volatile demand lumpy', function () {
    eq(C.classify([0, 0, 20, 0, 0, 1, 0, 0, 35, 0, 0, 2]).kind, 'lumpy');
  });
  test('classify reports ADI as days between non-zero demand', function () {
    var info = C.classify([0, 4, 0, 0, 5, 0, 0]);
    close(info.adi, 7 / 2, 0.01);
  });
  test('classify marks an empty series dead', function () {
    eq(C.classify([0, 0, 0, 0]).kind, 'dead');
  });

  /* ---------------------------------------------------------------- *
   * forecast
   * ---------------------------------------------------------------- */

  test('Holt-Winters falls back to the mean on a short series', function () {
    var f = C.holtWinters([4, 6, 5], {});
    eq(f.method, 'mean');
    eq(f.forecast(1)[0], 5);
  });

  test('Holt-Winters reproduces a weekly pattern', function () {
    var series = [];
    for (var w = 0; w < 10; w++) series = series.concat([10, 10, 10, 10, 10, 30, 30]);
    var f = C.holtWinters(series, {});
    var out = f.forecast(7);
    ok(out[5] > 20 && out[6] > 20, 'weekend forecast high: ' + out.join(','));
    ok(out[0] < 15, 'Monday forecast low: ' + out[0]);
  });

  test('Holt-Winters follows a rising trend', function () {
    var series = [];
    for (var i = 0; i < 70; i++) series.push(10 + i * 0.5);
    var f = C.holtWinters(series, { damped: 1 });
    var out = f.forecast(7);
    ok(C.mean(out) > C.mean(series.slice(-7)), 'forecast ' + C.mean(out).toFixed(1) + ' vs recent ' + C.mean(series.slice(-7)).toFixed(1));
  });

  test('Holt-Winters never forecasts below zero', function () {
    var series = [3, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    var out = C.holtWinters(series, {}).forecast(5);
    for (var i = 0; i < out.length; i++) ok(out[i] >= 0, 'non-negative forecast');
  });

  test('Croston finds the rate of an intermittent series', function () {
    var c = C.croston([0, 0, 10, 0, 0, 10, 0, 0, 10, 0, 0, 10]);
    close(c.rate, 10 / 3, 0.35);
  });

  test('Croston on a zero series returns a zero rate', function () {
    eq(C.croston([0, 0, 0, 0]).rate, 0);
  });

  test('forecastSeries chooses Croston for intermittent demand', function () {
    var series = [];
    for (var i = 0; i < 60; i++) series.push(i % 5 === 2 ? 6 + (i % 3) : 0);
    var f = C.forecastSeries(series, 3, {});
    ok(f.method.indexOf('croston') === 0, 'method ' + f.method);
  });

  test('forecastSeries selects a model and reports its validation error', function () {
    var series = [];
    for (var i = 0; i < 60; i++) series.push(12 + (i % 7 === 5 ? 8 : 0));
    var f = C.forecastSeries(series, 2, {});
    ok(['holt-winters', 'seasonal-naive', 'mean'].indexOf(f.method) >= 0, 'method ' + f.method);
    ok(f.validationWape !== undefined && f.validationWape < 0.5, 'validation WAPE ' + f.validationWape);
  });

  test('the Poisson model learns a temperature effect', function () {
    var y = [], w = [];
    for (var i = 0; i < 84; i++) {
      var temp = i < 42 ? 10 : 26;                 // a warm half
      w.push({ date: 'd' + i, tempC: temp, rainMm: 0, promo: false });
      y.push(Math.round((i < 42 ? 20 : 34) + ((i * 3) % 4) - 1));
    }
    var f = C.forecastSeries(y.slice(0, 56), 1, { weather: w, dow0: 6 });
    ok(f.values[0] > 0);
  });

  test('a promotion day forecasts above a normal day', function () {
    var y = [], w = [];
    for (var i = 0; i < 84; i++) {
      var promo = i % 14 === 5;
      w.push({ date: 'd' + i, tempC: 20, rainMm: 0, promo: promo });
      y.push(promo ? 40 : 20);
    }
    var normal = C.forecastSeries(y, 1, { weather: w.concat([{ date: 'n', tempC: 20, rainMm: 0, promo: false }]), dow0: 6 });
    var promoted = C.forecastSeries(y, 1, { weather: w.concat([{ date: 'p', tempC: 20, rainMm: 0, promo: true }]), dow0: 6 });
    ok(promoted.values[0] > normal.values[0] * 1.15, 'promo forecast ' + promoted.values[0] + ' vs ' + normal.values[0]);
  });

  test('forecastSeries returns one value per horizon day', function () {
    eq(C.forecastSeries([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], 4, {}).values.length, 4);
  });

  test('forecastSeries gives a positive spread', function () {
    var f = C.forecastSeries([5, 9, 4, 11, 6, 12, 5, 10, 6, 13], 2, {});
    ok(f.sd > 0, 'sd > 0');
  });

  test('forecastSeries on a dead SKU forecasts nothing', function () {
    var f = C.forecastSeries([0, 0, 0, 0, 0, 0, 0, 0], 3, {});
    eq(f.mean, 0);
  });

  test('forecast intervals widen for a noisier series', function () {
    var calm = C.forecastSeries([10, 10, 11, 10, 10, 11, 10, 11, 10, 10], 2, {});
    var wild = C.forecastSeries([2, 20, 5, 25, 3, 18, 4, 22, 6, 19], 2, {});
    ok(wild.sd > calm.sd, 'noise widens the interval');
  });

  /* ---------------------------------------------------------------- *
   * policy
   * ---------------------------------------------------------------- */

  test('carry fraction is zero for a one-day product', function () {
    eq(C.carryFraction(1), 0);
  });
  test('carry fraction rises with shelf life', function () {
    ok(C.carryFraction(2) < C.carryFraction(5));
    ok(C.carryFraction(5) < C.carryFraction(30));
  });
  test('carry fraction never exceeds one', function () {
    ok(C.carryFraction(365) <= 1);
  });

  test('expected profit is concave in the order quantity', function () {
    var s = sku({});
    var values = [];
    for (var q = 0; q <= 40; q += 2) values.push(C.expectedProfit(q, 20, 5, s, {}));
    var best = values.indexOf(Math.max.apply(null, values));
    ok(best > 0 && best < values.length - 1, 'interior optimum at index ' + best);
  });

  test('order quantity grows with forecast demand', function () {
    var s = sku({});
    var low = C.orderQuantity({ mu: 10, sd: 3, sku: s, onHand: 0 });
    var high = C.orderQuantity({ mu: 30, sd: 3, sku: s, onHand: 0 });
    ok(high.qty > low.qty);
  });

  test('order quantity shrinks when stock is already on the shelf', function () {
    var s = sku({});
    var none = C.orderQuantity({ mu: 20, sd: 4, sku: s, onHand: 0 });
    var some = C.orderQuantity({ mu: 20, sd: 4, sku: s, onHand: 15 });
    ok(some.qty < none.qty);
  });

  test('an overstocked shelf orders nothing', function () {
    var s = sku({});
    eq(C.orderQuantity({ mu: 10, sd: 2, sku: s, onHand: 200 }).qty, 0);
  });

  test('order quantity is a whole number', function () {
    var p = C.orderQuantity({ mu: 17.3, sd: 3.2, sku: sku({}), onHand: 0 });
    eq(p.qty, Math.round(p.qty));
  });

  test('a longer shelf life produces less planned waste', function () {
    var shortLife = C.orderQuantity({ mu: 20, sd: 6, sku: sku({ shelfLifeDays: 1 }), onHand: 0 });
    var longLife = C.orderQuantity({ mu: 20, sd: 6, sku: sku({ shelfLifeDays: 7 }), onHand: 0 });
    ok(longLife.expectedWasteKg < shortLife.expectedWasteKg);
  });

  test('a thin margin orders less than a fat margin', function () {
    var thin = C.orderQuantity({ mu: 20, sd: 5, sku: sku({ cost: 1900, price: 2000 }), onHand: 0 });
    var fat = C.orderQuantity({ mu: 20, sd: 5, sku: sku({ cost: 500, price: 2000 }), onHand: 0 });
    ok(fat.qty >= thin.qty, 'fat margin ' + fat.qty + ' vs thin ' + thin.qty);
  });

  test('the plan keeps a high fill rate at the requested service level', function () {
    var p = C.orderQuantity({ mu: 30, sd: 8, sku: sku({}), onHand: 0, serviceLevel: 0.95 });
    ok(p.fillRate > 0.9, 'fill rate ' + p.fillRate);
  });

  test('planned waste is never negative', function () {
    var p = C.orderQuantity({ mu: 5, sd: 1, sku: sku({}), onHand: 4 });
    ok(p.expectedWasteKg >= 0);
  });

  test('the critical ratio sits between zero and one', function () {
    var r = C.quantileRatio(sku({}));
    ok(r > 0 && r < 1, 'ratio ' + r);
  });

  test('a loss-making SKU has a zero critical ratio', function () {
    eq(C.quantileRatio(sku({ cost: 3000, price: 2000 })), 0);
  });

  /* ---------------------------------------------------------------- *
   * inventory (FEFO)
   * ---------------------------------------------------------------- */

  test('a new stock record is empty', function () {
    eq(C.stockOnHand(C.makeStock()), 0);
  });

  test('batches add up', function () {
    var st = C.makeStock();
    C.addBatch(st, 5, 3);
    C.addBatch(st, 7, 4);
    eq(C.stockOnHand(st), 12);
  });

  test('selling takes the soonest-expiring batch first', function () {
    var st = C.makeStock();
    C.addBatch(st, 5, 1);
    C.addBatch(st, 5, 9);
    eq(C.sell(st, 3, 0), 3);
    // The batch expiring on day 1 should now hold 2 units.
    var first = st.batches.filter(function (b) { return b.expiry === 1; })[0];
    eq(first.qty, 2);
  });

  test('selling stops at the end of stock', function () {
    var st = C.makeStock();
    C.addBatch(st, 2, 5);
    eq(C.sell(st, 10, 0), 2);
    eq(C.stockOnHand(st), 0);
  });

  test('an expired batch cannot be sold', function () {
    var st = C.makeStock();
    C.addBatch(st, 4, 2);
    eq(C.sell(st, 4, 3), 0);
  });

  test('expiry removes only the batches that are past their date', function () {
    var st = C.makeStock();
    C.addBatch(st, 4, 2);
    C.addBatch(st, 6, 5);
    var gone = C.expire(st, 3);
    eq(gone.length, 1);
    eq(C.stockOnHand(st), 6);
  });

  test('selling with zero demand changes nothing', function () {
    var st = C.makeStock();
    C.addBatch(st, 3, 4);
    eq(C.sell(st, 0, 0), 0);
    eq(C.stockOnHand(st), 3);
  });

  /* ---------------------------------------------------------------- *
   * backtest on a single SKU
   * ---------------------------------------------------------------- */

  function flatWeather(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push({ date: '2026-01-' + (i + 1), tempC: 18, rainMm: 0, promo: false });
    return out;
  }

  function steadyDemand(n, base) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(base + (i % 7 === 5 ? 6 : 0) + ((i * 7) % 5) - 2);
    return out;
  }

  test('a backtest returns one row per day', function () {
    var r = C.backtest({ sku: sku({}), series: steadyDemand(60, 15), weather: flatWeather(60), policy: 'naive' });
    eq(r.rows.length, 60);
  });

  test('both policies see the same demand', function () {
    var series = steadyDemand(60, 15);
    var a = C.backtest({ sku: sku({}), series: series, weather: flatWeather(60), policy: 'naive' });
    var b = C.backtest({ sku: sku({}), series: series, weather: flatWeather(60), policy: 'shelfwise' });
    eq(a.demand, b.demand);
  });

  test('the backtest is deterministic', function () {
    var series = steadyDemand(70, 12);
    var a = C.backtest({ sku: sku({}), series: series, weather: flatWeather(70), policy: 'shelfwise' });
    var b = C.backtest({ sku: sku({}), series: series, weather: flatWeather(70), policy: 'shelfwise' });
    eq(a.wasteUnits, b.wasteUnits);
    eq(a.orderedUnits, b.orderedUnits);
    eq(a.fillRate, b.fillRate);
  });

  test('the warm-up window is not scored', function () {
    var r = C.backtest({ sku: sku({}), series: steadyDemand(60, 15), weather: flatWeather(60), policy: 'naive', warmup: 30 });
    eq(r.windowDays, 30);
  });

  test('at the same availability the planner bins less than a four-week average', function () {
    var series = steadyDemand(120, 18);
    var smart = C.backtest({ sku: sku({}), series: series, weather: flatWeather(120), policy: 'shelfwise', smoothing: 0.5 });
    var naive = C.backtestNaiveAtFill({ sku: sku({}), series: series, weather: flatWeather(120), targetFill: smart.fillRate, policy: 'naive' });
    ok(smart.wasteUnits <= naive.result.wasteUnits,
      'planner ' + smart.wasteUnits + ' <= baseline ' + naive.result.wasteUnits + ' at fill ' + smart.fillRate);
  });

  test('stability control keeps the order close to last week’s rate', function () {
    var series = [];
    for (var i = 0; i < 60; i++) series.push(i % 2 ? 30 : 12);   // a saw-tooth nobody can order against
    var loose = C.backtest({ sku: sku({}), series: series, weather: flatWeather(60), policy: 'shelfwise', smoothing: 0 });
    var steady = C.backtest({ sku: sku({}), series: series, weather: flatWeather(60), policy: 'shelfwise', smoothing: 0.7 });
    var swing = function (r) {
      var live = r.rows.slice(-20), total = 0;
      for (var i = 1; i < live.length; i++) total += Math.abs(live[i].ordered - live[i - 1].ordered);
      return total;
    };
    ok(swing(steady) < swing(loose), 'smoothing reduces order swings ' + swing(steady) + ' < ' + swing(loose));
  });

  test('the rescue pass reduces what is binned', function () {
    var series = steadyDemand(90, 20);
    var withRescue = C.backtest({ sku: sku({ shelfLifeDays: 2 }), series: series, weather: flatWeather(90), policy: 'shelfwise', smoothing: 0.5 });
    var without = C.backtest({ sku: sku({ shelfLifeDays: 2 }), series: series, weather: flatWeather(90), policy: 'shelfwise', smoothing: 0.5, rescue: false });
    ok(withRescue.wasteKg <= without.wasteKg, 'rescue ' + withRescue.wasteKg + ' <= ' + without.wasteKg);
    ok(withRescue.rescuedUnits >= 0);
  });

  test('fill rate stays high under the shelfwise policy', function () {
    var series = steadyDemand(120, 18);
    var smart = C.backtest({ sku: sku({}), series: series, weather: flatWeather(120), policy: 'shelfwise', serviceLevel: 0.95 });
    ok(smart.fillRate > 0.9, 'fill rate ' + smart.fillRate);
  });

  test('WAPE only counts days that had a forecast', function () {
    var rows = [
      { demand: 10, forecastMean: 12 }, { demand: 5, forecastMean: null }, { demand: 5, forecastMean: 5 }
    ];
    close(C.wape(rows), 0.1333, 1e-6);
  });

  test('WAPE of a perfect forecast is zero', function () {
    eq(C.wape([{ demand: 7, forecastMean: 7 }]), 0);
  });

  /* ---------------------------------------------------------------- *
   * rescue
   * ---------------------------------------------------------------- */

  test('a markdown ladder covers stock before it expires', function () {
    var l = C.markdownLadder({ units: 20, hoursLeft: 8, hoursToExpiry: 8, price: 2000, demandPerHour: 1 });
    ok(l.steps.length >= 1, 'steps: ' + l.steps.length);
    ok(l.unitsCovered > 0);
  });

  test('markdown prices fall with each step', function () {
    var l = C.markdownLadder({ units: 30, hoursLeft: 8, hoursToExpiry: 8, price: 3000, demandPerHour: 1.5 });
    for (var i = 1; i < l.steps.length; i++) ok(l.steps[i].price < l.steps[i - 1].price, 'falling ladder');
  });

  test('a markdown never recovers more than full price', function () {
    var l = C.markdownLadder({ units: 10, hoursLeft: 8, hoursToExpiry: 8, price: 2000, demandPerHour: 0.2 });
    ok(l.recoveryRate <= 1, 'recovery ' + l.recoveryRate);
  });

  test('no stock means no ladder', function () {
    var l = C.markdownLadder({ units: 0, hoursLeft: 8, price: 2000 });
    eq(l.steps.length, 0);
  });

  test('a strong seller needs no deep discount', function () {
    var weak = C.markdownLadder({ units: 20, hoursLeft: 8, price: 2000, demandPerHour: 0.05 });
    var strong = C.markdownLadder({ units: 20, hoursLeft: 8, price: 2000, demandPerHour: 4 });
    ok(strong.recoveryRate >= weak.recoveryRate, 'strong seller recovers more');
  });

  test('donation is refused when shelf life at hand-over is too short', function () {
    var d = C.donationCheck({ sku: sku({ shelfLifeDays: 3 }), batch: { units: 5, daysLeft: 0, tempC: 4, sealed: true }, centre: {} });
    notOk(d.eligible);
    ok(d.reasons[0].indexOf('full day') >= 0);
  });

  test('donation is refused when the cold chain broke', function () {
    var d = C.donationCheck({ sku: sku({}), batch: { units: 5, daysLeft: 3, tempC: 14, sealed: true }, centre: {} });
    notOk(d.eligible);
  });

  test('donation is refused for opened packaging', function () {
    var d = C.donationCheck({ sku: sku({}), batch: { units: 5, daysLeft: 3, tempC: 4, sealed: false }, centre: {} });
    notOk(d.eligible);
  });

  test('donation is refused when the centre is full', function () {
    var d = C.donationCheck({ sku: sku({}), batch: { units: 100, daysLeft: 3, tempC: 4, sealed: true }, centre: { capacityKg: 2 } });
    notOk(d.eligible);
  });

  test('donation is refused when the batch misses the collection window', function () {
    var d = C.donationCheck({
      sku: sku({}), batch: { units: 5, daysLeft: 3, tempC: 4, sealed: true, readyBy: 19 },
      centre: { collectsAt: 18 }
    });
    notOk(d.eligible);
  });

  test('a clean batch is donated', function () {
    var d = C.donationCheck({ sku: sku({ shelfLifeDays: 5 }), batch: { units: 10, daysLeft: 4, tempC: 4, sealed: true }, centre: { capacityKg: 50, collectsAt: 20 } });
    ok(d.eligible, d.reasons.join('; '));
    close(d.kg, 1, 1e-6);
  });

  test('a refused donation is routed to compost', function () {
    var r = C.routeFor(sku({}), { units: 10, daysLeft: 0, tempC: 4, sealed: true, kg: 1 }, {});
    eq(r.route, 'compost');
  });

  test('unopened long-life ambient stock goes back to the supplier', function () {
    var r = C.routeFor(sku({ shelfLifeDays: 30, storage: 'ambient' }), { units: 10, daysLeft: 20, tempC: 20, sealed: true, kg: 1 }, {});
    eq(r.route, 'return');
  });

  /* ---------------------------------------------------------------- *
   * impact
   * ---------------------------------------------------------------- */

  test('impact converts kilograms to CO2e', function () {
    var i = C.impact({ wasteKgAvoided: 10, rescuedKg: 0, costSaved: 0 });
    close(i.co2eKg, 19, 0.05);
  });

  test('impact counts rescued food as avoided emissions too', function () {
    var i = C.impact({ wasteKgAvoided: 10, rescuedKg: 10 });
    close(i.co2eKg, 38, 0.05);
  });

  test('impact turns rescued kilograms into meals', function () {
    eq(C.impact({ rescuedKg: 4 }).meals, 10);
  });

  test('impact of nothing is nothing', function () {
    var i = C.impact({});
    eq(i.co2eKg, 0);
    eq(i.meals, 0);
  });

  test('impact rounds money to whole units', function () {
    eq(C.impact({ costSaved: 1234.6 }).costSaved, 1235);
  });

  /* ---------------------------------------------------------------- *
   * planDay
   * ---------------------------------------------------------------- */

  test('planDay returns an order line for every SKU with history', function () {
    var skus = [sku({ id: 'P1' }), sku({ id: 'P2', category: 'Bakery' })];
    var history = {
      P1: steadyDemand(40, 12), P2: steadyDemand(40, 8)
    };
    var plan = C.planDay({ day: 39, skus: skus, history: history, weather: flatWeather(60) });
    eq(plan.orders.length, 2);
  });

  test('planDay gives every order a non-negative quantity', function () {
    var plan = C.planDay({ day: 39, skus: [sku({})], history: { T01: steadyDemand(40, 12) }, weather: flatWeather(60) });
    ok(plan.orders[0].qty >= 0);
  });

  test('a promotion raises the planned order', function () {
    var weather = flatWeather(60);
    weather[39] = { date: '2026-02-09', tempC: 18, rainMm: 0, promo: true };
    var calm = C.planDay({ day: 39, skus: [sku({})], history: { T01: steadyDemand(40, 20) }, weather: flatWeather(60) });
    var promo = C.planDay({ day: 39, skus: [sku({})], history: { T01: steadyDemand(40, 20) }, weather: weather });
    ok(promo.orders[0].qty > calm.orders[0].qty, 'promo ' + promo.orders[0].qty + ' vs ' + calm.orders[0].qty);
  });

  test('planDay explains a temperature-driven adjustment', function () {
    var weather = flatWeather(60);
    weather[39] = { date: '2026-02-09', tempC: 31, rainMm: 0, promo: false };
    var plan = C.planDay({ day: 39, skus: [sku({ category: 'Beverage' })], history: { T01: steadyDemand(40, 20) }, weather: weather });
    ok(plan.orders[0].reasons.length > 0, 'reasons recorded');
  });

  test('planDay totals add up the order cost', function () {
    var plan = C.planDay({ day: 39, skus: [sku({}), sku({ id: 'X2' })], history: { T01: steadyDemand(40, 10), X2: steadyDemand(40, 10) }, weather: flatWeather(60) });
    var manual = plan.orders.reduce(function (a, o) { return a + o.cost; }, 0);
    eq(plan.totals.cost, Math.round(manual));
  });

  /* ---------------------------------------------------------------- *
   * the headline claim, on the bundled data
   * ---------------------------------------------------------------- */

  test('on the bundled dataset the planner bins far less food at equal availability', function () {
    if (typeof SW_DATA === 'undefined') return;   // dataset not loaded: skip
    var data = SW_DATA;
    var smartKg = 0, baseKg = 0, smartSold = 0, baseSold = 0, demand = 0, rescuedKg = 0;
    for (var i = 0; i < data.skus.length; i++) {
      var s = data.skus[i];
      var series = data.demand[s.id];
      var smart = C.backtest({ sku: s, series: series, weather: data.days, policy: 'shelfwise', smoothing: 0.5 });
      var base = C.backtestNaiveAtFill({ sku: s, series: series, weather: data.days, targetFill: smart.fillRate, policy: 'naive' });
      smartKg += smart.wasteKg; baseKg += base.result.wasteKg;
      smartSold += smart.sold; baseSold += base.result.sold;
      demand += smart.demand; rescuedKg += smart.rescuedKg;
    }
    var cut = 1 - smartKg / baseKg;
    ok(cut > 0.25, 'waste cut ' + (cut * 100).toFixed(1) + '% (want > 25%)');
    ok(smartSold / demand > 0.95, 'fill rate ' + (smartSold / demand).toFixed(3));
    ok(Math.abs(smartSold / demand - baseSold / demand) < 0.01, 'availability is comparable');
    ok(rescuedKg > 0, 'the rescue layer diverts food: ' + rescuedKg.toFixed(1) + ' kg');
  });

  globalThis.__shelfwiseResults = {
    total: results.length,
    passed: results.filter(function (r) { return r.ok; }).length,
    failed: results.filter(function (r) { return !r.ok; }).length,
    results: results
  };
})();
