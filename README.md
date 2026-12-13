# Shelfwise

**Order what sells. Rescue what doesn't.**

Shelfwise is a shelf-life-aware ordering and rescue planner for small food shops. It reads a shop's sales history, tells the shopkeeper what to order tomorrow and why, and then gives the food that will not sell a way out — a markdown ladder, a food bank, or a bin, in that order.

Built for **Arbiter Hacks V1**, Theme Track: *Rethinking Waste*. Live app: **https://kim006z.github.io/shelfwise/**

---

## The problem

A small shop throwing food away is not careless. It is making a bet every morning with no information: how much of something that goes off tomorrow will sell today? Most shops bet by habit — the same order as last week, plus a buffer. The buffer protects the shelf; it is paid for in the bin. Order too little and the shelf is empty by six, which customers forgive less than a discount.

The waste is not a rounding error. Roughly a third of the food produced for people is never eaten, and retail is where perfectly edible food becomes waste on a schedule: the product is fine, the date is not. Nothing about that needs a new material or a new machine. It needs a number, decided one day earlier, and a route for the food that lost.

## What Shelfwise does

1. **Tomorrow's order, per SKU.** A seasonal Poisson regression (day of week, temperature, rain, promotion) competes with Holt-Winters, Croston and a seasonal baseline; the model that predicts best on a held-out quarter of that SKU's own history wins. The order is a service-level quantile of that forecast, scaled by how much of an unsold unit survives to tomorrow and by how thin the margin is, minus what is already on the shelf.
2. **A rescue route for what still will not sell.** Late in the day, every batch with two days or less left gets a markdown ladder timed to the hours remaining, then the food-bank gate (a full day of shelf life at hand-over, cold chain held, packaging sealed, capacity and collection window checked), then return-to-supplier or compost. Refusals carry their reasons.
3. **A measurement you can argue with.** Sixteen weeks of trading replayed twice, on identical demand, with the baseline calibrated per SKU to the planner's own fill rate — so nobody wins by serving fewer customers.

## The numbers

From `tools/benchmark.py` over the bundled data (three shops, 60 SKUs, 113 replayed days, 84,703 units of demand, service level 95%):

| | Usual ordering | Shelfwise |
|---|---|---|
| Food binned | 951.7 kg | **505.6 kg** (−46.9%) |
| Availability (fill rate) | 97.2% | 97.1% |
| Rescued through markdown | — | 117.8 kg (₩1,201,258 of price kept) |
| Donated to a food bank | — | 17.2 kg (42 meals) |

At the 90% service level: 420.1 kg binned against 817.4 kg at 96.0% availability — **48.6% less food in the bin**. At 97%: 566.9 kg against 1,028.2 kg. The trade-off is real and exposed rather than hidden: a shop that promises more availability has to hold more stock, and Shelfwise wastes less at every point on that curve.

Avoiding and diverting that food keeps roughly **1,100 kg CO₂e** out of the air over those sixteen weeks (`docs/benchmark.md`).

Per-product, the biggest wins are where waste is concentrated — one-day fresh lines. Bulgogi lunch boxes: 277 kg binned under usual ordering, 135 kg under Shelfwise, at the same 95% availability. A 30-day cheese stick is ordered almost identically by both, because the shelf life is not the risk.

## Run it

```bash
git clone https://github.com/kim006z/shelfwise.git
cd shelfwise
python3 -m http.server 8000      # then open http://localhost:8000
```

No build step, no server-side code, no API keys. The page loads three JSON files and `src/engine.js`.

```bash
python3 tests/run_tests.py --data   # 97 engine tests against the shipped file
python3 tools/benchmark.py          # regenerate the numbers above
python3 tools/make_data.py          # regenerate the demo dataset (seeded, reproducible)
```

## How it is built

```
index.html              the four screens: today's order, rescue queue, replay, method
src/engine.js           every decision: forecast, policy, FEFO inventory, rescue, impact
src/app.js              rendering, scenarios, charts (SVG, no chart library)
src/style.css           one stylesheet
data/skus.json          60 products across three shops
data/history.json       141 days of demand, weather and promotions, seeded
data/benchmark.json     the 113-day replay, precomputed (the browser never refits 40,000 models)
tests/test_core.js      97 tests, run against src/engine.js through QuickJS
tests/test_data.py      dataset integrity and reproducibility
tools/make_data.py      the demand generator
tools/benchmark.py      the replay and the tables in this README
```

