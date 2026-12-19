import assert from "node:assert/strict";
import test from "node:test";
import {
  CreateBacktestBody,
  OpenPaperTradeBody,
  UpdateFuturesSettingsBody,
} from "@workspace/api-zod";
import {
  calculatePositionSize,
  calculateTargetPrice,
  calculateTradeCosts,
  calculateIndicators,
  CANDLE_INTERVAL_MS,
  inferRiskRewardTarget,
  normalizeRiskRewardTarget,
  riskGateStatus,
  runBacktest,
  RISK_REWARD_TARGETS,
  type Candle,
} from "./futures-calculations.ts";

function makeCandles(count: number): Candle[] {
  const start = Date.UTC(2025, 0, 1);
  let previousClose = 100;
  return Array.from({ length: count }, (_, index) => {
    const open = previousClose;
    const delta =
      index === 0
        ? 0
        : index < 20
          ? 0.2
          : index % 2 === 0
            ? 0.3
            : -0.15;
    const close = open + delta;
    const forcedRange = index === 60 ? 1.4 : 0.2;
    const candle = {
      openTime: start + index * CANDLE_INTERVAL_MS,
      open,
      high: Math.max(open, close) + forcedRange,
      low: Math.min(open, close) - forcedRange,
      close,
      volume: 10,
    };
    previousClose = close;
    return candle;
  });
}

test("EMA50, RSI14 and ATR14 use closed-candle history", () => {
  const indicators = calculateIndicators(makeCandles(80));

  assert.equal(indicators.ema20[18], null);
  assert.ok(indicators.ema20[19] !== null);
  assert.equal(indicators.ema50[48], null);
  assert.ok(indicators.ema50[49] !== null);
  assert.equal(indicators.rsi14[13], null);
  assert.equal(indicators.rsi14[14], 100);
  assert.ok((indicators.atr14[13] ?? 0) > 0);
});

test("risk limits stop entries at the realized-loss cap and trade maximum", () => {
  assert.equal(riskGateStatus(0, 0, 3, 3), "within_limits");
  assert.equal(riskGateStatus(2, -3, 3, 3), "daily_cap_reached");
  assert.equal(riskGateStatus(3, -1, 3, 3), "trade_limit_reached");
});

test("all risk/reward targets round-trip and calculate long and short targets", () => {
  for (const targetRR of RISK_REWARD_TARGETS) {
    assert.equal(normalizeRiskRewardTarget(targetRR), targetRR);
    assert.equal(calculateTargetPrice("long", 100, 98, targetRR), 100 + 2 * targetRR);
    assert.equal(calculateTargetPrice("short", 100, 102, targetRR), 100 - 2 * targetRR);
    assert.equal(inferRiskRewardTarget(100, 98, 100 + 2 * targetRR), targetRR);
  }
  assert.equal(normalizeRiskRewardTarget(3), 3);
});

test("settings, backtest, and paper APIs accept all four target values", () => {
  const sharedSettings = {
    initialBalance: 1000,
    leverage: 1,
    riskPerTrade: 1,
    dailyLossCap: 3,
    maxTradesPerDay: 3,
    feeBps: 4,
    slippageBps: 2,
    fundingBpsPer8h: 1,
  };

  for (const targetRR of RISK_REWARD_TARGETS) {
    assert.equal(
      UpdateFuturesSettingsBody.safeParse({ ...sharedSettings, targetRR }).success,
      true,
    );
    assert.equal(
      CreateBacktestBody.safeParse({ ...sharedSettings, months: 6, targetRR })
        .success,
      true,
    );
    assert.equal(
      OpenPaperTradeBody.safeParse({
        symbol: "BTCUSDT",
        side: "long",
        entryPrice: 100,
        stopPrice: 98,
        targetRR,
        leverage: 1,
        riskDollars: 1,
      }).success,
      true,
    );
  }

  const defaultBacktest = CreateBacktestBody.parse({
    ...sharedSettings,
    months: 6,
  });
  assert.equal(defaultBacktest.targetRR, 9);
});

test("backtest persists the selected take-profit multiple for all four targets", () => {
  const candles = makeCandles(80);
  const start = new Date(candles[60].openTime);
  for (const targetRR of RISK_REWARD_TARGETS) {
    const result = runBacktest(
      candles,
      {
        months: 6,
        targetRR,
        leverage: 1,
        riskPerTrade: 1,
        dailyLossCap: 3,
        maxTradesPerDay: 3,
        feeBps: 0,
        slippageBps: 0,
        fundingBpsPer8h: 0,
      },
      1000,
      start,
    );
    assert.ok(result.trades.length > 0, `expected trades for 1:${targetRR}`);
    const trade = result.trades[0];
    const actualRR =
      Math.abs(trade.targetPrice - trade.entryPrice) /
      Math.abs(trade.entryPrice - trade.stopPrice);
    assert.ok(
      Math.abs(actualRR - targetRR) < 1e-10,
      `expected 1:${targetRR} target, got 1:${actualRR}`,
    );
  }
});

test("backtest entry uses next candle open and leverage only changes margin", () => {
  const candles = makeCandles(80);
  const start = new Date(candles[60].openTime);
  const result = runBacktest(
    candles,
    {
      months: 6,
      targetRR: 2,
      leverage: 2,
      riskPerTrade: 1,
      dailyLossCap: 3,
      maxTradesPerDay: 3,
      feeBps: 0,
      slippageBps: 0,
      fundingBpsPer8h: 0,
    },
    1000,
    start,
  );

  assert.ok(result.trades.length > 0);
  const first = result.trades[0];
  const entryCandle = candles.find(
    (candle) => candle.openTime === new Date(first.entryTime).getTime(),
  );
  assert.ok(entryCandle);
  assert.equal(first.entryPrice, entryCandle.open);
  assert.ok(Math.abs(first.quantity * Math.abs(first.entryPrice - first.stopPrice) - 1) < 1e-8);
  assert.ok(Math.abs(first.marginRequired - (first.quantity * first.entryPrice) / 2) < 1e-8);
});

test("a candle touching stop and target is treated as a stop first", () => {
  const candles = makeCandles(80);
  const startIndex = 60;
  const start = new Date(candles[startIndex].openTime);
  const result = runBacktest(
    candles,
    {
      months: 6,
      targetRR: 2,
      leverage: 2,
      riskPerTrade: 1,
      dailyLossCap: 3,
      maxTradesPerDay: 1,
      feeBps: 0,
      slippageBps: 0,
      fundingBpsPer8h: 0,
    },
    1000,
    start,
  );

  assert.ok(result.trades.length > 0);
  assert.equal(result.trades[0].exitReason, "stop");
});

test("position size uses dollar risk and trade costs subtract fees, slippage and funding", () => {
  const sizing = calculatePositionSize(1, 100, 98, 2);
  assert.equal(sizing.quantity, 0.5);
  assert.equal(sizing.marginRequired, 25);

  const costs = calculateTradeCosts({
    side: "long",
    entryPrice: 100,
    exitPrice: 102,
    quantity: 1,
    entryTime: 0,
    exitTime: 8 * 60 * 60 * 1000,
    feeBps: 4,
    slippageBps: 2,
    fundingBpsPer8h: 1,
  });
  assert.equal(costs.grossPnl, 2);
  assert.ok(costs.fees > 0 && costs.slippage > 0 && costs.funding > 0);
  assert.ok(costs.netPnl < costs.grossPnl);
});
