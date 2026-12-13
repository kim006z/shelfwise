#!/usr/bin/env python3
"""Replay the ordering policies over all three stores and write the results.

The app never runs the 42-day replay in the browser: it would mean refitting a
regression forty thousand times. This script runs it once, offline, and writes
`data/benchmark.json`, which the Backtest tab reads. Everything in that file is
reproducible with:

    python3 tools/benchmark.py            # table for humans
    python3 tools/benchmark.py --write    # rewrite data/benchmark.json

The interesting number is not "less waste" but "less waste *at the same
availability*": for every SKU the baseline is calibrated to the fill rate the
planner actually achieves, so neither side can win by serving fewer customers.
"""
from __future__ import annotations

import json
import pathlib
import sys

import quickjs

ROOT = pathlib.Path(__file__).resolve().parent.parent
ENGINE = ROOT / "src" / "engine.js"
SKUS = ROOT / "data" / "skus.json"
HISTORY = ROOT / "data" / "history.json"
OUT = ROOT / "data" / "benchmark.json"

LEVELS = [0.90, 0.95, 0.97]
WARMUP = 28
SMOOTHING = 0.5

JS = r"""
(function (payload) {
  var skus = payload.skus, days = payload.days, demand = payload.demand, stores = payload.stores;
  var level = payload.level, warmup = payload.warmup, smoothing = payload.smoothing;
  var out = { level: level, stores: [], totals: {} };
  var T = {
    demand: 0, soldSmart: 0, soldBase: 0,
    binnedSmart: 0, binnedBase: 0,
    rescuedKg: 0, donatedKg: 0, markdownKg: 0, markdownRevenue: 0,
    orderedSmart: 0, orderedBase: 0, skus: 0
  };
  var daily = {};
  for (var s = 0; s < stores.length; s++) {
    var store = stores[s];
    var storeTotals = { demand: 0, soldSmart: 0, soldBase: 0, binnedSmart: 0, binnedBase: 0,
                        rescuedKg: 0, donatedKg: 0, markdownRevenue: 0, orderedSmart: 0, orderedBase: 0 };
    var rows = [];
    for (var i = 0; i < skus.length; i++) {
      var sku = skus[i];
      if (sku.store !== store.id) continue;
      var series = demand[sku.id];
      var smart = Shelfwise.backtest({ sku: sku, series: series, weather: days, policy: 'shelfwise',
                                       warmup: warmup, smoothing: smoothing, serviceLevel: level });
      var base = Shelfwise.backtestNaiveAtFill({ sku: sku, series: series, weather: days, warmup: warmup,
                                                 targetFill: smart.fillRate, policy: 'naive' });
      var live = smart.rows.slice(warmup);
      var baseLive = base.result.rows.slice(warmup);
      for (var d = 0; d < live.length; d++) {
        var key = live[d].date;
        if (!daily[key]) daily[key] = { date: key, smart: 0, base: 0 };
        daily[key].smart += live[d].binnedUnits * sku.unitKg;
        daily[key].base += baseLive[d].binnedUnits * sku.unitKg;
      }
      rows.push({
        id: sku.id, name: sku.name, category: sku.category, shelfLifeDays: sku.shelfLifeDays,
        demand: smart.demand, binnedSmart: smart.wasteKg, binnedBase: base.result.wasteKg,
        fillSmart: smart.fillRate, fillBase: base.result.fillRate, baseBuffer: base.buffer,
        rescuedKg: smart.rescuedKg, donatedKg: smart.donatedKg,
        markdownRevenue: smart.markdownRevenue, valueKg: Math.round(smart.demand * sku.unitKg * 10) / 10,
        remaining: live.length ? live[live.length - 1].remaining : 0,
        forecastMethod: null
      });
      storeTotals.demand += smart.demand;
      storeTotals.soldSmart += smart.sold;
      storeTotals.soldBase += base.result.sold;
      storeTotals.binnedSmart += smart.wasteKg;
      storeTotals.binnedBase += base.result.wasteKg;
      storeTotals.rescuedKg += smart.rescuedKg;
      storeTotals.donatedKg += smart.donatedKg;
      storeTotals.markdownRevenue += smart.markdownRevenue;
      storeTotals.orderedSmart += smart.orderedUnits;
      storeTotals.orderedBase += base.result.orderedUnits;
    }
    storeTotals.fillSmart = round4(storeTotals.demand ? storeTotals.soldSmart / storeTotals.demand : 1);
    storeTotals.fillBase = round4(storeTotals.demand ? storeTotals.soldBase / storeTotals.demand : 1);
    storeTotals.cutPct = storeTotals.binnedBase ? round4(1 - storeTotals.binnedSmart / storeTotals.binnedBase) : 0;
    out.stores.push({ id: store.id, name: store.name, type: store.type, totals: storeTotals, skus: rows });
    T.demand += storeTotals.demand; T.soldSmart += storeTotals.soldSmart; T.soldBase += storeTotals.soldBase;
    T.binnedSmart += storeTotals.binnedSmart; T.binnedBase += storeTotals.binnedBase;
    T.rescuedKg += storeTotals.rescuedKg; T.donatedKg += storeTotals.donatedKg;
    T.markdownRevenue += storeTotals.markdownRevenue;
    T.orderedSmart += storeTotals.orderedSmart; T.orderedBase += storeTotals.orderedBase;
    T.skus += rows.length;
  }
  function round4(x) { return Math.round(x * 10000) / 10000; }
  var dates = Object.keys(daily).sort();
  out.daily = dates.map(function (k) { return { date: k, smart: Math.round(daily[k].smart * 100) / 100, base: Math.round(daily[k].base * 100) / 100 }; });
  T.fillSmart = round4(T.demand ? T.soldSmart / T.demand : 1);
  T.fillBase = round4(T.demand ? T.soldBase / T.demand : 1);
  T.cutPct = round4(T.binnedBase ? 1 - T.binnedSmart / T.binnedBase : 0);
  T.windowDays = out.stores.length && out.stores[0].skus.length ? (days.length - warmup) : 0;
  out.totals = T;
  out.window = { start: dates[0], end: dates[dates.length - 1], days: dates.length };
  return JSON.stringify(out);
})(SW_DATA)
"""


