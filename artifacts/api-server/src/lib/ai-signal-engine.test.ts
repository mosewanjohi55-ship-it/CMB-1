import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAiSignal } from "./ai-signal-engine.ts";
import type { Candle } from "./futures-calculations.ts";

function trendCandles(direction: "up" | "down"): Candle[] {
  let price = 100;
  return Array.from({ length: 100 }, (_, i) => {
    const open = price;
    const delta = direction === "up"
      ? (i % 4 < 2 || i === 99 ? 0.4 : -0.25)
      : (i % 4 < 2 || i === 99 ? -0.4 : 0.25);
    price += delta;
    return { openTime: Date.UTC(2026, 0, 1) + i * 900_000, open, close: price,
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
