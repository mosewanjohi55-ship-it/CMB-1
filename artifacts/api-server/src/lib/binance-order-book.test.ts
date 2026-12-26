import assert from "node:assert/strict";
import test from "node:test";
import { analyzeOrderBook } from "./binance-order-book.ts";

test("order-book intelligence detects bullish bid pressure and spread", () => {
  const result = analyzeOrderBook("BTCUSDT", {
    bids: [["100", "10"], ["99.9", "8"]],
    asks: [["100.1", "1"], ["100.2", "1"]],
  });
  assert.equal(result.pressure, "bullish");
  assert.ok(result.imbalance > 0.15);
  assert.ok(result.spreadBps > 0);
  assert.ok(result.bidNotional > result.askNotional);
});

test("order-book intelligence detects bearish ask pressure", () => {
  const result = analyzeOrderBook("ETHUSDT", {
    bids: [["100", "1"]],
    asks: [["100.1", "10"]],
  });
  assert.equal(result.pressure, "bearish");
  assert.ok(result.imbalance < -0.15);
});

test("order-book intelligence rejects invalid and crossed books", () => {
  assert.throws(() => analyzeOrderBook("BTCUSDT", { bids: [], asks: [] }));
  assert.throws(() => analyzeOrderBook("BTCUSDT", {
    bids: [["101", "1"]], asks: [["100", "1"]],
  }), /crossed or locked/);
});