def run_level(skus, history, level):
    ctx = quickjs.Context()
    ctx.eval(str(ENGINE.read_text(encoding="utf-8")))
    ctx.eval("var SW_DATA = " + json.dumps({
        "skus": skus, "days": history["days"], "demand": history["demand"],
        "stores": history["stores"], "level": level, "warmup": WARMUP, "smoothing": SMOOTHING,
    }) + ";")
    return json.loads(ctx.eval(JS))


def main(argv: list[str]) -> int:
    skus = json.loads(SKUS.read_text(encoding="utf-8"))["skus"]
    history = json.loads(HISTORY.read_text(encoding="utf-8"))

    doc = {
        "generated": "2026-12-14",
        "note": "replayed by tools/benchmark.py over the bundled data; "
                "the baseline is calibrated per SKU to the planner's own fill rate",
        "warmupDays": WARMUP,
        "smoothing": SMOOTHING,
        "levels": {},
    }
    for level in LEVELS:
        result = run_level(skus, history, level)
        doc["levels"]["%.2f" % level] = result
        t = result["totals"]
        print(f"service level {level:.2f}: binned {t['binnedSmart']:7.1f} kg vs {t['binnedBase']:7.1f} kg "
              f"({t['cutPct']*100:.1f}% less)  fill {t['fillSmart']*100:.1f}% vs {t['fillBase']*100:.1f}%  "
              f"rescued {t['rescuedKg']:.1f} kg, donated {t['donatedKg']:.1f} kg, "
              f"markdown revenue {t['markdownRevenue']:,} KRW")

    headline = doc["levels"]["0.95"]
    t = headline["totals"]
    doc["headline"] = {
        "days": headline["window"]["days"],
        "demandUnits": t["demand"],
        "fillSmart": t["fillSmart"],
        "fillBase": t["fillBase"],
        "binnedSmartKg": round(t["binnedSmart"], 1),
        "binnedBaseKg": round(t["binnedBase"], 1),
        "cutPct": round(t["cutPct"] * 100, 1),
        "rescuedKg": round(t["rescuedKg"], 1),
        "donatedKg": round(t["donatedKg"], 1),
        "meals": int(t["donatedKg"] / 0.40),
        "co2eKg": round((t["binnedBase"] - t["binnedSmart"] + t["rescuedKg"]) * 1.9, 1),
        "markdownRevenue": t["markdownRevenue"],
        "orderedUnitsSmart": t["orderedSmart"],
        "orderedUnitsBase": t["orderedBase"],
        "skus": t["skus"],
    }

    if "--write" in argv:
        OUT.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        print(f"wrote {OUT} ({OUT.stat().st_size / 1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
