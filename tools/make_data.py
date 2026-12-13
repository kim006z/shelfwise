#!/usr/bin/env python3
"""Generate the bundled demo dataset for Shelfwise.

The dataset is synthetic but not arbitrary: every series is drawn from a
published-shape demand model (weekday seasonality, temperature response,
promotion lift, Poisson arrival noise) so that the planning problem has the
properties real retailers face — noisy, censored in practice, and heavily
seasonal by day of week.

    python3 tools/make_data.py           # writes data/skus.json + data/history.json

Everything is seeded, so re-running the script reproduces the committed files
byte for byte. `tests/test_data.py` checks that.
"""

from __future__ import annotations

import json
import math
import pathlib
import random
from datetime import date, timedelta

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

SEED = 20261214
START = date(2026, 8, 1)
DAYS = 141                     # 2026-08-01 .. 2026-12-19

# (id, name, category, storage, shelf life days, unit kg, cost KRW, price KRW,
#  base demand units/day, weekday shape, temp response °C^-1, donatable)
SKUS = [
    # ---- store-a: Haneul 24, a 24-hour convenience store
    ("A01", "Kimchi triangle gimbap",   "Ready meal", "chilled",  1, 0.11,  760, 1300, 26, "convenience", -0.010, True),
    ("A02", "Tuna-mayo gimbap",         "Ready meal", "chilled",  1, 0.12,  780, 1400, 22, "convenience", -0.010, True),
    ("A03", "Bulgogi lunch box",        "Ready meal", "chilled",  1, 0.38, 2600, 4200, 14, "convenience", -0.008, True),
    ("A04", "Fried-rice lunch box",     "Ready meal", "chilled",  1, 0.36, 2400, 4000, 12, "convenience", -0.008, True),
    ("A05", "Egg sandwich",             "Deli",       "chilled",  2, 0.16,  980, 1800, 18, "convenience",  0.000, True),
    ("A06", "Ham & cheese sandwich",    "Deli",       "chilled",  2, 0.17, 1100, 2000, 15, "convenience",  0.000, True),
    ("A07", "Chicken caesar salad",     "Deli",       "chilled",  2, 0.24, 2200, 3900,  9, "convenience",  0.004, True),
    ("A08", "Pizza slice",              "Hot snack",  "chilled",  2, 0.13,  900, 1700, 11, "convenience", -0.004, True),
    ("A09", "Baked hotdog",             "Hot snack",  "chilled",  2, 0.14,  850, 1600, 13, "convenience", -0.004, True),
    ("A10", "Croissant",                "Bakery",     "ambient",  3, 0.07,  600, 1500, 12, "convenience",  0.000, True),
    ("A11", "Banana milk 240 ml",       "Dairy",      "chilled",  7, 0.28,  800, 1500, 17, "convenience",  0.008, True),
    ("A12", "White milk 900 ml",        "Dairy",      "chilled", 10, 0.95, 1900, 3200,  8, "convenience",  0.006, True),
    ("A13", "Plain yogurt 85 g",        "Dairy",      "chilled", 14, 0.09,  700, 1400, 10, "convenience",  0.004, True),
    ("A14", "Pudding cup",              "Dairy",      "chilled",  7, 0.12,  750, 1500,  7, "convenience",  0.004, True),
    ("A15", "Tofu pack 300 g",          "Dairy",      "chilled", 10, 0.32, 1200, 2100,  6, "convenience",  0.002, True),
    ("A16", "Iced Americano cup",       "Beverage",   "chilled",  5, 0.45,  900, 2500, 19, "convenience",  0.014, True),
    ("A17", "Energy drink 250 ml",      "Beverage",   "ambient",180, 0.26,  900, 2000, 14, "convenience",  0.012, True),
    ("A18", "Single banana",            "Produce",    "ambient",  4, 0.12,  350,  900, 16, "convenience",  0.002, True),
    ("A19", "Cheese stick",             "Snack",      "chilled", 30, 0.02,  450, 1000, 21, "convenience",  0.000, True),
    ("A20", "Boiled egg",               "Snack",      "chilled",  7, 0.06,  400,  800, 15, "convenience",  0.000, True),

    # ---- store-b: Miro Café, a university-campus café
    ("B01", "Club sandwich",            "Deli",       "chilled",  2, 0.22, 2400, 4500, 15, "cafe",        0.002, True),
    ("B02", "Bagel + cream cheese",     "Bakery",     "ambient",  2, 0.13, 1100, 2500, 18, "cafe",        0.000, True),
    ("B03", "Butter croissant",         "Bakery",     "ambient",  2, 0.08,  700, 1800, 22, "cafe",        0.000, True),
    ("B04", "Blueberry muffin",         "Bakery",     "ambient",  3, 0.10,  800, 2000, 14, "cafe",        0.000, True),
    ("B05", "Cream cheese bun",         "Bakery",     "ambient",  3, 0.11,  850, 2200, 11, "cafe",       -0.002, True),
    ("B06", "Chocolate brownie",        "Bakery",     "ambient",  5, 0.09,  950, 2300,  9, "cafe",        0.000, True),
    ("B07", "Seasonal fruit cake",      "Bakery",     "chilled",  4, 0.16, 2100, 4800,  6, "cafe",        0.000, True),
    ("B08", "Yogurt granola cup",       "Dairy",      "chilled",  3, 0.20, 1400, 2900, 12, "cafe",        0.006, True),
    ("B09", "Caesar salad bowl",        "Deli",       "chilled",  2, 0.28, 2600, 4900, 10, "cafe",        0.004, True),
    ("B10", "Tomato soup 350 ml",       "Ready meal", "chilled",  5, 0.38, 1200, 2600,  8, "cafe",       -0.010, True),
    ("B11", "Fresh orange juice 350 ml","Beverage",   "chilled",  4, 0.38, 1300, 3000, 16, "cafe",        0.012, True),
    ("B12", "Cold brew bottle",         "Beverage",   "chilled",  7, 0.40, 1200, 3000, 19, "cafe",        0.014, True),
    ("B13", "Oat milk 1 L",             "Dairy",      "chilled", 14, 1.03, 2600, 4600,  5, "cafe",        0.004, True),
    ("B14", "Ham & egg baguette",       "Deli",       "chilled",  2, 0.21, 1900, 3800, 13, "cafe",        0.000, True),
    ("B15", "Fruit cup",                "Produce",    "chilled",  2, 0.25, 1500, 3300,  9, "cafe",        0.008, True),
    ("B16", "Cookie (2 pc)",            "Bakery",     "ambient", 14, 0.05,  600, 1500, 17, "cafe",        0.000, True),
    ("B17", "Matcha latte bottle",      "Beverage",   "chilled",  7, 0.42, 1400, 3200, 11, "cafe",        0.010, True),
    ("B18", "Egg tart",                 "Bakery",     "chilled",  3, 0.07,  800, 1900, 12, "cafe",        0.000, True),
    ("B19", "Chicken wrap",             "Deli",       "chilled",  2, 0.24, 2300, 4400, 10, "cafe",       -0.002, True),
    ("B20", "Rice porridge cup",        "Ready meal", "chilled",  3, 0.30, 1100, 2400,  7, "cafe",        0.002, True),

    # ---- store-c: Bom Bakery, a neighbourhood bakery
    ("C01", "Milk bread loaf",          "Bakery",     "ambient",  3, 0.35, 1400, 3500, 13, "bakery",      0.000, True),
    ("C02", "Whole-wheat loaf",         "Bakery",     "ambient",  3, 0.38, 1600, 3900,  8, "bakery",      0.000, True),
    ("C03", "Baguette",                 "Bakery",     "ambient",  2, 0.25,  900, 2500, 15, "bakery",      0.000, True),
    ("C04", "Croissant (plain)",        "Bakery",     "ambient",  2, 0.08,  600, 2000, 24, "bakery",      0.000, True),
    ("C05", "Pain au chocolat",         "Bakery",     "ambient",  2, 0.09,  700, 2300, 18, "bakery",      0.000, True),
    ("C06", "Cream bun",                "Bakery",     "ambient",  2, 0.10,  750, 2200, 16, "bakery",     -0.002, True),
    ("C07", "Red-bean bun",             "Bakery",     "ambient",  2, 0.11,  800, 2300, 14, "bakery",     -0.002, True),
    ("C08", "Castella 500 g",           "Bakery",     "ambient",  5, 0.55, 3200, 7000,  5, "bakery",      0.000, True),
    ("C09", "Sandwich loaf cake",       "Bakery",     "chilled",  4, 0.30, 1800, 4200,  6, "bakery",      0.000, True),
    ("C10", "Fresh cream cake",         "Bakery",     "chilled",  2, 0.65, 6500, 14000, 3, "bakery",      0.000, True),
    ("C11", "Cheese tart",              "Bakery",     "chilled",  3, 0.08,  900, 2500, 11, "bakery",      0.000, True),
    ("C12", "Butter cookie box",        "Bakery",     "ambient", 21, 0.20, 2200, 5500,  7, "bakery",      0.000, True),
    ("C13", "Milk 1 L",                 "Dairy",      "chilled", 10, 1.05, 1900, 3400,  9, "bakery",      0.004, True),
    ("C14", "Yuja tea jar 200 g",       "Beverage",   "ambient", 60, 0.22, 2800, 6500,  3, "bakery",      0.002, True),
    ("C15", "Sweet potato latte mix",   "Beverage",   "ambient", 90, 0.18, 1500, 4000,  4, "bakery",      0.006, True),
    ("C16", "Egg salad sandwich",       "Deli",       "chilled",  2, 0.18, 1500, 3500, 10, "bakery",      0.000, True),
    ("C17", "Fruit jam roll",           "Bakery",     "chilled",  3, 0.22, 1600, 3900,  6, "bakery",      0.000, True),
    ("C18", "Bagel (plain)",            "Bakery",     "ambient",  2, 0.12,  650, 2000, 13, "bakery",      0.000, True),
    ("C19", "Cinnamon roll",            "Bakery",     "ambient",  2, 0.10,  800, 2400, 12, "bakery",     -0.002, True),
    ("C20", "Milk pudding jar",         "Dairy",      "chilled",  4, 0.14,  900, 2400,  8, "bakery",      0.004, True),
]

