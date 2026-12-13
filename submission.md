## Inspiration

A small shop throwing food away is not careless. It is making a bet every morning with no information: how much of something that dies tomorrow will sell today? The shop orders by habit, adds a buffer to keep the shelf full, and pays for that buffer in the bin. Order too little and the shelf is empty by six — which customers forgive less than a discount.

Retail is where perfectly edible food becomes waste on a schedule: the product is fine, the date is not. Nothing about that needs a new material or a new machine. It needs a number, decided one day earlier, and a route for the food that lost.

## What it does

Shelfwise is a shelf-life-aware ordering and rescue planner for small food shops. Three screens do the work:

**Tomorrow's order.** For every product the shop sells, Shelfwise forecasts tomorrow's demand and writes the order, with the reason next to the number ("Sun runs 0.88× this shelf · one-day life: no safety buffer survives the night"). Tick a promotion or a wet-weather forecast and the plan moves. Open any line and you see the model that produced it, its held-out error, the weekday profile it learned, and the arithmetic of the order.

**The rescue queue.** Everything projected to be left on the shelf tonight, ranked by the probability it will actually sell out. Each batch gets a markdown ladder timed to the hours left (₩3,600 → ₩3,000 → ₩2,400 as the evening runs down), then the food-bank gate — a full day of shelf life at hand-over, cold chain held, packaging sealed, capacity and collection window checked — with the reasons for a refusal spelled out. Only then the bin. A printable manifest goes with the collection van.

**The replay.** Sixteen weeks of the shop's own trading, replayed twice on identical demand: once the way the shop orders today, once with Shelfwise. Both policies are charged the same rescue layer, and the baseline is calibrated per SKU to the planner's own fill rate, so the comparison is waste-for-waste at the same availability rather than "serve fewer customers, waste less".

## How we built it

A static site with one JavaScript engine (`src/engine.js`, ~1,200 lines, no dependencies, no I/O, no clock) that runs identically in the browser and in the test harness. No server, no API keys, no language model — every number is reproducible from the data in the repository.

**Forecast.** Three candidate models per SKU, and a fourth incumbent to beat: a seasonal Poisson regression (log link, IRLS) with day-of-week, temperature, rain and promotion terms and overdispersion from the Pearson statistic; Holt-Winters with damped trend and multiplicative weekly seasonality; Croston for slow movers whose zeros are not demand; and seasonal-naive. Each is scored on a held-out quarter of that SKU's own history and the winner is used, with its residual spread carried into the order.

**Policy.** The order is a service-level quantile — `q = μ + z·safety·σ` — where the safety factor shrinks for a one-day product (an unsold lunch box is a total loss) and for a thin margin, and stock on the shelf is subtracted first. A stability rule then pulls the plan toward the trailing weekly rate: a plan that swings 40% a day is a plan a shop cannot execute, and the swing in the wrong direction is paid for in waste.

**Inventory.** Batches with an expiry day, sold first-expired-first-out, expired at the end of the day. A faithful, boring loop — which is the point, because the comparison has to be fair.

**Rescue.** A markdown ladder priced by category elasticity and the traffic actually left in the day; a donation gate with named refusal reasons; return-to-supplier or compost for the rest. Sell-through is a Poisson tail, which is how a shopkeeper thinks about "will these four sandwiches go before six".

**Proof.** 102 engine tests run against the shipped file through QuickJS (`python3 tests/run_tests.py --data`), dataset integrity and reproducibility checks, and a CI job that regenerates the benchmark and fails if the committed numbers drift.

## Challenges

The first version of the planner lost to the baseline. Tuning the model selection helped a little; what actually fixed it was a modelling insight — with noisy daily demand, waste is convex in order error, so a plan that swings wildly wastes more at the same average fill. Adding an explicit stability rule (and computing the order as a gap to a service-level position rather than on top of stock) moved the result from "no better" to 41% less food in the bin.

The second challenge was honesty about the comparison. It is easy to look good by serving fewer customers. Calibrating the baseline per SKU to the planner's own fill rate, before looking at waste, was the only way to make the number mean something.

## Accomplishments

Over three shops, 60 products and 113 replayed days (86,900 units of demand), at the 95% service level:

- **645.3 kg → 378.5 kg** of food in the bin (−41.3%), at 96.6% vs 96.3% availability
- **85.7 kg** marked down and **27.5 kg** donated to a food bank — 68 meals
- **₩884,673** of price kept on food that would otherwise have been thrown out
- The same engine runs the live app with no build step and no server

## What we learned

Forecast accuracy is not where most of the waste is. The model beat the seasonal baseline by a few percent; the perishability-aware order rule and the stability control did far more. The second lesson: a rescue queue sorted by "expected leftover" is empty and useless, but the same queue sorted by "probability this batch sells out" is a decision a shopkeeper can act on tonight.

## What's next

Per-shop elasticity learned from its own markdown history; cold-chain sensor input instead of an assumed temperature; a supplier-side view of the same forecast so the van stops bringing what the shelf will not sell; POS and CSV connectors (the import is already a date/SKU/units table); and a food-bank matching layer that routes a shop's surplus to the nearest kitchen that can take it tonight.

---

**The waste problem targeted, and how we would measure it.** The target is edible food that reaches a shop shelf and then expires there — the last mile, where a shopkeeper decides how much to buy of something that dies tomorrow, and where a marked-down loaf and a donated one are both worth more than a thrown-away one. Measurement uses two numbers every shop already has: units scanned at the till and kilograms of organic waste collected. Shelfwise adds the missing denominator — the kilograms that *would* have been ordered and binned under the shop's previous ordering habits, on the same demand, which is exactly what `data/benchmark.json` computes. A 12-week pilot across 10 shops would track kilograms of organic waste per ₩1,000 of sales, before and after, with the fill rate reported alongside so waste cannot be "improved" by running the shelves empty; plus kilograms diverted to a food bank counted as meals (0.40 kg of edible food per meal) and markdown revenue kept. It needs only a POS export and the collection invoices.

**What is real and what is not.** The 141-day sales history is synthetic, generated by `tools/make_data.py` from a demand model with weekday seasonality, temperature response, rain, promotions and Poisson arrival noise, seeded so it reproduces byte for byte. The method is measured honestly against that demand; the absolute tonnes are a demonstration, not a claim about a named shop. Markdown elasticity, carry-over fractions and salvage values are category constants, not fitted to a chain's price tests. There is no POS integration yet — the connector is not written, only the import format.

**Links.** Live app: https://kim006z.github.io/shelfwise/ · Source: https://github.com/kim006z/shelfwise · Numbers behind every chart: https://github.com/kim006z/shelfwise/blob/main/docs/benchmark.md
