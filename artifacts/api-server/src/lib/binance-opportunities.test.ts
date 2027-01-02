import assert from "node:assert/strict";
import test from "node:test";
import { CANDLE_INTERVAL_MS, type Candle } from "./futures-calculations.ts";
import { evaluateIndependentOpportunity, selectMarketBatch } from "./binance-opportunities.ts";

function makeTrendCandles(side: "long" | "short", count = 300): Candle[] {
  const start = Date.UTC(2025, 0, 1);
  const drift = side === "long" ? 0.04 : 0.02;
  let previousClose = 100;
  return Array.from({ length: count }, (_, index) => {
    const trend = side === "long"
      ? 100 + index * drift + 0.25 * Math.sin(index * 0.9)
      : 100 - index * drift + 0.25 * Math.sin(index * 0.9);
    const close = index === count - 1
      ? previousClose + (side === "long" ? 0.2 : -0.2)
      : trend;
    const open = previousClose;
    const candle: Candle = {
      openTime: start + index * CANDLE_INTERVAL_MS,
      open,
      high: Math.max(open, close) + 0.15,
      low: Math.min(open, close) - 0.15,
      close,
      volume: index === count - 1 ? 200 : 100,
    };
    previousClose = close;
    return candle;
  });
}

test("independent scanner scores a bullish closed-candle opportunity with 1:3 levels", () => {
  const candles = makeTrendCandles("long");
  const asOf = candles.at(-1)!.openTime + CANDLE_INTERVAL_MS;
  const result = evaluateIndependentOpportunity({
    symbol: "TESTUSDT",
    quoteVolume24h: 25_000_000,
    candles,
    asOf,
  });
  assert.ok(result);
  assert.equal(result.side, "long");
  assert.ok(result.strength >= 70 && result.strength <= 100);
  assert.ok(result.stopPrice < result.entryPrice);
  assert.ok(result.targetPrice > result.entryPrice);
  assert.equal(
    Number(((result.targetPrice - result.entryPrice) / (result.entryPrice - result.stopPrice)).toFixed(8)),
    3,
  );
});

test("independent scanner scores a bearish closed-candle opportunity", () => {
  const candles = makeTrendCandles("short");
  const asOf = candles.at(-1)!.openTime + CANDLE_INTERVAL_MS;
  const result = evaluateIndependentOpportunity({
    symbol: "TESTUSDT",
    quoteVolume24h: 25_000_000,
    candles,
    asOf,
  });
  assert.ok(result);
  assert.equal(result.side, "short");
  assert.ok(result.strength >= 70 && result.strength <= 100);
  assert.ok(result.stopPrice > result.entryPrice);
  assert.ok(result.targetPrice < result.entryPrice);
});

test("independent scanner requires 250 closed candles and rejects the still-open candle", () => {
  const candles = makeTrendCandles("long", 250);
  const asOf = candles.at(-1)!.openTime + 5 * 60_000;
  const result = evaluateIndependentOpportunity({
    symbol: "TESTUSDT",
    quoteVolume24h: 1_000_000,
    candles,
    asOf,
  });
  assert.equal(result, null);
});

test("independent scanner rejects invalid symbols and zero liquidity", () => {
  const candles = makeTrendCandles("long");
  const asOf = candles.at(-1)!.openTime + CANDLE_INTERVAL_MS;
  assert.equal(evaluateIndependentOpportunity({
    symbol: "bad-symbol",
    quoteVolume24h: 1_000_000,
    candles,
    asOf,
  }), null);
  assert.equal(evaluateIndependentOpportunity({
    symbol: "TESTUSDT",
    quoteVolume24h: 0,
    candles,
    asOf,
  }), null);
});


test("progressive scanner batches cover all 499 eligible markets without overlap", () => {
  const markets = Array.from({ length: 499 }, (_, index) => `COIN${index}USDT`);
  const visited: string[] = [];
  let cursor = 0;
  let batches = 0;
  do {
    const batch = selectMarketBatch(markets, cursor, 100);
    assert.ok(batch.items.length > 0);
    assert.ok(batch.items.length <= 100);
    visited.push(...batch.items);
    cursor = batch.nextCursor;
    batches += 1;
  } while (cursor !== 0 && batches < 20);

  assert.equal(batches, 5);
  assert.equal(visited.length, 499);
  assert.equal(new Set(visited).size, 499);
  assert.equal(visited.at(-1), "COIN498USDT");
});
