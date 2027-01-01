import assert from "node:assert/strict";
import test from "node:test";
import { calculateNetBreakEvenPrice, evaluateAdaptiveTradeManagement } from "./adaptive-trade-management.ts";
import type { Candle } from "./futures-calculations.ts";
import type { OrderBookIntelligence } from "./binance-order-book.ts";

function risingCandles(now: number): Candle[] {
  const start = Math.floor((now - 260 * 15 * 60_000) / 15 / 60_000) * 15 * 60_000;
  return Array.from({ length: 250 }, (_, index) => {
    const close = 100 + index * 0.1;
    return {
      openTime: start + index * 15 * 60_000,
      open: close - 0.04,
      high: close + 0.08,
      low: close - 0.08,
      close,
      volume: index === 249 ? 20 : 10,
    };
  }).filter(candle => candle.openTime + 15 * 60_000 <= now);
}

function bullishBook(now: number): OrderBookIntelligence {
  return {
    symbol: "BTCUSDT", bestBid: 124.9, bestAsk: 125.1, midPrice: 125,
    weightedMidPrice: 125.02, weightedMidOffsetBps: 1.6, spreadBps: 2,
    topBidNotional: 1000, topAskNotional: 500, bidNotional: 5000,
    askNotional: 3000, totalDepthNotional: 8000, imbalance: 0.25,
    depthImbalance5: 0.25, depthImbalance10: 0.25, depthImbalance20: 0.25,
    pressure: "bullish", bidDepth: 20, askDepth: 20,
    bidLevels: [], askLevels: [], observedAt: new Date(now).toISOString(),
  };
}

test("strong aligned continuation selects Trend Runner after +1R", () => {
  const now = Date.now();
  const candles = risingCandles(now);
  const decision = evaluateAdaptiveTradeManagement({
    side: "long", entryPrice: 120, currentStopPrice: 110,
    originalTargetPrice: 150, markPrice: 132, openedAt: now - 60_000,
    now, candles, orderBook: bullishBook(now),
  });
  assert.equal(decision.mode, "trend_runner");
  assert.ok(decision.continuationScore >= 70);
  assert.equal(decision.breakEvenEligible, true);
  assert.equal(decision.shouldUpdateStop, true);
  assert.ok(decision.proposedStopPrice! > 110);
});

test("ordinary or unconfirmed trade selects break-even after +1R", () => {
  const now = Date.now();
  const decision = evaluateAdaptiveTradeManagement({
    side: "long", entryPrice: 120, currentStopPrice: 110,
    originalTargetPrice: 150, markPrice: 130, openedAt: now - 60_000,
    now, candles: [], orderBook: null,
  });
  assert.equal(decision.mode, "adaptive_break_even");
  assert.equal(decision.proposedStopPrice, 120);
  assert.equal(decision.shouldUpdateStop, true);
});

test("trade below +1R retains its original stop and target mode", () => {
  const now = Date.now();
  const decision = evaluateAdaptiveTradeManagement({
    side: "long", entryPrice: 120, currentStopPrice: 110,
    originalTargetPrice: 150, markPrice: 129, openedAt: now - 60_000,
    now, candles: [], orderBook: null,
  });
  assert.equal(decision.mode, "fixed_target");
  assert.equal(decision.shouldUpdateStop, false);
  assert.equal(decision.proposedStopPrice, null);
});

test("stale order book cannot contribute continuation points", () => {
  const now = Date.now();
  const stale = { ...bullishBook(now), observedAt: new Date(now - 60_000).toISOString() };
  const decision = evaluateAdaptiveTradeManagement({
    side: "long", entryPrice: 120, currentStopPrice: 110,
    originalTargetPrice: 150, markPrice: 132, openedAt: now - 60_000,
    now, candles: risingCandles(now), orderBook: stale,
  });
  assert.equal(decision.components.orderBook, 0);
});

test("short-side stops only move downward and never widen", () => {
  const now = Date.now();
  const decision = evaluateAdaptiveTradeManagement({
    side: "short", entryPrice: 120, currentStopPrice: 130,
    originalTargetPrice: 90, markPrice: 110, openedAt: now - 60_000,
    now, candles: [], orderBook: null,
  });
  assert.equal(decision.mode, "adaptive_break_even");
  assert.equal(decision.proposedStopPrice, 120);
  assert.ok(decision.proposedStopPrice! < 130);
});

test("cost-adjusted break-even includes fees, slippage and elapsed funding", () => {
  const openedAt = Date.now() - 8 * 60 * 60_000;
  const now = Date.now();
  const longBreakEven = calculateNetBreakEvenPrice({
    side: "long", entryPrice: 100, openedAt, now,
    feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1,
  });
  const shortBreakEven = calculateNetBreakEvenPrice({
    side: "short", entryPrice: 100, openedAt, now,
    feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1,
  });
  assert.ok(longBreakEven > 100);
  assert.ok(shortBreakEven < 100);
});
