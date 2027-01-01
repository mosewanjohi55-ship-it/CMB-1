import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAiSignal, isOrderBookConfirmedSignal } from "./ai-signal-engine.ts";
import { calculateIndicators, DEFAULT_ATR_MULTIPLIER, type Candle } from "./futures-calculations.ts";

const INTERVAL_MS = 15 * 60 * 1000;

function trendCandles(direction: "up" | "down"): Candle[] {
  let price = 100;
  return Array.from({ length: 300 }, (_, i) => {
    const open = price;
    const delta = direction === "up"
      ? ((i + 1) % 4 < 2 ? 0.4 : -0.25)
      : ((i + 1) % 4 < 2 ? -0.4 : 0.25);
    price += delta;
    return { openTime: Date.UTC(2026, 0, 1) + i * INTERVAL_MS, open, close: price,
      high: Math.max(open, price) + 0.1, low: Math.min(open, price) - 0.1, volume: 100 };
  });
}

test("AI signal engine creates a bullish signal from aligned trend and momentum", () => {
  const signal = evaluateAiSignal({ symbol: "BTCUSDT", candles: trendCandles("up"), targetRR: 3 });
  assert.ok(signal);
  assert.equal(signal.side, "long");
  assert.equal(signal.marketRegime, "bull_trend");
  assert.deepEqual(signal.selectedStrategyIds, ["ema_trend"]);
  assert.equal(signal.confidence, 83);
  assert.equal(signal.targetRR, 3);
  assert.ok(signal.confidence < 100);
  assert.ok(signal.reasons.some(reason => reason.includes("EMA200")));
  assert.ok(signal.stopPrice < signal.entryPrice);
  const atr = calculateIndicators(trendCandles("up")).atr14[299];
  assert.ok(atr != null);
  assert.ok(Math.abs((signal.entryPrice - signal.stopPrice) - atr * DEFAULT_ATR_MULTIPLIER) < 1e-10);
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
  const closedCandles = trendCandles("up");
  const lastClosed = closedCandles[closedCandles.length - 1];
  const asOf = lastClosed.openTime + INTERVAL_MS + 1;
  const formingCandle: Candle = {
    openTime: lastClosed.openTime + INTERVAL_MS,
    open: lastClosed.close,
    close: lastClosed.close + 50,
    high: lastClosed.close + 50.1,
    low: lastClosed.close - 0.1,
    volume: 100,
  };
  const withFormingCandle = evaluateAiSignal({
    symbol: "BTCUSDT", candles: [...closedCandles, formingCandle], asOf,
  });
  const closedOnly = evaluateAiSignal({ symbol: "BTCUSDT", candles: closedCandles, asOf });
  assert.ok(withFormingCandle);
  assert.deepEqual(withFormingCandle, closedOnly);
  assert.equal(withFormingCandle.evaluatedAt,
    new Date(lastClosed.openTime + INTERVAL_MS).toISOString());
});

test("AI signal engine abstains when fewer than 250 candles are closed", () => {
  const candles = trendCandles("up").slice(0, 250);
  const asOf = candles[249].openTime + INTERVAL_MS - 1;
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

test("AI signal engine defaults to a 2.5× ATR14 stop", () => {
  assert.equal(DEFAULT_ATR_MULTIPLIER, 2.5);
  const candles = trendCandles("up");
  const signal = evaluateAiSignal({ symbol: "BTCUSDT", candles });
  assert.ok(signal);
  const atr = calculateIndicators(candles).atr14[candles.length - 1];
  assert.ok(atr != null);
  assert.ok(Math.abs((signal.entryPrice - signal.stopPrice) - atr * 2.5) < 1e-10);
});

test("AI signal engine uses the approved 1:3 default target and stays below paper execution confidence", () => {
  const signal = evaluateAiSignal({ symbol: "BTCUSDT", candles: trendCandles("up") });
  assert.ok(signal);
  assert.equal(signal.targetRR, 3);
  assert.ok(signal.confidence < 100);
});

test("AI signal engine abstains when volatility regime is exceptional", () => {
  const candles = trendCandles("up");
  const last = candles[candles.length - 1]!;
  candles[candles.length - 1] = {
    ...last,
    high: last.close + 20,
    low: last.close - 20,
  };
  assert.equal(evaluateAiSignal({ symbol: "BTCUSDT", candles }), null);
});

test("AI signal engine abstains when trend regime does not authorise the proposed side", () => {
  const candles = trendCandles("down");
  // The bearish regime must never emit a long signal.
  const signal = evaluateAiSignal({ symbol: "BTCUSDT", candles });
  if (signal) assert.equal(signal.side, "short");
});
