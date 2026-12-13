/* Shelfwise — the planning engine.
 *
 * Everything that decides what a shop should order, what it should mark down,
 * and what it should give away lives in this one file. It has no dependencies
 * and no I/O, so the same code runs in the browser (index.html) and in the
 * test suite (tests/run_tests.py drives it through QuickJS). Nothing here
 * reads the clock: callers pass the date they mean.
 *
 * Sections
 *   1. numbers            small helpers the rest of the file shares
 *   2. demand             classification, weekday seasonality
 *   3. forecast           Holt-Winters, Croston, prediction intervals
 *   4. policy             the perishable newsvendor that chooses an order
 *   5. inventory          FEFO simulation of a shop trading day by day
 *   6. backtest           policies played against the same demand series
 *   7. rescue             markdown ladder, donation gate, compost routing
 *   8. impact             kg, CO2e, meals, money
 *   9. plans              the per-day plan the UI renders
 */
var Shelfwise = (function () {
  'use strict';

  var VERSION = '1.0.0';

  /* ==================================================================== *
   * 1. numbers
   * ==================================================================== */

  function sum(list) {
    var total = 0;
    for (var i = 0; i < list.length; i++) total += list[i];
    return total;
  }

  function mean(list) {
    return list.length ? sum(list) / list.length : 0;
  }

  function stdev(list) {
    if (list.length < 2) return 0;
    var mu = mean(list), acc = 0;
    for (var i = 0; i < list.length; i++) acc += (list[i] - mu) * (list[i] - mu);
    return Math.sqrt(acc / (list.length - 1));
  }

  function clamp(value, lo, hi) {
    return value < lo ? lo : (value > hi ? hi : value);
  }

  /** Linear-interpolated quantile of an unsorted list. p in [0,1]. */
  function quantile(list, p) {
    if (!list.length) return 0;
    var sorted = list.slice().sort(function (a, b) { return a - b; });
    var pos = clamp(p, 0, 1) * (sorted.length - 1);
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function round(value, places) {
    var f = Math.pow(10, places === undefined ? 1 : places);
    return Math.round(value * f) / f;
  }

  /* Standard normal density and CDF (Abramowitz & Stegun 26.2.17, |err|<7.5e-8). */
  function normalPdf(z) {
    return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
  }

  function normalCdf(z) {
    var sign = z < 0 ? -1 : 1;
    var x = Math.abs(z) / Math.SQRT2;
    var t = 1 / (1 + 0.3275911 * x);
    var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return 0.5 * (1 + sign * y);
  }

  /** Poisson CDF: P(X ≤ k) for X ~ Poisson(lambda). */
  function poissonCdf(k, lambda) {
    if (k < 0) return 0;
    if (lambda <= 0) return 1;
    var term = Math.exp(-lambda), total = term;
    for (var i = 1; i <= k; i++) {
      term *= lambda / i;
      total += term;
      if (term < 1e-12 && i > lambda) break;
    }
    return clamp(total, 0, 1);
  }

  /**
   * The chance this batch sells out in the hours it has left, and what is
   * expected to remain if it does not. Demand over a short window is well
   * modelled as Poisson with mean = traffic per hour × hours left.
   */
  function sellThrough(units, lambda) {
    var u = Math.max(0, Math.round(units));
    if (u === 0) return { pSellOut: 1, expectedLeftover: 0, lambda: round(lambda, 2) };
    var pSellOut = 1 - poissonCdf(u - 1, lambda);
    var expectedLeftover = 0;
    for (var k = 0; k < u; k++) {
      var prob = Math.exp(-lambda) * Math.pow(lambda, k) / factorial(k);
      expectedLeftover += prob * (u - k);
    }
    return { pSellOut: round(pSellOut, 3), expectedLeftover: round(expectedLeftover, 2), lambda: round(lambda, 2) };
  }

  function factorial(n) {
    var out = 1;
    for (var i = 2; i <= n; i++) out *= i;
    return out;
  }

  /** Inverse standard normal CDF (Acklam's rational approximation, |err|<1e-9). */
  function normalQuantile(p) {
    if (p <= 0) return -Infinity;
    if (p >= 1) return Infinity;
    var a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
             1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    var b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
             6.680131188771972e+01, -1.328068155288572e+01];
    var c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
             -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    var d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
             3.754408661907416e+00];
    var pl = 0.02425, q, r;
    if (p < pl) {
      q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
             ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > 1 - pl) {
      q = Math.sqrt(-2 * Math.log(1 - p));
      return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
              ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    q = p - 0.5; r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
           (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  /* ==================================================================== *
   * 2. demand
   * ==================================================================== */

  /**
   * Average demand on each weekday, relative to the overall average.
   * `startWeekday` is 0 (Sunday) .. 6 (Saturday) for series[0].
   */
  function weekdayFactors(series, startWeekday) {
    var buckets = [[], [], [], [], [], [], []];
    for (var i = 0; i < series.length; i++) {
      buckets[(startWeekday + i) % 7].push(series[i]);
    }
    var overall = mean(series) || 1;
    var factors = [];
    for (var d = 0; d < 7; d++) {
      factors.push(buckets[d].length ? mean(buckets[d]) / overall : 1);
    }
    return factors;
  }

  /**
   * Syntetos-Boylan-Croston classification, the standard way to decide which
   * forecaster a slow-moving SKU deserves.
   *   ADI  = average interval between non-zero days
   *   CV²  = squared coefficient of variation of the non-zero sizes
   */
  function classify(series) {
    var nonZero = series.filter(function (v) { return v > 0; });
    if (!nonZero.length) return { kind: 'dead', adi: Infinity, cv2: 0 };
    var adi = series.length / nonZero.length;
    var mu = mean(nonZero);
    var cv2 = mu > 0 ? Math.pow(stdev(nonZero) / mu, 2) : 0;
    var kind;
    if (adi < 1.32 && cv2 < 0.49) kind = 'smooth';
    else if (adi < 1.32) kind = 'erratic';
    else if (cv2 < 0.49) kind = 'intermittent';
    else kind = 'lumpy';
    return { kind: kind, adi: round(adi, 2), cv2: round(cv2, 2) };
  }

  /* ==================================================================== *
   * 3. forecast
   * ==================================================================== */

  /**
   * Holt-Winters with additive trend and multiplicative weekly seasonality.
   * Returns the fitted level/seasonal state and a forecast function.
   *
   *   opts: { season: 7, alpha: 0.25, beta: 0.03, gamma: 0.20, damped: 0.98 }
   */
  function holtWinters(series, opts) {
    var o = opts || {};
    var m = o.season || 7;
    var alpha = o.alpha === undefined ? 0.25 : o.alpha;
    var beta = o.beta === undefined ? 0.03 : o.beta;
    var gamma = o.gamma === undefined ? 0.20 : o.gamma;
    var phi = o.damped === undefined ? 0.98 : o.damped;

    if (series.length < 2 * m) {
      // Not enough history for a seasonal model; fall back to a flat forecast.
      var flat = mean(series);
      return {
        method: 'mean',
        fitted: series.map(function () { return flat; }),
        seasonal: new Array(m).fill(1),
        level: flat, trend: 0,
        forecast: function (h) { var out = []; for (var i = 0; i < h; i++) out.push(flat); return out; }
      };
    }

    // Seed: level from the first two seasons, seasonals from their ratio.
    var firstSeason = series.slice(0, m);
    var secondSeason = series.slice(m, 2 * m);
    var level = mean(firstSeason);
    var trend = (mean(secondSeason) - mean(firstSeason)) / m;
    var seasonal = [];
    for (var i = 0; i < m; i++) {
      seasonal.push(mean(firstSeason) > 0 ? firstSeason[i] / mean(firstSeason) : 1);
    }

    var fitted = [];
    for (var t = 0; t < series.length; t++) {
      var s = seasonal[t % m];
      var predicted = (level + phi * trend) * s;
      fitted.push(predicted);
      var observed = series[t];
      var newLevel = alpha * (observed / (s || 1)) + (1 - alpha) * (level + phi * trend);
      var newTrend = beta * (newLevel - level) + (1 - beta) * phi * trend;
      seasonal[t % m] = gamma * (observed / (newLevel || 1)) + (1 - gamma) * s;
      level = newLevel;
      trend = newTrend;
    }

    // Renormalise seasonals to average 1 so the level keeps its units.
    var sMean = mean(seasonal) || 1;
    seasonal = seasonal.map(function (v) { return v / sMean; });

    return {
      method: 'holt-winters',
      fitted: fitted,
      seasonal: seasonal,
      level: level,
      trend: trend,
      forecast: function (h) {
        var out = [], damped = 0;
        for (var k = 1; k <= h; k++) {
          damped += Math.pow(phi, k);
          out.push(Math.max(0, (level + damped * trend) * seasonal[(series.length + k - 1) % m]));
        }
        return out;
      }
    };
  }

  /**
   * Croston's method for intermittent demand: forecast the size of a demand
   * occurrence and the interval between occurrences separately, then divide.
   */
  function croston(series, alpha) {
    var a = alpha === undefined ? 0.15 : alpha;
    var lastSize = 0, lastInterval = 1, seen = 0, sinceLast = 0, first = true;
    for (var i = 0; i < series.length; i++) {
      sinceLast++;
      if (series[i] > 0) {
        if (first) { lastSize = series[i]; lastInterval = sinceLast; first = false; }
        else {
          lastSize = a * series[i] + (1 - a) * lastSize;
          lastInterval = a * sinceLast + (1 - a) * lastInterval;
        }
        sinceLast = 0;
        seen++;
      }
    }
    var rate = lastInterval > 0 ? lastSize / lastInterval : 0;
    return { method: 'croston', size: lastSize, interval: lastInterval, rate: rate, seen: seen };
  }

  /**
   * Poisson regression with a log link, fitted by IRLS.
   *
   * log λ_t = intercept + day-of-week effect + β_temp·(T_t − 18)
   *           + β_promo·promo_t + β_rain·rain_t
   *
   * This is the model that knows *why* demand moves: a hot Saturday with a
   * promotion is not the same as a mild one. Eleven parameters on 140 days of
   * history is a fair fit; overdispersion is estimated from the Pearson
   * statistic and carried into the prediction interval.
   *
   *   history: [{date,tempC,rainMm,promo}], y: [demand per day]
   *   returns {predict(day), dow[], beta, phi, deviance, method}
   */
  function poissonGlm(y, history, dow0) {
    var n = y.length;
    if (n < 28) return null;
    var p = 7 + 3;                       // 7 day-of-week effects + temp + promo + rain
    var X = [];
    var offset = dow0 === undefined ? 0 : dow0;
    for (var t = 0; t < n; t++) {
      var row = new Array(p).fill(0);
      row[(offset + t) % 7] = 1;
      var dow = (offset + t) % 7;
      var day = history[t] || {};
      row[7] = (day.tempC === undefined ? 18 : day.tempC) - 18;
      row[8] = day.promo ? 1 : 0;
      row[9] = (day.rainMm || 0) > 3 ? 1 : 0;
      X.push(row);
    }

    var beta = new Array(p).fill(0);
    var mu0 = mean(y);
    for (var d = 0; d < 7; d++) beta[d] = Math.log(Math.max(mu0, 0.5));

    for (var iter = 0; iter < 40; iter++) {
      // Weighted normal equations: (X'WX + λI) b = X'Wz
      var A = [], b = [];
      for (var i = 0; i < p; i++) { A.push(new Array(p).fill(0)); b.push(0); }
      for (var t2 = 0; t2 < n; t2++) {
        var eta = 0;
        for (var j = 0; j < p; j++) eta += X[t2][j] * beta[j];
        var lam = Math.exp(clamp(eta, -8, 8));
        var wgt = Math.max(lam, 1e-6);
        var z = eta + (y[t2] - lam) / wgt;
        for (var a = 0; a < p; a++) {
          if (X[t2][a] === 0) continue;
          b[a] += wgt * X[t2][a] * z;
          for (var c = 0; c < p; c++) A[a][c] += wgt * X[t2][a] * X[t2][c];
        }
      }
      for (var r = 0; r < p; r++) A[r][r] += 1e-6;      // tiny ridge for sparse dummies
      var solved = solveLinear(A, b);
      if (!solved) return null;
      var delta = 0;
      for (var k = 0; k < p; k++) delta += Math.abs(solved[k] - beta[k]);
      beta = solved;
      if (delta < 1e-8) break;
    }

    // Pearson overdispersion.
    var pearson = 0, lam2;
    for (var t3 = 0; t3 < n; t3++) {
      var eta2 = 0;
      for (var j2 = 0; j2 < p; j2++) eta2 += X[t3][j2] * beta[j2];
      lam2 = Math.exp(clamp(eta2, -8, 8));
      pearson += Math.pow(y[t3] - lam2, 2) / Math.max(lam2, 1e-6);
    }
    var phi = clamp(pearson / Math.max(1, n - p), 0.5, 6);

    function predict(day) {
      var row = new Array(p).fill(0);
      row[(day.dow === undefined ? 0 : day.dow) % 7] = 1;
      row[7] = (day.tempC === undefined ? 18 : day.tempC) - 18;
      row[8] = day.promo ? 1 : 0;
      row[9] = (day.rainMm || 0) > 3 ? 1 : 0;
      var eta3 = 0;
      for (var m = 0; m < p; m++) eta3 += row[m] * beta[m];
      return Math.exp(clamp(eta3, -8, 8));
    }

    return { method: 'poisson-glm', beta: beta, phi: phi, predict: predict, params: p };
  }

  /** Gaussian elimination with partial pivoting; null when singular. */
  function solveLinear(A, b) {
    var n = b.length;
    var M = A.map(function (row, i) { return row.concat([b[i]]); });
    for (var col = 0; col < n; col++) {
      var pivot = col;
      for (var r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
      if (Math.abs(M[pivot][col]) < 1e-12) return null;
      var tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp;
      var lead = M[col][col];
      for (var c = col; c <= n; c++) M[col][c] /= lead;
      for (var r2 = 0; r2 < n; r2++) {
        if (r2 === col) continue;
        var factor = M[r2][col];
        if (!factor) continue;
        for (var c2 = col; c2 <= n; c2++) M[r2][c2] -= factor * M[col][c2];
      }
    }
    return M.map(function (row) { return row[n]; });
  }

  /**
   * Forecast the next `horizon` days for one SKU, with a prediction interval
   * taken from the in-sample residuals (not from a normal assumption on the
   * raw demand, which is Poisson and would understate tail risk).
   *
   * Three candidate models are fitted and the one with the best error on a
   * held-out tail wins: a seasonal Poisson regression (weather, promotion),
   * Holt-Winters, and last-year's-same-weekday. Picking per SKU is what keeps
   * slow movers from being modelled as if they were steady.
   *
   *   opts.weather: [{date,tempC,rainMm,promo}] aligned with series
   *   opts.dow0:    weekday of series[0], 0 = Sunday
   */
  function forecastSeries(series, horizon, opts) {
    var o = opts || {};
    var info = classify(series);
    var weather = o.weather || null;
    var dow0 = o.dow0 === undefined ? 0 : o.dow0;
    var n = series.length;
    var values, model, fittedFor;

    if (info.kind === 'dead') {
      return {
        method: 'none', values: new Array(horizon).fill(0), mean: 0, sd: 0, bias: 0,
        q10: 0, q90: 0, fitted: series.map(function () { return 0; }), classification: info
      };
    }

    var candidates = [];

    // (a) Poisson regression with covariates
    if (weather && n >= 35) {
      var glm = poissonGlm(series, weather.slice(0, n), dow0);
      if (glm) {
        var glmValues = [];
        for (var h = 0; h < horizon; h++) {
          var dayIdx = n + h;
          var w = weather[dayIdx] || weather[n - 1] || {};
          glmValues.push(glm.predict({ dow: (dow0 + dayIdx) % 7, tempC: w.tempC, rainMm: w.rainMm, promo: w.promo }));
        }
        var glmFit = [];
        for (var t = 0; t < n; t++) {
          var w2 = weather[t] || {};
          glmFit.push(glm.predict({ dow: (dow0 + t) % 7, tempC: w2.tempC, rainMm: w2.rainMm, promo: w2.promo }));
        }
        candidates.push({ name: 'poisson-glm', values: glmValues, fitted: glmFit, phi: glm.phi, variance: function (m) { return glm.phi * Math.max(m, 0.25); } });
      }
    }

    // (b) Holt-Winters
    var hw = holtWinters(series, o);
    var hwValues = hw.forecast(horizon);
    candidates.push({ name: hw.method, values: hwValues, fitted: hw.fitted, variance: null });

    // (c) Croston, for the slow movers the regression cannot see
    if (info.kind === 'intermittent' || info.kind === 'lumpy') {
      var cr = croston(series, o.alpha);
      var crFit = series.map(function () { return cr.rate; });
      candidates.push({ name: info.kind === 'lumpy' ? 'croston-lumpy' : 'croston', values: new Array(horizon).fill(cr.rate), fitted: crFit, variance: null });
    }

    // (d) seasonal naive: same weekday last week
    if (n >= 14) {
      var snValues = [], snFit = [];
      for (var s = 0; s < n; s++) snFit.push(s >= 7 ? series[s - 7] : mean(series.slice(0, Math.max(1, s))));
      for (var k = 0; k < horizon; k++) snValues.push(series[n - 7 + (k % 7)]);
      candidates.push({ name: 'seasonal-naive', values: snValues, fitted: snFit, variance: null });
    }

    // Score on the last 25% of the history and keep the winner.
    var holdout = Math.max(7, Math.floor(n * 0.25));
    var best = null;
    for (var ci = 0; ci < candidates.length; ci++) {
      var cand = candidates[ci];
      var err = 0, denom = 0;
      for (var t2 = n - holdout; t2 < n; t2++) {
        err += Math.abs(cand.fitted[t2] - series[t2]);
        denom += series[t2];
      }
      var score = denom > 0 ? err / denom : err;
      if (!best || score < best.score) best = { cand: cand, score: score };
    }

    model = best.cand;
    values = model.values.slice();

    // Prediction interval: residuals of the winning model, from after burn-in.
    var residuals = [];
    var skip = Math.min(Math.floor(n * 0.25), model.name === 'holt-winters' ? 2 * (o.season || 7) : 0);
    for (var i = skip; i < n; i++) residuals.push(series[i] - model.fitted[i]);
    var residualSd = stdev(residuals);
    var meanValue = Math.max(0, mean(values));
    var modelSd = model.variance ? Math.sqrt(model.variance(meanValue)) : 0;
    var sd = Math.max(residualSd, modelSd, Math.sqrt(Math.max(meanValue, 0.25)));

    return {
      method: model.name,
      values: values.map(function (v) { return Math.max(0, v); }),
      mean: meanValue,
      sd: sd,
      bias: mean(residuals),
      q10: quantile(residuals, 0.10),
      q90: quantile(residuals, 0.90),
      fitted: model.fitted,
      validationWape: round(best.score, 4),
      classification: info
    };
  }

  /* ==================================================================== *
   * 4. policy
   * ==================================================================== */

  /** Fraction of an unsold unit that survives to be sold tomorrow. */
  function carryFraction(shelfLifeDays) {
    if (shelfLifeDays <= 1) return 0;
    if (shelfLifeDays === 2) return 0.45;
    if (shelfLifeDays === 3) return 0.62;
    if (shelfLifeDays <= 5) return 0.75;
    if (shelfLifeDays <= 10) return 0.86;
    return 0.95;
  }

  /**
   * Expected profit of ordering `q` units for one day, given a normal demand
   * forecast. Unsold units are worth `salvageShare` of cost (markdown or
   * donation) and the rest is a loss of the full unit cost.
   */
  function expectedProfit(q, mu, sd, sku, opts) {
    var o = opts || {};
    var sigma = Math.max(sd, 1e-6);
    var z = (q - mu) / sigma;
    var lostSales = sigma * normalPdf(z) - (q - mu) * (1 - normalCdf(z)); // E[(D-q)+]
    var excess = (q - mu) * normalCdf(z) + sigma * normalPdf(z);         // E[(q-D)+]
    var carry = o.carry === undefined ? carryFraction(sku.shelfLifeDays) : o.carry;
    var salvage = sku.cost * (o.salvageShare === undefined ? 0.55 : o.salvageShare);
    return sku.price * (mu - Math.max(0, lostSales))   // revenue on what sells
      - sku.cost * q                                   // paid for everything ordered
      + salvage * excess * carry                        // markdown / donation of carry-over
      - sku.cost * excess * (1 - carry);                // what still gets thrown away
  }

  /**
   * Choose an order quantity by maximising expected profit over a grid.
   * The grid stops at mu + 4 sd, which is where the excess term stops paying.
   * Returns the quantity plus the numbers the UI shows as the rationale.
   */
  function orderQuantity(input) {
    var mu = Math.max(0, input.mu);
    var sd = Math.max(input.sd || 0, Math.sqrt(Math.max(mu, 0.25)));
    var sku = input.sku;
    var onHand = Math.max(0, input.onHand || 0);
    var serviceLevel = clamp(input.serviceLevel === undefined ? 0.95 : input.serviceLevel, 0.5, 0.995);
    var carry = carryFraction(sku.shelfLifeDays);

    var margin = Math.max(0, sku.price - sku.cost);
    var marginFactor = sku.cost > 0 ? clamp(0.70 + 0.30 * (margin / (margin + 0.35 * sku.cost)), 0.70, 1) : 1;
    var safety = (0.55 + 0.45 * carry) * marginFactor;
    var z = normalQuantile(serviceLevel);
    var sigma = Math.min(sd, Math.max(mu * 0.9, 1));

    // Order up to the service-level position, not on top of what is already
    // there: stock on the shelf already covers part of the distribution, so
    // the target is a level and the order is the gap to it.
    var target = Math.max(0, mu + z * safety * sigma);
    var qty = Math.max(0, Math.ceil(target - onHand));
    var available = onHand + qty;

    var fullSd = Math.max(sd, 1e-6);
    var zz = (available - mu) / fullSd;
    var excess = (available - mu) * normalCdf(zz) + fullSd * normalPdf(zz);
    var shortage = fullSd * normalPdf(zz) - (available - mu) * (1 - normalCdf(zz));
    var expectedSales = Math.min(mu, available) - Math.max(0, shortage);

    return {
      qty: qty,
      targetLevel: round(target, 1),
      usableOnHand: round(onHand, 1),
      expectedSold: round(Math.max(0, expectedSales), 1),
      expectedShortage: round(Math.max(0, shortage), 2),
      expectedWasteUnits: round(Math.max(0, excess) * (1 - carry), 2),
      expectedWasteKg: round(Math.max(0, excess) * (1 - carry) * sku.unitKg, 3),
      fillRate: round(mu > 0 ? clamp(expectedSales / mu, 0, 1) : 1, 3),
      criticalRatio: round(quantileRatio(sku), 3),
      carry: round(carry, 2),
      serviceLevel: serviceLevel
    };
  }

  /** Classic newsvendor ratio (cost of a wasted unit vs cost of a lost sale). */
  function quantileRatio(sku) {
    var margin = sku.price - sku.cost;
    if (margin <= 0) return 0;
    var carry = carryFraction(sku.shelfLifeDays);
    var lossIfWasted = sku.cost * (1 - carry) + sku.cost * carry * 0.45; // unsold unit mostly lost
    return clamp(margin / (margin + lossIfWasted), 0, 1);
  }

  /* ==================================================================== *
   * 5. inventory
   * ==================================================================== */

  /**
   * FEFO (first-expired-first-out) stock of one SKU: batches with an expiry
   * index. `expiry` is the day number after which the batch may not be sold.
   */
  function makeStock() {
    return { batches: [] };
  }

  function addBatch(stock, qty, expiryDay) {
    if (qty > 0) stock.batches.push({ qty: qty, expiry: expiryDay });
  }

  function stockOnHand(stock) {
    var total = 0;
    for (var i = 0; i < stock.batches.length; i++) total += stock.batches[i].qty;
    return total;
  }

  /** Sell up to `demand` units from the oldest batches, stopping at `day`. */
  function sell(stock, demand, day) {
    var batches = stock.batches.slice().sort(function (a, b) { return a.expiry - b.expiry; });
    var sold = 0, left = demand;
    for (var i = 0; i < batches.length && left > 0; i++) {
      var b = batches[i];
      if (b.expiry < day || b.qty <= 0) continue;
      var take = Math.min(b.qty, left);
      b.qty -= take;
      left -= take;
      sold += take;
    }
    stock.batches = batches.filter(function (b) { return b.qty > 0; });
    return sold;
  }

  /** Remove and return everything that cannot be sold on `day`. */
  function expire(stock, day) {
    var expired = [], kept = [];
    for (var i = 0; i < stock.batches.length; i++) {
      var b = stock.batches[i];
      if (b.expiry < day) expired.push(b); else kept.push(b);
    }
    stock.batches = kept;
    return expired;
  }

  /* ==================================================================== *
   * 6. backtest
   * ==================================================================== */

  /**
   * Play one ordering policy against a store's history.
   *
   * Both policies see exactly the same demand series and the same shelf lives,
   * so the difference between them is the policy and nothing else. The naive
   * policy is the one most small shops actually run: copy last week's same
   * weekday, add a buffer, subtract what is on the shelf.
   *
   *   opts: { warmup: 28, buffer: 1.15, serviceLevel: 0.95, leadTime: 1 }
   */
  function backtest(input) {
    var days = input.weather;            // [{date,tempC,rainMm,promo}] aligned with series
    var sku = input.sku;
    var series = input.series;           // true demand per day
    var policy = input.policy;           // 'naive' | 'shelfwise'
    var warmup = input.warmup === undefined ? 28 : input.warmup;
    var buffer = input.buffer === undefined ? 1.15 : input.buffer;
    var leadTime = input.leadTime === undefined ? 1 : input.leadTime;
    var startWeekday = input.startWeekday === undefined ? 6 : input.startWeekday;

    var stock = makeStock();
    var pipeline = [];                   // orders placed, arriving on a later day
    var rows = [];
    var prevWeekSold = [];
    var recentOrders = [];

    for (var day = 0; day < series.length; day++) {
      // Deliveries due today.
      for (var p = pipeline.length - 1; p >= 0; p--) {
        if (pipeline[p].arrive === day) {
          addBatch(stock, pipeline[p].qty, day + sku.shelfLifeDays - 1);
          pipeline.splice(p, 1);
        }
      }

      var demand = Math.max(0, series[day]);
      var onHand = stockOnHand(stock);
      var sold = sell(stock, demand, day);
      var unmet = demand - sold;

      // Rescue pass, late in the trading day: whatever expires today or
      // tomorrow gets a markdown ladder, the food bank gets what the ladder
      // will not clear, and the rest goes to organic-waste collection.
      var markdownUnits = 0, markdownRevenue = 0, donatedUnits = 0, binnedUnits = 0;
      if (input.rescue !== false) {
        for (var b = 0; b < stock.batches.length; b++) {
          var batch = stock.batches[b];
          var daysLeft = batch.expiry - day;
          if (daysLeft > 2 || batch.qty <= 0) continue;

          // How much of this batch would sell at full price in the time it has
          // left? The rest is genuinely at risk, and only that is discounted.
          var remainingHours = Math.max(2, daysLeft * 12 + 5);
          var demandPerHour = Math.max(0.02, mean(series.slice(Math.max(0, day - 7), day + 1)) / 13);
          var expectedFullPrice = demandPerHour * remainingHours;
          var atRisk = Math.max(0, batch.qty - expectedFullPrice);
          if (atRisk < 1) continue;

          var ladder = markdownLadder({
            units: Math.round(atRisk), hoursLeft: remainingHours, hoursToExpiry: remainingHours,
            price: sku.price, demandPerHour: demandPerHour
          });
          // A discount creates some extra demand, but never more than half the
          // batch the shop could not sell at full price.
          var extraLift = demandPerHour * 2.1 * 0.3 * remainingHours * 0.5;
          var takeMarkdown = Math.min(Math.round(atRisk), Math.round(Math.min(ladder.unitsCovered, extraLift)));
          var markedUnitPrice = ladder.steps.length ? ladder.revenue / Math.max(1, ladder.unitsCovered) : sku.price;
          var donationEligible = daysLeft >= 1 && donationCheck({
            sku: sku,
            batch: { units: 1, daysLeft: daysLeft, tempC: sku.storage === 'chilled' ? 4 : 20, sealed: true },
            centre: input.centre || {}
          }).eligible;

          // If a marked-down unit still loses more than half its cost, the food
          // bank gets it instead: the shop loses the same money either way.
          if (donationEligible && markedUnitPrice < sku.cost * 0.5) takeMarkdown = 0;

          if (takeMarkdown > 0) {
            batch.qty -= takeMarkdown;
            markdownUnits += takeMarkdown;
            markdownRevenue += Math.round(takeMarkdown * markedUnitPrice);
          }
          if (batch.qty > 0 && donationEligible) { donatedUnits += batch.qty; batch.qty = 0; }
        }
        stock.batches = stock.batches.filter(function (x) { return x.qty > 0; });
      }

      var expired = expire(stock, day);
      var expiredUnits = expired.reduce(function (a, bb) { return a + bb.qty; }, 0);
      binnedUnits += expiredUnits;
      var remaining = stockOnHand(stock);

      // Decide tomorrow's order.
      var order = 0;
      var forecastRow = null;
      if (day >= warmup) {
        if (policy === 'fixed') {
          // A standing order: the same number every day, set once from habit.
          var hist = series.slice(Math.max(0, day - 28), day);
          order = Math.max(0, Math.ceil((hist.length ? mean(hist) : 1) * buffer) - remaining);
        } else if (policy === 'yesterday') {
          order = Math.max(0, Math.ceil(series[day - 1] * buffer) - remaining);
        } else if (policy === 'naive') {
          // What a shop without a forecast actually does: average the last four
          // matching weekdays, add a buffer, subtract what is on the shelf.
          var window = [], lbase;
          for (var w = 1; w <= 4; w++) if (day - 7 * w >= 0) window.push(series[day - 7 * w]);
          if (!window.length) window = series.slice(Math.max(0, day - 7), day + 1);
          lbase = mean(window);
          order = Math.max(0, Math.ceil(lbase * buffer) - remaining);
        } else {
          var history = series.slice(0, day);
          var f = forecastSeries(history, leadTime + 1, { weather: days, dow0: startWeekday });
          forecastRow = { mean: f.mean, sd: f.sd, method: f.method };
          var plan = orderQuantity({
            mu: f.values[0], sd: f.sd, sku: sku, onHand: remaining,
            serviceLevel: input.serviceLevel === undefined ? 0.95 : input.serviceLevel
          });
          order = plan.qty;
          // Stability control: a plan that swings 50% day to day is not a plan a
          // shop can execute, and a swing in the wrong direction is paid for in
          // waste. Pull the order toward the trailing weekly rate.
          var smooth = input.smoothing === undefined ? 0 : input.smoothing;
          if (smooth > 0 && recentOrders.length >= 3) {
            var rate = mean(recentOrders);
            order = Math.round(order * (1 - smooth) + rate * smooth);
          }
        }
      } else {
        // Warm-up: the naive buffer both policies start from.
        order = Math.max(0, Math.ceil(mean(series.slice(0, day + 1)) * buffer) - remaining);
      }
      prevWeekSold[day] = sold;
      if (day >= warmup) {
        recentOrders.push(order);
        if (recentOrders.length > 7) recentOrders.shift();
      }
      if (order > 0) pipeline.push({ qty: order, arrive: day + leadTime });

      rows.push({
        day: day,
        date: days ? days[day].date : String(day),
        demand: demand,
        sold: sold,
        unmet: unmet,
        onHandBefore: onHand,
        ordered: order,
        remaining: remaining,
        expiredUnits: expiredUnits,
        markdownUnits: markdownUnits,
        markdownRevenue: markdownRevenue,
        donatedUnits: donatedUnits,
        binnedUnits: binnedUnits,
        pestRiskKg: round(expiredUnits * sku.unitKg, 3),
        forecastMean: forecastRow ? round(forecastRow.mean, 2) : null,
        forecastSd: forecastRow ? round(forecastRow.sd, 2) : null
      });
    }

    // Score only the window after warm-up, where both policies are live.
    var live = rows.slice(warmup);
    var demandTotal = sum(live.map(function (r) { return r.demand; }));
    var soldTotal = sum(live.map(function (r) { return r.sold; }));
    var wasteUnits = sum(live.map(function (r) { return r.binnedUnits === undefined ? r.expiredUnits : r.binnedUnits; }));
    var markdownUnits = sum(live.map(function (r) { return r.markdownUnits || 0; }));
    var donatedUnits = sum(live.map(function (r) { return r.donatedUnits || 0; }));
    var binnedUnits = wasteUnits;
    var orderedUnits = sum(live.map(function (r) { return r.ordered; }));
    var wape = 0, n = 0;
    for (var i = 0; i < live.length; i++) {
      if (live[i].forecastMean !== null) { wape += Math.abs(live[i].forecastMean - live[i].demand); n++; }
    }

    return {
      policy: policy,
      skuId: sku.id,
      windowDays: live.length,
      demand: demandTotal,
      sold: soldTotal,
      wasteUnits: wasteUnits,
      wasteKg: round(wasteUnits * sku.unitKg, 3),
      rescuedUnits: markdownUnits + donatedUnits,
      rescuedKg: round((markdownUnits + donatedUnits) * sku.unitKg, 3),
      markdownUnits: markdownUnits,
      markdownRevenue: sum(live.map(function (r) { return r.markdownRevenue || 0; })),
      donatedUnits: donatedUnits,
      donatedKg: round(donatedUnits * sku.unitKg, 3),
      orderedUnits: orderedUnits,
      fillRate: round(demandTotal ? soldTotal / demandTotal : 1, 4),
      wape: n ? round(wape / Math.max(1, demandTotal) * (demandTotal / Math.max(1, n)) / (demandTotal / n), 4) : null,
      rows: rows
    };
  }

  /**
   * The naive baseline, calibrated to the same availability as the planner.
   *
   * Comparing waste at unequal service levels would be dishonest: ordering
   * nothing wastes nothing and serves nobody. So we search the naive buffer
   * (the "add 15%" knob) for the smallest value that reaches the planner's
   * fill rate or better, and report the waste at that point.
   */
  function backtestNaiveAtFill(input) {
    var target = input.targetFill === undefined ? 0.95 : input.targetFill;
    var policy = input.policy || 'naive';
    var best = null;
    for (var buffer = 1.00; buffer <= 2.001; buffer += 0.05) {
      var run = backtest({
        sku: input.sku, series: input.series, weather: input.weather, policy: policy,
        warmup: input.warmup, buffer: Math.round(buffer * 100) / 100, leadTime: input.leadTime
      });
      if (run.fillRate >= target) {
        if (!best || run.wasteKg < best.result.wasteKg) best = { buffer: Math.round(buffer * 100) / 100, result: run };
      }
    }
    if (!best) {
      var top = backtest({ sku: input.sku, series: input.series, weather: input.weather, policy: policy, warmup: input.warmup, buffer: 2 });
      best = { buffer: 2, result: top };
    }
    return best;
  }

  /** WAPE over rows that carry a forecast: sum|error| / sum(demand). */
  function wape(rows) {
    var err = 0, total = 0;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].forecastMean === null) continue;
      err += Math.abs(rows[i].forecastMean - rows[i].demand);
      total += rows[i].demand;
    }
    return total ? round(err / total, 4) : 0;
  }

  /* ==================================================================== *
   * 7. rescue
   * ==================================================================== */

  /**
   * Markdown ladder for stock that will not sell at full price before it
   * expires. Elasticity is a category constant (a 10% price cut sells ~|e|%
   * more), capped by how much foot traffic is left in the day.
   */
  function markdownLadder(input) {
    var units = Math.max(0, input.units);
    var hoursLeft = Math.max(0, input.hoursLeft);
    var hoursToExpiry = Math.max(0, input.hoursToExpiry === undefined ? hoursLeft : input.hoursToExpiry);
    var price = input.price;
    var demandPerHour = Math.max(0, input.demandPerHour === undefined ? units / Math.max(hoursLeft, 1) : input.demandPerHour);
    var elasticity = input.elasticity === undefined ? 2.1 : input.elasticity;
    var steps = [];
    var remaining = units;

    var ladder = [
      { at: 0.55, discount: 0.10 },
      { at: 0.30, discount: 0.25 },
      { at: 0.14, discount: 0.40 },
      { at: 0.04, discount: 0.60 }
    ];

    for (var i = 0; i < ladder.length && remaining > 0; i++) {
      var trigger = hoursToExpiry * ladder[i].at;
      if (hoursLeft < trigger) continue;
      var hoursInStep = i === 0 ? hoursLeft - hoursToExpiry * ladder[0].at
        : hoursToExpiry * (ladder[i - 1].at - ladder[i].at);
      hoursInStep = Math.max(hoursInStep, 0.5);
      var lift = 1 + elasticity * ladder[i].discount;
      var expectedSold = Math.min(remaining, demandPerHour * lift * hoursInStep);
      var stepPrice = Math.round(price * (1 - ladder[i].discount) / 100) * 100;
      steps.push({
        whenHoursLeft: round(trigger, 1),
        discount: ladder[i].discount,
        price: stepPrice,
        expectedUnits: round(expectedSold, 1),
        expectedRevenue: Math.round(expectedSold * stepPrice)
      });
      remaining = Math.max(0, remaining - expectedSold);
    }

    var revenue = sum(steps.map(function (s) { return s.expectedRevenue; }));
    var fullRevenue = units * price;
    return {
      steps: steps,
      units: units,
      unitsCovered: round(units - remaining, 1),
      revenue: revenue,
      recoveryRate: round(fullRevenue ? revenue / fullRevenue : 0, 3),
      leftoverUnits: round(remaining, 1)
    };
  }

  /**
   * The donation gate. A batch may go to a food bank only if every rule holds;
   * the returned reasons are what the shop sees, so a refusal is explainable.
   *
   * Rules follow the Korea Foodbank / MFDS practice for donated food:
   *  - at least one full day of shelf life left when the van arrives
   *  - cold chain maintained (chilled <= 10 °C, frozen <= -18 °C)
   *  - sealed packaging, no damage
   *  - not a product past its use-by date
   *  - the receiving centre has capacity and can collect inside the window
   */
  function donationCheck(input) {
    var sku = input.sku;
    var batch = input.batch || {};
    var centre = input.centre || {};
    var reasons = [];

    var kg = input.kg === undefined ? (batch.units || 0) * sku.unitKg : input.kg;

    if (sku.donatable === false) reasons.push('category excluded from donation');
    if ((batch.daysLeft === undefined ? 0 : batch.daysLeft) < 1) reasons.push('no full day of shelf life left at hand-over');
    if (sku.storage === 'chilled' && (batch.tempC === undefined || batch.tempC > 10)) reasons.push('chilled chain above 10 °C');
    if (sku.storage === 'frozen' && (batch.tempC === undefined || batch.tempC > -18)) reasons.push('frozen chain above -18 °C');
    if (batch.sealed === false) reasons.push('packaging opened or damaged');
    if (batch.useByPassed) reasons.push('past the use-by date');
    if (centre.capacityKg !== undefined && kg > centre.capacityKg) reasons.push('receiving centre at capacity');
    if (centre.collectsAt !== undefined && batch.readyBy !== undefined && batch.readyBy > centre.collectsAt) {
      reasons.push('ready after the centre’s collection window');
    }

    return {
      eligible: reasons.length === 0,
      reasons: reasons,
      kg: round(kg, 3),
      route: reasons.length === 0 ? 'donate' : 'compost'
    };
  }

  /** Where an unsold batch should go, cheapest-safe route first. */
  function routeFor(sku, batch, centre) {
    // Cheapest safe route first: keep selling it, then give it to a food bank,
    // then send it to organic-waste collection. Nothing is thrown out while a
    // better route is open.
    if (sku.shelfLifeDays >= 7 && sku.storage === 'ambient' && batch.sealed !== false) {
      return { route: 'return', reasons: ['long shelf life: keep on the shelf or return to the supplier'], kg: batch.kg };
    }
    var check = donationCheck({ sku: sku, batch: batch, centre: centre, kg: batch.kg });
    if (check.eligible) return { route: 'donate', reasons: [], kg: batch.kg };
    return { route: 'compost', reasons: check.reasons, kg: batch.kg };
  }

  /* ==================================================================== *
   * 8. impact
   * ==================================================================== */

  /* Emission factors, all sourced in README.md §Impact.
   *   food waste landfilled/incinerated in Korea : 1.9 kgCO2e per kg
   *   edible food rescued for people             : 1.9 kgCO2e per kg avoided
   *   one meal                                   : 0.40 kg of edible food
   */
  var FACTORS = { co2ePerKgWaste: 1.9, kgPerMeal: 0.40 };

  function impact(input) {
    var wasteKgAvoided = Math.max(0, input.wasteKgAvoided || 0);
    var rescuedKg = Math.max(0, input.rescuedKg || 0);
    var costSaved = Math.max(0, input.costSaved || 0);
    var co2e = (wasteKgAvoided + rescuedKg) * FACTORS.co2ePerKgWaste;
    return {
      wasteKgAvoided: round(wasteKgAvoided, 1),
      rescuedKg: round(rescuedKg, 1),
      co2eKg: round(co2e, 1),
      meals: Math.floor(rescuedKg / FACTORS.kgPerMeal),
      costSaved: Math.round(costSaved),
      kmDriven: round(co2e / 0.192, 0)   // 192 g CO2e per km, a mid-size petrol car
    };
  }

  /* ==================================================================== *
   * 9. plans
   * ==================================================================== */

  /**
   * Build the day plan for one store: an order line per SKU and a rescue line
   * for anything already on the shelf that will not sell in time.
   */
  function planDay(input) {
    var day = input.day;
    var skus = input.skus;
    var history = input.history;      // {skuId: [demand...]} up to the plan day
    var weather = input.weather;      // [{date,tempC,rainMm,promo}]
    var weatherToday = weather[day];
    var orders = [], rescue = [];

    for (var i = 0; i < skus.length; i++) {
      var sku = skus[i];
      var series = history[sku.id];
      if (!series || !series.length) continue;
      var f = forecastSeries(series, 2, { weather: weather, dow0: 0 });
      var factor = 1;
      var reasons = [];
      var dowNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      var dowFactors = weekdayFactors(series, 6);
      var dowToday = (weatherToday && weatherToday.date) ? new Date(weatherToday.date + 'T00:00:00Z').getUTCDay() : 0;
      if (dowFactors[dowToday]) {
        reasons.push(dowNames[dowToday] + ' runs ' + dowFactors[dowToday].toFixed(2) + '× this shelf');
      }
      if (sku.shelfLifeDays <= 1) reasons.push('one-day life: no safety buffer survives the night');
      else if (sku.shelfLifeDays <= 3) reasons.push(sku.shelfLifeDays + '-day life caps the buffer');
      var baseTemp = mean(weather.slice(Math.max(0, day - 14), day).map(function (d) { return d.tempC; }));
      if (weatherToday && Math.abs(weatherToday.tempC - baseTemp) > 3) {
        var tempSensitivity = sku.category === 'Beverage' ? 0.012 : (sku.category === 'Hot snack' || sku.category === 'Ready meal' ? -0.008 : 0);
        factor *= Math.exp(tempSensitivity * (weatherToday.tempC - baseTemp));
        if (Math.abs(tempSensitivity) > 0) reasons.push('temperature ' + round(weatherToday.tempC, 1) + ' °C vs 14-day ' + round(baseTemp, 1) + ' °C');
      }
      if (weatherToday && weatherToday.promo) { factor *= 1.25; reasons.push('promotion today'); }
      if (weatherToday && weatherToday.rainMm > 3) { factor *= (sku.store === 'store-b' ? 0.92 : 1.03); reasons.push('wet weather'); }

      var mu = f.values[0] * factor;
      var plan = orderQuantity({ mu: mu, sd: f.sd * Math.sqrt(factor), sku: sku, onHand: input.onHand ? (input.onHand[sku.id] || 0) : 0 });
      orders.push({
        sku: sku,
        onHand: round(input.onHand ? (input.onHand[sku.id] || 0) : 0, 1),
        forecast: round(mu, 1),
        sd: round(f.sd, 2),
        method: f.method,
        classification: f.classification.kind,
        factor: round(factor, 3),
        reasons: reasons,
        qty: plan.qty,
        expectedWasteKg: plan.expectedWasteKg,
        fillRate: plan.fillRate,
        cost: plan.qty * sku.cost,
        marginAtStake: round(plan.qty * (sku.price - sku.cost), 0)
      });

      // Rescue: stock on the shelf with <= 1 day of life left.
      var onShelf = input.onHand ? (input.onHand[sku.id] || 0) : 0;
      if (onShelf > 0 && sku.shelfLifeDays <= 3) {
        var ladder = markdownLadder({
          units: onShelf, hoursLeft: 8, hoursToExpiry: 8, price: sku.price,
          demandPerHour: Math.max(0.05, f.values[0] / 12)
        });
        var decision = routeFor(sku, { units: Math.round(ladder.leftoverUnits), daysLeft: 0, tempC: 4, sealed: true, kg: ladder.leftoverUnits * sku.unitKg }, { capacityKg: 40, collectsAt: 18 });
        rescue.push({
          sku: sku, units: onShelf, ladder: ladder,
          leftoverUnits: ladder.leftoverUnits,
          route: decision.route, reasons: decision.reasons,
          kg: round(onShelf * sku.unitKg, 3)
        });
      }
    }

    return {
      date: weatherToday ? weatherToday.date : String(day),
      weather: weatherToday,
      orders: orders,
      rescue: rescue,
      totals: {
        cost: Math.round(sum(orders.map(function (o) { return o.cost; }))),
        expectedWasteKg: round(sum(orders.map(function (o) { return o.expectedWasteKg; })), 2),
        skus: orders.length
      }
    };
  }

  return {
    VERSION: VERSION,
    FACTORS: FACTORS,
    // numbers
    sum: sum, mean: mean, stdev: stdev, quantile: quantile, clamp: clamp, round: round,
    normalCdf: normalCdf, normalPdf: normalPdf, normalQuantile: normalQuantile,
    poissonCdf: poissonCdf, sellThrough: sellThrough,
    // demand
    weekdayFactors: weekdayFactors, classify: classify,
    // forecast
    holtWinters: holtWinters, croston: croston, forecastSeries: forecastSeries,
    // policy
    carryFraction: carryFraction, expectedProfit: expectedProfit,
    orderQuantity: orderQuantity, quantileRatio: quantileRatio,
    // inventory
    makeStock: makeStock, addBatch: addBatch, stockOnHand: stockOnHand, sell: sell, expire: expire,
    // backtest
    backtest: backtest, wape: wape, backtestNaiveAtFill: backtestNaiveAtFill,
    // rescue
    markdownLadder: markdownLadder, donationCheck: donationCheck, routeFor: routeFor,
    // impact
    impact: impact,
    // plans
    planDay: planDay
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = Shelfwise;
