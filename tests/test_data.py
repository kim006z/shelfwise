#!/usr/bin/env python3
"""Dataset integrity: shapes, ranges, and that the committed files regenerate.

The demo data is the only "external" input in the project, so it gets its own
checks: every SKU has a series of the right length, values are non-negative
integers, the shops and SKUs agree, and running the generator again reproduces
exactly the files in the repository.

    python3 tests/test_data.py
"""
from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import make_data  # noqa: E402

failures: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if condition:
        print(f"ok   {name}")
    else:
        failures.append(name)
        print(f"FAIL {name}" + (f"\n     {detail}" if detail else ""))


def main() -> int:
    skus = json.loads((ROOT / "data" / "skus.json").read_text(encoding="utf-8"))
    history = json.loads((ROOT / "data" / "history.json").read_text(encoding="utf-8"))

    items = skus["skus"]
    check("60 products are shipped", len(items) == 60, str(len(items)))
    check("every product has unique id", len({s["id"] for s in items}) == len(items))
    check("three shops exist", len(history["stores"]) == 3)
    check("every product belongs to a shipped shop",
          {s["store"] for s in items} <= {st["id"] for st in history["stores"]})
    check("141 days of history", len(history["days"]) == 141, str(len(history["days"])))
    check("every product has a demand series", set(history["demand"]) == {s["id"] for s in items})

    bad_length = [k for k, v in history["demand"].items() if len(v) != len(history["days"])]
    check("every series is a full-length series", not bad_length, str(bad_length[:5]))

    bad_values = [k for k, v in history["demand"].items()
                  if any((not isinstance(x, int)) or x < 0 for x in v)]
    check("demand is non-negative integers", not bad_values, str(bad_values[:5]))

    check("shelf life is at least a day", all(s["shelfLifeDays"] >= 1 for s in items))
    check("price is above cost", all(s["price"] > s["cost"] for s in items))
    check("unit weight is plausible", all(0 < s["unitKg"] <= 1.5 for s in items))
    check("weather rows carry temperature, rain and promotion",
          all({"tempC", "rainMm", "promo"} <= set(d) for d in history["days"]))
    check("promotions are a small share of days",
          sum(1 for d in history["days"] if d["promo"]) / len(history["days"]) < 0.12)

    total = sum(sum(v) for v in history["demand"].values())
    check("the dataset is substantial", total > 80_000, f"{total:,} units")

    regenerated_skus, regenerated_history = make_data.build()
    check("the generator reproduces skus.json", regenerated_skus == skus)
    check("the generator reproduces history.json", regenerated_history == history)

    print(f"\n{'all checks passed' if not failures else str(len(failures)) + ' failed'}")
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
