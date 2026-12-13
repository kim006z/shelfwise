#!/usr/bin/env python3
"""Run the Shelfwise engine test suite without Node.

QuickJS embeds the exact JavaScript that ships in the browser, so the tests
exercise `src/engine.js` itself rather than a Python re-implementation of it.

    python3 tests/run_tests.py            # engine suite
    python3 tests/run_tests.py --data     # engine suite + the 60-SKU backtest
"""
from __future__ import annotations

import json
import pathlib
import sys

try:
    import quickjs
except ImportError:  # pragma: no cover
    sys.exit("quickjs is not installed: pip install quickjs")

ROOT = pathlib.Path(__file__).resolve().parent.parent
ENGINE = ROOT / "src" / "engine.js"
TESTS = ROOT / "tests" / "test_core.js"
SKUS = ROOT / "data" / "skus.json"
HISTORY = ROOT / "data" / "history.json"


def load_dataset(ctx) -> None:
    skus = json.loads(SKUS.read_text(encoding="utf-8"))
    history = json.loads(HISTORY.read_text(encoding="utf-8"))
    payload = {"skus": skus["skus"], "days": history["days"], "demand": history["demand"],
               "stores": history["stores"]}
    ctx.eval("var SW_DATA = " + json.dumps(payload) + ";")


def main(argv: list[str]) -> int:
    ctx = quickjs.Context()
    ctx.eval("var console = { log: function () {}, error: function () {} };")
    ctx.eval(str(ENGINE.read_text(encoding="utf-8")))
    if "--data" in argv:
        load_dataset(ctx)
    ctx.eval(str(TESTS.read_text(encoding="utf-8")))
    report = json.loads(ctx.eval("JSON.stringify(globalThis.__shelfwiseResults)"))
    for row in report["results"]:
        mark = "ok  " if row["ok"] else "FAIL"
        print(f"{mark} {row['name']}" + ("" if row["ok"] else f"\n     {row.get('error', '')}"))
    print(f"\n{report['passed']}/{report['total']} passed, {report['failed']} failed")
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
