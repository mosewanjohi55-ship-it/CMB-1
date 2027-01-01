import assert from "node:assert/strict";
import test from "node:test";
import { analyzeOrderBook } from "./binance-order-book.ts";

test("order-book intelligence measures spread, top-of-book liquidity and weighted mid", () => {
  const result = analyzeOrderBook("BTCUSDT", {
    bids: [["100", "10"], ["99.9", "8"]],
    asks: [["100.1", "1"], ["100.2", "1"]],
  });
  assert.equal(result.pressure, "bullish");
  assert.ok(result.imbalance > 0.15);
  assert.ok(result.spreadBps > 0);
  assert.ok(result.bidNotional > result.askNotional);
  assert.equal(result.topBidNotional, 1_000);
  assert.equal(result.topAskNotional, 100.1);
  assert.ok(result.weightedMidPrice > result.midPrice);
  assert.ok(result.weightedMidOffsetBps > 0);
  assert.equal(result.imbalance, result.depthImbalance10);
  assert.equal(result.depthImbalance20, result.imbalance);
});

test("depth imbalance is calculated independently at 5, 10 and 20 levels", () => {
  const bids = Array.from({ length: 20 }, (_, i) => [String(100 - i * 0.1), "2"]);
  const asks = Array.from({ length: 20 }, (_, i) => [String(100.1 + i * 0.1), "1"]);
  const result = analyzeOrderBook("BTCUSDT", { bids, asks });
  assert.equal(result.bidDepth, 20);
  assert.equal(result.askDepth, 20);
  assert.ok(result.depthImbalance5 > 0);
  assert.ok(result.depthImbalance10 > 0);
  assert.ok(result.depthImbalance20 > 0);
  assert.ok(result.totalDepthNotional > 0);
});

test("order-book intelligence detects bearish ask pressure", () => {
  const result = analyzeOrderBook("ETHUSDT", {
    bids: [["100", "1"]],
    asks: [["100.1", "10"]],
  });
  assert.equal(result.pressure, "bearish");
  assert.ok(result.imbalance < -0.15);
});

test("balanced liquidity does not manufacture directional pressure", () => {
  const result = analyzeOrderBook("ETHUSDT", {
    bids: [["100", "1"]],
    asks: [["100.1", "1"]],
  });
  assert.equal(result.pressure, "balanced");
  assert.ok(Math.abs(result.imbalance) < 0.15);
});

test("order-book intelligence rejects missing, malformed, unsorted and crossed books", () => {
  assert.throws(() => analyzeOrderBook("BTCUSDT", { bids: [], asks: [] }));
  assert.throws(() => analyzeOrderBook("BTCUSDT", {
    bids: [["100", "1"], ["101", "1"]], asks: [["102", "1"]],
  }), /not price-sorted/);
  assert.throws(() => analyzeOrderBook("BTCUSDT", {
    bids: [["100", "0"]], asks: [["101", "1"]],
  }), /Non-positive/);
  assert.throws(() => analyzeOrderBook("BTCUSDT", {
    bids: [["101", "1"]], asks: [["100", "1"]],
  }), /crossed or locked/);
});
