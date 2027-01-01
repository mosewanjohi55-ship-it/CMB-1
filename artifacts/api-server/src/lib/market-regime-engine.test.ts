import assert from "node:assert/strict";
import test from "node:test";
import { classifyMarketRegime } from "./market-regime-engine.ts";
import type { Candle } from "./futures-calculations.ts";

const INTERVAL_MS = 15 * 60 * 1000;

function candlesFor(direction: "up" | "down"): Candle[] {
  let price = 100;
  return Array.from({ length: 300 }, (_, index) => {
    const open = price;
    const delta = direction === "up"
      ? ((index + 1) % 4 < 2 ? 0.4 : -0.25)
      : ((index + 1) % 4 < 2 ? -0.4 : 0.25);
    price += delta;
    return {
      openTime: Date.UTC(2026, 0, 1) + index * INTERVAL_MS,
      open,
      close: price,
      high: Math.max(open, price) + 0.1,
      low: Math.min(open, price) - 0.1,
      volume: 100,
    };
  });
}

test("market regime selector permits only long trend strategy in a confirmed bull trend", () => {
  const selection = classifyMarketRegime(candlesFor("up"));
  assert.equal(selection.regime, "bull_trend");
  assert.deepEqual(selection.selectedStrategyIds, ["ema_trend"]);
  assert.equal(selection.allowLong, true);
  assert.equal(selection.allowShort, false);
  assert.equal(selection.allowNewEntries, true);
});

test("market regime selector permits only short trend strategy in a confirmed bear trend", () => {
  const selection = classifyMarketRegime(candlesFor("down"));
  assert.equal(selection.regime, "bear_trend");
  assert.deepEqual(selection.selectedStrategyIds, ["ema_trend"]);
  assert.equal(selection.allowLong, false);
  assert.equal(selection.allowShort, true);
  assert.equal(selection.allowNewEntries, true);
});

test("market regime selector fails closed when history is insufficient", () => {
  const selection = classifyMarketRegime(candlesFor("up").slice(0, 200));
  assert.equal(selection.regime, "insufficient_data");
  assert.equal(selection.allowNewEntries, false);
  assert.deepEqual(selection.selectedStrategyIds, []);
});

test("market regime selector rejects candle gaps", () => {
  const candles = candlesFor("up");
  candles[280] = { ...candles[280]!, openTime: candles[280]!.openTime + INTERVAL_MS };
  const selection = classifyMarketRegime(candles);
  assert.equal(selection.regime, "insufficient_data");
  assert.equal(selection.allowNewEntries, false);
});

test("market regime selector blocks entries during exceptional volatility", () => {
  const candles = candlesFor("up");
  const last = candles[candles.length - 1]!;
  candles[candles.length - 1] = {
    ...last,
    high: last.close + 20,
    low: last.close - 20,
  };
  const selection = classifyMarketRegime(candles);
  assert.equal(selection.regime, "high_volatility");
  assert.equal(selection.allowNewEntries, false);
  assert.deepEqual(selection.selectedStrategyIds, []);
});
