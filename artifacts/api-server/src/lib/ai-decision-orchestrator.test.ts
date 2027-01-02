import assert from "node:assert/strict";
import test from "node:test";
import { orchestrateAiDecision } from "./ai-decision-orchestrator.ts";
import type { AiSignal } from "./ai-signal-engine.ts";
import type { BlackSwanStatus } from "./black-swan-protocol.ts";
import type { OrderBookIntelligence } from "./binance-order-book.ts";

const now = Date.UTC(2027, 0, 1, 12);
const signal: AiSignal = {
  symbol: "BTCUSDT", side: "long", entryPrice: 100, stopPrice: 97.5,
  targetPrice: 107.5, targetRR: 3, confidence: 83,
  reasons: ["EMA alignment", "RSI momentum"], evaluatedAt: new Date(now - 60_000).toISOString(),
  marketRegime: "bull_trend", selectedStrategyIds: ["ema_trend"],
};
const book: OrderBookIntelligence = {
  symbol: "BTCUSDT", bestBid: 99.99, bestAsk: 100.01, spreadBps: 2,
  midPrice: 100, weightedMidPrice: 100.002, weightedMidOffsetBps: 0.2,
  topBidNotional: 500, topAskNotional: 250, totalDepthNotional: 1500,
  bidNotional: 1000, askNotional: 500, imbalance: 0.33,
  depthImbalance5: 0.33, depthImbalance10: 0.33, depthImbalance20: 0.33,
  pressure: "bullish", bidDepth: 10, askDepth: 10,
  bidLevels: Array.from({ length: 10 }, (_, index) => ({ price: 100 - index * 0.01, quantity: 1, notional: 100 - index * 0.01 })),
  askLevels: Array.from({ length: 10 }, (_, index) => ({ price: 100.01 + index * 0.01, quantity: 1, notional: 100.01 + index * 0.01 })),
  observedAt: new Date(now - 1_000).toISOString(),
};
const clear: BlackSwanStatus = {
  mode: "NORMAL", allowNewEntries: true, reason: "No shock",
  btcMove1mPercent: 0, btcMove5mPercent: 0, btcChange24hPercent: 1,
  cooldownUntil: null, updatedAt: new Date(now).toISOString(),
};

test("orchestrator approves only when signal, regime, fresh book and Black Swan gates pass", () => {
  const decision = orchestrateAiDecision({ symbol: "BTCUSDT", signal, orderBook: book, blackSwan: clear, now });
  assert.equal(decision.action, "long");
  assert.equal(decision.executionEnabled, false);
  assert.equal(decision.confidenceMeaning, "six_check_technical_score_not_win_probability");
  assert.equal(decision.gates.every(gate => gate.passed), true);
});

test("orchestrator abstains on missing or stale order book", () => {
  const missing = orchestrateAiDecision({ symbol: "BTCUSDT", signal, orderBook: null, blackSwan: clear, now });
  assert.equal(missing.action, "abstain");
  assert.ok(missing.rejectionReasons.some(reason => reason.includes("order-book")));
  const staleBook = { ...book, observedAt: new Date(now - 16_000).toISOString() };
  const stale = orchestrateAiDecision({ symbol: "BTCUSDT", signal, orderBook: staleBook, blackSwan: clear, now });
  assert.equal(stale.action, "abstain");
});

test("orchestrator abstains on opposing order-book pressure", () => {
  const decision = orchestrateAiDecision({
    symbol: "BTCUSDT", signal, orderBook: { ...book, pressure: "bearish" }, blackSwan: clear, now,
  });
  assert.equal(decision.action, "abstain");
});

test("orchestrator abstains during Black Swan caution or emergency", () => {
  for (const mode of ["CAUTION", "EMERGENCY"] as const) {
    const decision = orchestrateAiDecision({
      symbol: "BTCUSDT", signal, orderBook: book,
      blackSwan: { ...clear, mode, allowNewEntries: false, reason: "BTC feed unsafe" }, now,
    });
    assert.equal(decision.action, "abstain");
    assert.ok(decision.rejectionReasons.includes("BTC feed unsafe"));
  }
});

test("orchestrator abstains on stale signal and non-directional regime", () => {
  const stale = orchestrateAiDecision({
    symbol: "BTCUSDT", signal: { ...signal, evaluatedAt: new Date(now - 21 * 60_000).toISOString() },
    orderBook: book, blackSwan: clear, now,
  });
  assert.equal(stale.action, "abstain");
  const range = orchestrateAiDecision({
    symbol: "BTCUSDT", signal: { ...signal, marketRegime: "range" },
    orderBook: book, blackSwan: clear, now,
  });
  assert.equal(range.action, "abstain");
});


test("awaiting-entry qualification requires a fully confirmed 100/100 AI decision", async () => {
  const { isHighestConfidenceAwaitingEntry } = await import("./ai-decision-orchestrator.ts");
  const qualified = orchestrateAiDecision({
    symbol: "BTCUSDT",
    signal: { ...signal, confidence: 100 },
    orderBook: book,
    blackSwan: clear,
    now,
  });
  const lowerScore = orchestrateAiDecision({
    symbol: "BTCUSDT",
    signal: { ...signal, confidence: 83 },
    orderBook: book,
    blackSwan: clear,
    now,
  });
  assert.equal(isHighestConfidenceAwaitingEntry(qualified), true);
  assert.equal(isHighestConfidenceAwaitingEntry(lowerScore), false);
  assert.equal(isHighestConfidenceAwaitingEntry({ ...qualified, gates: qualified.gates.map((gate, index) => index === 0 ? { ...gate, passed: false } : gate) }), false);
});