STORES = [
    {"id": "store-a", "name": "Haneul 24", "city": "Bucheon", "type": "Convenience store",
     "note": "24-hour store, 20 chilled/ambient SKUs, two deliveries a day"},
    {"id": "store-b", "name": "Miro Café", "city": "Asan", "type": "Campus café",
     "note": "University campus café, weekday-heavy demand, weekend troughs"},
    {"id": "store-c", "name": "Bom Bakery", "city": "Cheonan", "type": "Neighbourhood bakery",
     "note": "Single-oven bakery, morning-heavy demand, fresh-baked shelf life of 2-3 days"},
]

# Day-of-week multipliers, Monday first. Shapes come from retail waste studies:
# convenience peaks Fri/Sat, cafés fall away at the weekend, bakeries peak at
# the weekend when families buy.
SHAPES = {
    "convenience": [0.94, 0.93, 0.96, 1.02, 1.16, 1.21, 0.94],
    "cafe":        [1.12, 1.14, 1.10, 1.05, 0.98, 0.62, 0.58],
    "bakery":      [0.88, 0.90, 0.94, 1.00, 1.15, 1.38, 1.28],
}


def day_shape(shape: list[float], d: date) -> float:
    return shape[d.weekday()]


def weather(rng: random.Random) -> list[dict]:
    """Seasonal temperature curve plus rain, over the 141 days."""
    out = []
    for i in range(DAYS):
        d = START + timedelta(days=i)
        # August ~29 °C falling to ~1 °C by mid-December
        season = math.cos((i / 365.0) * 2 * math.pi) * 14.0
        temp = 15.0 + season + rng.gauss(0, 2.0)
        rain = 0.0
        if rng.random() < 0.19:
            rain = round(abs(rng.gauss(9, 7)), 1)
        # Promotions fall on any weekday. Restricting them to Fri/Sat would
        # make the promotion effect indistinguishable from the weekend effect —
        # the regression would then read a 1.35x lift as 2.6x.
        promo = rng.random() < 0.09
        out.append({"date": d.isoformat(), "tempC": round(temp, 1), "rainMm": rain, "promo": promo})
    return out


