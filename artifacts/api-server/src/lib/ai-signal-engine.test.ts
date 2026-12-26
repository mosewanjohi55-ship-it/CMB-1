import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAiSignal, isOrderBookConfirmedSignal } from "./ai-signal-engine.ts";
import type { Candle } from "./futures-calculations.ts";

const INTERVAL_MS = 15 * 60 * 1000;

function trendCandles(direction: "up" | "down"): Candle[] {
  let price = 100;
  return Array.from({ length: 100 }, (_, i) => {
    const open = price;
    const delta = direction === "up"
      ? (i % 4 < 2 || i === 99 ? 0.4 : -0.25)
      : (i % 4 < 2 || i === 99 ? -0.4 : 0.25);
    price += delta;
    return { openTime: Date.UTC(2026, 0, 1) + i * INTERVAL_MS, open, close: price,
      high: Math.max(open, price) + 0.1, low: Math.min(open, price) - 0.1, volume: 100 };
  });
}

test("AI signal engine creates a bullish signal from aligned trend and momentum", () => {
  const signal = evaluateAiSignal({ symbol: "BTCUSDT", candles: trendCandles("up"), targetRR: 3 });
  assert.ok(signal);
  assert.equal(signal.side, "long");
  assert.equal(signal.confidence, 100);
  assert.equal(signal.targetRR, 3);
  assert.ok(signal.stopPrice < signal.entryPrice);
  assert.ok(signal.targetPrice > signal.entryPrice);
});

test("AI signal engine creates a bearish signal from aligned trend and momentum", () => {
  const signal = evaluateAiSignal({ symbol: "ETHUSDT", candles: trendCandles("down"), targetRR: 2 });
  assert.ok(signal);
  assert.equal(signal.side, "short");
  assert.ok(signal.stopPrice > signal.entryPrice);
  assert.ok(signal.targetPrice < signal.entryPrice);
});

test("AI signal engine abstains when candle history is insufficient", () => {
  assert.equal(evaluateAiSignal({ symbol: "BTCUSDT", candles: trendCandles("up").slice(0, 20) }), null);
});

test("AI signal engine excludes the still-forming candle from its signal", () => {
  const candles = trendCandles("up");
  const asOf = candles[99].openTime + INTERVAL_MS - 1;
  const withFormingCandle = evaluateAiSignal({ symbol: "BTCUSDT", candles, asOf });
  const closedOnly = evaluateAiSignal({ symbol: "BTCUSDT", candles: candles.slice(0, 99), asOf });
  assert.ok(withFormingCandle);
  assert.deepEqual(withFormingCandle, closedOnly);
  assert.equal(withFormingCandle.evaluatedAt,
    new Date(candles[98].openTime + INTERVAL_MS).toISOString());
});

test("AI signal engine abstains when fewer than 50 candles are closed", () => {
  const candles = trendCandles("up").slice(0, 50);
  const asOf = candles[49].openTime + INTERVAL_MS - 1;
  assert.equal(evaluateAiSignal({ symbol: "BTCUSDT", candles, asOf }), null);
});

test("order-book confirmation accepts matching pressure within the spread limit", () => {
  assert.equal(isOrderBookConfirmedSignal({ side: "long" },
    { pressure: "bullish", spreadBps: 10 }), true);
  assert.equal(isOrderBookConfirmedSignal({ side: "short" },
    { pressure: "bearish", spreadBps: 4.5 }), true);
});

test("order-book confirmation rejects opposing pressure, wide or invalid spreads, and missing books", () => {
  assert.equal(isOrderBookConfirmedSignal({ side: "long" },
    { pressure: "bearish", spreadBps: 2 }), false);
  assert.equal(isOrderBookConfirmedSignal({ side: "short" },
    { pressure: "bullish", spreadBps: 2 }), false);
  assert.equal(isOrderBookConfirmedSignal({ side: "long" },
    { pressure: "bullish", spreadBps: 10.01 }), false);
  assert.equal(isOrderBookConfirmedSignal({ side: "long" },
    { pressure: "bullish", spreadBps: -0.1 }), false);
  assert.equal(isOrderBookConfirmedSignal({ side: "long" },
    { pressure: "bullish", spreadBps: Number.NaN }), false);
  assert.equal(isOrderBookConfirmedSignal({ side: "long" }, undefined), false);
});