`src/engine.js` is pure: no I/O, no clock, no randomness. The same file runs in the browser and in the test harness, which is why the tests can be trusted as statements about what ships.

### The engine, in four parts

**Forecast.** `poissonGlm()` fits `log λ = dow + β·temp + β·rain + β·promo` by IRLS with a tiny ridge term, and estimates overdispersion from the Pearson statistic. `holtWinters()` handles damped trend with multiplicative weekly seasonality. `croston()` handles the slow movers whose zeros are not demand. `forecastSeries()` fits all of them plus a seasonal-naive incumbent, scores each on the last quarter of the history, and keeps the winner — with its own residual spread carried into the order.

**Policy.** `orderQuantity()` sizes the day: `q = μ + z(service level)·safety·σ`, where `safety` shrinks for a one-day product (an unsold lunch box is a total loss) and for a thin margin, and stock on the shelf is subtracted first. A stability rule then pulls the plan toward the trailing weekly rate: a plan that swings 40% a day is a plan a shop cannot execute, and the swing in the wrong direction costs food.

**Inventory.** Batches with an expiry day, sold first-expired-first-out, expired at the end of the day. The replay is a faithful, boring loop — which is the point, because the comparison has to be fair.

**Rescue.** `markdownLadder()` prices the hours that are left using a category elasticity and the traffic actually left in the day. `donationCheck()` is the safety gate, with named reasons. `routeFor()` orders the routes by cost and legality. `impact()` converts kilograms to CO₂e, meals and money with the factors listed below.

## Impact: the waste problem, and how to tell whether it worked

**The problem targeted.** Edible food that reaches a shop shelf and then expires there. Not packaging, not transport loss — the last mile, where a shopkeeper decides how much to buy of something that dies tomorrow, and where a marked-down loaf and a donated one are both worth more than a thrown-away one.

**How it would be measured.** Every shop already has the two numbers this needs: units scanned at the till, and kilograms of organic waste collected. Shelfwise adds the missing denominator — the kilograms that *would* have been ordered and binned under the shop's previous ordering habits, on the same demand, which is exactly what `data/benchmark.json` computes. In a pilot the measure would be kilograms of organic waste per ₩1,000 of sales, before and after, with the fill rate reported alongside so that waste cannot be "improved" by running the shelves empty; plus kilograms diverted to a food bank, counted as meals (0.40 kg of edible food per meal), and the markdown revenue kept. A 12-week pilot across 10 shops would need only a POS export and the collection invoices.

## What is real and what is not

- **Synthetic demand.** The 141-day history is generated by `tools/make_data.py` from a demand model with weekday seasonality, temperature response, rain, promotions and Poisson arrival noise, seeded so it reproduces byte for byte. The method is measured honestly against that demand; the absolute tonnes are a demonstration, not a claim about a named shop.
- **Category constants.** Markdown elasticity, carry-over fractions and salvage shares are set per category, not fitted to a chain's price tests. They are documented in `src/engine.js` and are the first thing a pilot would calibrate.
- **No POS integration yet.** The import is a CSV of date, SKU and units — the shape every POS exports — but the connector is not written.
- **No language model.** Deliberate: every number here is reproducible and auditable, and a shopkeeper can be told exactly why an order is 14 and not 20.

## Sources for the conversion factors

- Food waste emissions: 1.9 kg CO₂e per kg of food waste landfilled or incinerated (the figure used by Korea's food-waste accounting and consistent with IPCC waste-sector defaults for food).
- A meal: 0.40 kg of edible food per served meal (food-bank meal-equivalence convention).
- Passenger car: 192 g CO₂e per km, for the "km driven" equivalence in the app.

## Next

Per-shop elasticity learned from its own markdown history; cold-chain sensor input instead of an assumed temperature; a supplier-side view of the same forecast so the van stops bringing what the shelf will not sell; and a food-bank matching layer that routes a shop's surplus to the nearest kitchen that can take it tonight.

---

Built by **Junghyun Kim** (@kim006z) — 호서대학교. MIT licensed.