def poisson(rng: random.Random, lam: float) -> int:
    """Knuth's method; lam stays small enough for this to be fast."""
    if lam <= 0:
        return 0
    limit, k, p = math.exp(-lam), 0, 1.0
    while True:
        p *= rng.random()
        if p <= limit:
            return k
        k += 1


def build() -> tuple[dict, dict]:
    rng = random.Random(SEED)
    days = weather(rng)
    skus = []
    demand: dict[str, list[int]] = {}

    for (sid, name, cat, storage, life, kg, cost, price, base, shape, tempref, donatable) in SKUS:
        store = "store-" + sid[0].lower()
        skus.append({
            "id": sid, "store": store, "name": name, "category": cat, "storage": storage,
            "shelfLifeDays": life, "unitKg": kg, "cost": cost, "price": price,
            "baseDemand": base, "allergens": [], "donatable": donatable,
        })
        profile = SHAPES[shape]
        series = []
        trend = rng.uniform(-0.12, 0.16)          # slow drift over the window
        for i, day in enumerate(days):
            dow = date.fromisoformat(day["date"]).weekday()
            lam = base * profile[dow] * (1 + trend * (i / DAYS))
            lam *= math.exp(tempref * (day["tempC"] - 18.0))
            if day["rainMm"] > 0:
                lam *= 0.92 if shape == "cafe" else 1.04
            if day["promo"]:
                lam *= 1.35
            # A shop-level day effect: the same weekday is never identical.
            lam *= rng.uniform(0.9, 1.1)
            series.append(poisson(rng, max(lam, 0.0)))
        demand[sid] = series

    sku_doc = {
        "generated": "2026-12-14",
        "license": "synthetic demo data, generated by tools/make_data.py (seed %d)" % SEED,
        "skus": skus,
    }
    hist_doc = {
        "generated": "2026-12-14",
        "startDate": START.isoformat(),
        "days": days,
        "stores": STORES,
        "demand": demand,
    }
    return sku_doc, hist_doc


def main() -> None:
    sku_doc, hist_doc = build()
    DATA.mkdir(parents=True, exist_ok=True)
    (DATA / "skus.json").write_text(json.dumps(sku_doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    (DATA / "history.json").write_text(json.dumps(hist_doc, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    total = sum(sum(v) for v in hist_doc["demand"].values())
    print(f"wrote {len(sku_doc['skus'])} SKUs, {DAYS} days, {total:,} units of demand")


if __name__ == "__main__":
    main()
