import assert from "node:assert/strict";
import test from "node:test";
import { parseTradableUsdtPerpetualSymbols } from "./binance-futures-data.ts";
import {
  CreateBacktestBody,
  OpenPaperTradeBody,
  UpdateFuturesSettingsBody,
} from "../../../../lib/api-zod/src/generated/api.ts";
import {
  assessHistoricalBlackSwan,
  calculatePositionSize,
  calculateMaxDrawdown,
  calculateCostAwarePositionSize,
  calculateAiPositionSize,
  calculateLiquidationSafety,
  calculateTargetPrice,
  calculateTradeCosts,
  calculateIndicators,
  calculateAiStrategyIndicators,
  evaluateAiStrategySide,
  MIN_AI_BACKTEST_HISTORY,
  CANDLE_INTERVAL_MS,
  inferRiskRewardTarget,
  normalizeRiskRewardTarget,
  riskGateStatus,
  aggregateRiskGateStatus,
  calculateDailyLossLimit,
  calculateRiskBudget,
  AUTOMATED_PAPER_MIN_CONFIDENCE,
  AI_RISK_PERCENT,
  runBacktest,
  validateCandles,
  RISK_REWARD_TARGETS,
  type Candle,
} from "./futures-calculations.ts";

function makeCandles(count: number): Candle[] {
  const start = Date.UTC(2025, 0, 1);
  let previousClose = 100;
  return Array.from({ length: count }, (_, index) => {
    const open = previousClose;
    const delta = index === 0 ? 0 : index < 20 ? 0.2 : index % 2 === 0 ? 0.3 : -0.15;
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

test("Binance symbol discovery includes only trading USDT perpetual contracts", () => {
  const symbols = parseTradableUsdtPerpetualSymbols({
    symbols: [
      { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", contractType: "PERPETUAL", status: "TRADING" },
      { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", contractType: "PERPETUAL", status: "TRADING" },
      { symbol: "BTCUSDC", baseAsset: "BTC", quoteAsset: "USDC", contractType: "PERPETUAL", status: "TRADING" },
      { symbol: "BTCUSDT_260626", baseAsset: "BTC", quoteAsset: "USDT", contractType: "CURRENT_QUARTER", status: "TRADING" },
      { symbol: "OLDUSDT", baseAsset: "OLD", quoteAsset: "USDT", contractType: "PERPETUAL", status: "SETTLING" },
      null,
    ],
  });
  assert.deepEqual(symbols.map(({ symbol }) => symbol), ["BTCUSDT", "ETHUSDT"]);
});

test("Binance symbol discovery rejects malformed exchange-info payloads", () => {
  assert.throws(() => parseTradableUsdtPerpetualSymbols(null), /invalid exchange-info/i);
  assert.throws(() => parseTradableUsdtPerpetualSymbols({ symbols: {} }), /invalid exchange-info/i);
});

test("candle validation accepts continuous history starting at a later listing date", () => {
  const candles = makeCandles(50);
  candles.forEach((candle) => { candle.openTime += 30 * 24 * 60 * 60 * 1000; });
  assert.equal(validateCandles(candles), null);
});

test("candle validation rejects missing 15-minute intervals", () => {
  const candles = makeCandles(60);
  candles.splice(30, 1);
  assert.match(validateCandles(candles) ?? "", /missing 15-minute candle/i);
});

test("candle validation accepts continuous 15-minute intervals", () => {
  assert.equal(validateCandles(makeCandles(60)), null);
});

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
  assert.equal(riskGateStatus(1, -1, 3, 3, -2), "daily_cap_reached");
  assert.equal(riskGateStatus(1, -1, 3, 3, -1.99), "within_limits");
});

test("paper risk profile uses a 5 percent trade budget and 10 percent daily loss cap", () => {
  assert.equal(AI_RISK_PERCENT, 1, "historical AI backtest sizing remains independently conservative");
  assert.equal(AUTOMATED_PAPER_MIN_CONFIDENCE, 83, "five of six strategy checks are required");
  assert.equal(calculateRiskBudget(100, 5), 5);
  assert.equal(calculateRiskBudget(200, 5), 10);
  assert.throws(() => calculateRiskBudget(100, 5.1));
  assert.equal(calculateDailyLossLimit(100, 10), 10);
  assert.equal(calculateDailyLossLimit(250, 10), 25);
  assert.throws(() => calculateDailyLossLimit(100, 0));
  assert.throws(() => calculateDailyLossLimit(100, 101));
});

test("mark-to-market drawdown captures intratrade equity declines", () => {
  assert.equal(calculateMaxDrawdown([
    { time: "2025-01-01T00:00:00.000Z", equity: 1000 },
    { time: "2025-01-01T00:15:00.000Z", equity: 1120 },
    { time: "2025-01-01T00:30:00.000Z", equity: 870 },
    { time: "2025-01-01T00:45:00.000Z", equity: 1050 },
  ]), 250);
});

test("backtest marks a newly opened position to market on its entry candle", () => {
  const candles = makeCandles(100);
  const initialBalance = 1000;
  const result = runBacktest(candles, { strategyMode: "legacy",
    months: 6, targetRR: 9, leverage: 10, riskPerTrade: 1, atrMultiplier: 100,
    dailyLossCap: 1000, maxTradesPerDay: 3, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0,
  }, initialBalance, new Date(candles[60].openTime));
  const firstTrade = result.trades[0];
  assert.ok(firstTrade, "expected a first trade");
  const entryCandle = candles.find(candle => candle.openTime === new Date(firstTrade.entryTime).getTime());
  assert.ok(entryCandle);
  const entryCandleClosePoint = result.equityCurve.find(point =>
    point.time === new Date(entryCandle.openTime + CANDLE_INTERVAL_MS).toISOString(),
  );
  assert.ok(entryCandleClosePoint, "expected an equity point at entry-candle close");
  const expectedMarkedEquity = initialBalance +
    (firstTrade.side === "long" ? 1 : -1) *
    (entryCandle.close - firstTrade.entryPrice) * firstTrade.quantity;
  assert.ok(
    Math.abs(entryCandleClosePoint.equity - expectedMarkedEquity) < 1e-7,
    "entry-candle equity must include the new position's unrealized PnL",
  );
});

test("aggregate open risk allows the exact cap and rejects excess risk", () => {
  assert.equal(aggregateRiskGateStatus(20, 10, 30), "within_limits");
  assert.equal(aggregateRiskGateStatus(20, 10.01, 30), "aggregate_risk_cap_reached");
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
  const sharedSettings = { initialBalance: 1000, leverage: 1, riskPerTrade: 1, dailyLossCap: 3, maxTradesPerDay: 3, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 };
  for (const targetRR of RISK_REWARD_TARGETS) {
    assert.equal(UpdateFuturesSettingsBody.safeParse({ ...sharedSettings, targetRR }).success, true);
    assert.equal(CreateBacktestBody.safeParse({ ...sharedSettings, months: 6, targetRR }).success, true);
    assert.equal(OpenPaperTradeBody.safeParse({ symbol: "BTCUSDT", side: "long", entryPrice: 100, stopPrice: 98, targetRR, leverage: 1, riskPercent: 1 }).success, true);
  }
  assert.equal(CreateBacktestBody.parse({ ...sharedSettings, months: 6 }).targetRR, 3);
  assert.equal(CreateBacktestBody.safeParse({ ...sharedSettings, months: 5 }).success, false, "CMB backtests require at least six months of history.");
});

test("backtest persists the selected take-profit multiple for all four targets", () => {
  const candles = makeCandles(80);
  const start = new Date(candles[60].openTime);
  for (const targetRR of RISK_REWARD_TARGETS) {
    const result = runBacktest(candles, { strategyMode: "legacy", months: 6, targetRR, leverage: 10, riskPerTrade: 1, atrMultiplier: 1, dailyLossCap: 3, maxTradesPerDay: 3, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0 }, 1000, start);
    assert.ok(result.trades.length > 0, `expected trades for 1:${targetRR}`);
    const trade = result.trades[0];
    const actualRR = Math.abs(trade.targetPrice - trade.entryPrice) / Math.abs(trade.entryPrice - trade.stopPrice);
    assert.ok(Math.abs(actualRR - targetRR) < 1e-10, `expected 1:${targetRR} target, got 1:${actualRR}`);
  }
});

test("backtest applies a 2.5× ATR14 stop when configured", () => {
  const candles = makeCandles(80);
  const result = runBacktest(candles, { strategyMode: "legacy", months: 6, targetRR: 2, leverage: 10, riskPerTrade: 1, atrMultiplier: 2.5, dailyLossCap: 3, maxTradesPerDay: 3, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0 }, 1000, new Date(candles[60].openTime));
  assert.ok(result.trades.length > 0);
  const trade = result.trades[0];
  const entryIndex = candles.findIndex((candle) => candle.openTime === new Date(trade.entryTime).getTime());
  assert.ok(entryIndex > 0);
  const atr = calculateIndicators(candles).atr14[entryIndex - 1];
  assert.ok(atr != null);
  assert.ok(Math.abs(Math.abs(trade.entryPrice - trade.stopPrice) - atr * 2.5) < 1e-10);
});

test("backtest entry uses next candle open and leverage only changes margin", () => {
  const candles = makeCandles(80);
  const result = runBacktest(candles, { strategyMode: "legacy", months: 6, targetRR: 2, leverage: 2, riskPerTrade: 1, atrMultiplier: 1, dailyLossCap: 3, maxTradesPerDay: 3, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0 }, 1000, new Date(candles[60].openTime));
  assert.ok(result.trades.length > 0);
  const first = result.trades[0];
  const entryCandle = candles.find((candle) => candle.openTime === new Date(first.entryTime).getTime());
  assert.ok(entryCandle);
  assert.equal(first.entryPrice, entryCandle.open);
  assert.ok(Math.abs(first.quantity * Math.abs(first.entryPrice - first.stopPrice) - 10) < 1e-8, "first trade should risk 1% of the $1,000 starting equity");
  assert.ok(Math.abs(first.marginRequired - (first.quantity * first.entryPrice) / 2) < 1e-8);
});

test("a candle touching stop and target is treated as a stop first", () => {
  const candles = makeCandles(80);
  const result = runBacktest(candles, { strategyMode: "legacy", months: 6, targetRR: 2, leverage: 2, riskPerTrade: 1, atrMultiplier: 1, dailyLossCap: 3, maxTradesPerDay: 1, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0 }, 1000, new Date(candles[60].openTime));
  assert.ok(result.trades.length > 0);
  assert.equal(result.trades[0].exitReason, "stop");
});

test("liquidation safety checks long and short positions", () => {
  const brackets = [{ bracket: 1, notionalFloor: 0, notionalCap: 100000, maintMarginRatio: 0.005, cum: 0 }];
  const long = calculateLiquidationSafety({ side: "long", entryPrice: 100, stopPrice: 98, quantity: 1, isolatedMargin: 50, minimumBufferPercent: 1, brackets });
  assert.equal(long.safe, true);
  assert.ok(long.liquidationPrice < 98);
  const short = calculateLiquidationSafety({ side: "short", entryPrice: 100, stopPrice: 102, quantity: 1, isolatedMargin: 50, minimumBufferPercent: 1, brackets });
  assert.equal(short.safe, true);
  assert.ok(short.liquidationPrice > 102);
  const unsafe = calculateLiquidationSafety({ side: "long", entryPrice: 100, stopPrice: 91, quantity: 1, isolatedMargin: 10, minimumBufferPercent: 1, brackets });
  assert.equal(unsafe.safe, false);
});

test("cost-aware paper sizing keeps estimated stop loss within the configured risk budget", () => {
  const sizing = calculateCostAwarePositionSize({ side: "long", riskBudgetDollars: 10, entryPrice: 100, stopPrice: 98, leverage: 2, estimatedHoldingPeriodMs: 8 * 60 * 60 * 1000, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 });
  assert.ok(sizing.estimatedStopLoss <= 10.000001);
  assert.ok(sizing.quantity > 0);
  assert.ok(sizing.marginRequired > 0);
  assert.throws(() => calculateCostAwarePositionSize({ side: "long", riskBudgetDollars: 10, entryPrice: 100, stopPrice: 101, leverage: 2, estimatedHoldingPeriodMs: 0, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 }));
});

test("AI sizing includes fees, slippage and estimated funding within 1% risk", () => {
  const sizing = calculateAiPositionSize({ side: "long", currentEquity: 1000, entryPrice: 100, stopPrice: 98, leverage: 2, estimatedHoldingPeriodMs: 8 * 60 * 60 * 1000, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 });
  assert.equal(sizing.riskDollars, 10);
  assert.ok(sizing.quantity < 5);
  assert.ok(sizing.estimatedStopLoss <= 10.000001);
  assert.ok(sizing.marginRequired > 0);
  assert.throws(() => calculateAiPositionSize({ side: "long", currentEquity: 1000, entryPrice: 100, stopPrice: 101, leverage: 2, estimatedHoldingPeriodMs: 0, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 }));
});

test("AI position sizing rejects zero equity", () => {
  assert.throws(() => calculateAiPositionSize({ side: "long", currentEquity: 0, entryPrice: 100, stopPrice: 98, leverage: 2, estimatedHoldingPeriodMs: 0, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 }));
});

test("position size uses dollar risk and trade costs subtract fees, slippage and funding", () => {
  const sizing = calculatePositionSize(1, 100, 98, 2);
  assert.equal(sizing.quantity, 0.5);
  assert.equal(sizing.marginRequired, 25);
  const costs = calculateTradeCosts({ side: "long", entryPrice: 100, exitPrice: 102, quantity: 1, entryTime: 0, exitTime: 8 * 60 * 60 * 1000, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1 });
  assert.equal(costs.grossPnl, 2);
  assert.ok(costs.fees > 0 && costs.slippage > 0 && costs.funding > 0);
  assert.ok(costs.netPnl < costs.grossPnl);
});


test("paper realized PnL uses correct LONG and SHORT direction and deducts each cost once", () => {
  const common = {
    entryPrice: 100,
    quantity: 2,
    entryTime: 0,
    exitTime: 8 * 60 * 60 * 1000,
    feeBps: 4,
    slippageBps: 2,
    fundingBpsPer8h: 1,
  };
  const long = calculateTradeCosts({ ...common, side: "long", exitPrice: 110 });
  const short = calculateTradeCosts({ ...common, side: "short", exitPrice: 90 });

  assert.equal(long.grossPnl, 20);
  assert.equal(short.grossPnl, 20);
  for (const costs of [long, short]) {
    assert.ok(costs.fees > 0);
    assert.ok(costs.slippage > 0);
    assert.ok(costs.funding > 0);
    assert.ok(Math.abs(
      costs.netPnl - (costs.grossPnl - costs.fees - costs.slippage - costs.funding)
    ) < 1e-10);
  }
});

test("paper PnL uses the close price and accrues funding only for completed 8-hour intervals", () => {
  const trade = {
    side: "long" as const,
    entryPrice: 49_000,
    exitPrice: 49_363,
    quantity: 0.1,
    entryTime: 1_000,
    feeBps: 4,
    slippageBps: 2,
    fundingBpsPer8h: 1,
  };
  const costs = calculateTradeCosts({
    ...trade,
    exitTime: trade.entryTime + 60_000,
  });
  assert.ok(Math.abs(costs.grossPnl - 36.3) < 1e-10);
  assert.equal(costs.funding, 0, "a partial 8-hour interval must not accrue funding");
  assert.ok(costs.netPnl < costs.grossPnl);

  const oneInterval = calculateTradeCosts({
    ...trade,
    exitTime: trade.entryTime + 8 * 60 * 60 * 1000,
  });
  const expectedOneIntervalFunding =
    49_000 * (1 + 2 / 10_000) * 0.1 * (1 / 10_000);
  assert.ok(Math.abs(oneInterval.funding - expectedOneIntervalFunding) < 1e-12);

  const twoIntervals = calculateTradeCosts({
    ...trade,
    exitTime: trade.entryTime + 16 * 60 * 60 * 1000,
  });
  assert.ok(Math.abs(twoIntervals.funding - expectedOneIntervalFunding * 2) < 1e-12);
});

test("backtest aggregate-risk cap prevents overlapping risk above configured equity percentage", () => {
  const candles = makeCandles(100);
  const result = runBacktest(candles, { strategyMode: "legacy",
    months: 6, targetRR: 9, leverage: 10, riskPerTrade: 1, atrMultiplier: 100,
    maxAggregateOpenRiskPercent: 1.5,
    dailyLossCap: 1000, maxTradesPerDay: 3, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0,
  }, 1000, new Date(candles[60].openTime));
  const hasConcurrentPositions = result.trades.some((first, i) =>
    result.trades.some((second, j) =>
      i !== j &&
      new Date(first.entryTime).getTime() < new Date(second.exitTime).getTime() &&
      new Date(second.entryTime).getTime() < new Date(first.exitTime).getTime(),
    ),
  );
  assert.equal(hasConcurrentPositions, false);
});

test("backtest can hold more than one paper position at the same time", () => {
  const candles = makeCandles(100);
  const result = runBacktest(candles, { strategyMode: "legacy",
    months: 6, targetRR: 9, leverage: 10, riskPerTrade: 1, atrMultiplier: 100,
    dailyLossCap: 1000, maxTradesPerDay: 3, feeBps: 0, slippageBps: 0, fundingBpsPer8h: 0,
  }, 1000, new Date(candles[60].openTime));
  assert.ok(result.trades.length > 1, "expected more than one backtest entry");
  const hasConcurrentPositions = result.trades.some((first, i) =>
    result.trades.some((second, j) =>
      i !== j &&
      new Date(first.entryTime).getTime() < new Date(second.exitTime).getTime() &&
      new Date(second.entryTime).getTime() < new Date(first.exitTime).getTime(),
    ),
  );
  assert.equal(hasConcurrentPositions, true, "expected overlapping position lifetimes");
});

test("AI strategy indicators share closed-candle calculations and enforce 250-candle warmup", () => {
  const candles = makeCandles(300);
  const indicators = calculateAiStrategyIndicators(candles);
  assert.equal(indicators.ema200[198], null);
  assert.ok(indicators.ema200[199] != null);
  assert.ok(indicators.macd[250] != null);
  assert.ok(indicators.macdSignal[250] != null);
  assert.ok(indicators.sessionVwap[250] != null);
  assert.ok(indicators.relativeVolume[250] != null);
  assert.equal(MIN_AI_BACKTEST_HISTORY, 250);
  assert.equal(evaluateAiStrategySide(candles, indicators, 248), null);
  assert.ok([null, "long", "short"].includes(evaluateAiStrategySide(candles, indicators, 249)));
});

test("AI v2 backtest does not enter before its full indicator warmup", () => {
  const candles = makeCandles(100);
  const result = runBacktest(candles, {
    months: 6, targetRR: 3, leverage: 1, riskPerTrade: 1, atrMultiplier: 2.5,
    dailyLossCap: 3, maxTradesPerDay: 3, feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1,
  }, 1000, new Date(candles[60].openTime));
  assert.equal(result.trades.length, 0);
});


test("historical Black Swan assessment detects a sharp 15-minute BTC drop", () => {
  const candles = Array.from({ length: 6 }, (_, index) => ({
    openTime: index * CANDLE_INTERVAL_MS,
    open: 100,
    high: 101,
    low: 96,
    close: index === 5 ? 97 : 100,
    volume: 1,
  }));
  const result = assessHistoricalBlackSwan(candles, 5);
  assert.equal(result.triggered, true);
  assert.match(result.reason ?? "", /15-minute candle/);
});

test("historical Black Swan assessment detects a one-hour decline", () => {
  const candles = Array.from({ length: 6 }, (_, index) => ({
    openTime: index * CANDLE_INTERVAL_MS,
    open: 100 - index * 1.2,
    high: 101,
    low: 94,
    close: 100 - index * 1.2,
    volume: 1,
  }));
  const result = assessHistoricalBlackSwan(candles, 5);
  assert.equal(result.triggered, true);
  assert.match(result.reason ?? "", /1 hour/);
});

test("historical Black Swan assessment detects a 24-hour decline", () => {
  const candles = Array.from({ length: 97 }, (_, index) => ({
    openTime: index * CANDLE_INTERVAL_MS,
    open: 100 - index * (9 / 96),
    high: 101,
    low: 90,
    close: 100 - index * (9 / 96),
    volume: 1,
  }));
  const result = assessHistoricalBlackSwan(candles, 96);
  assert.equal(result.triggered, true);
  assert.match(result.reason ?? "", /24 hours/);
});

test("backtest persists adaptive management mode and continuation score for every fill", () => {
  const candles = makeCandles(320);
  const result = runBacktest(candles, {
    strategyMode: "legacy", months: 6, targetRR: 3, leverage: 5,
    riskPerTrade: 1, atrMultiplier: 2.5, dailyLossCap: 3, maxTradesPerDay: 3,
    feeBps: 4, slippageBps: 2, fundingBpsPer8h: 1,
  }, 1000, new Date(candles[60]!.openTime));
  assert.ok(result.trades.length > 0);
  for (const trade of result.trades) {
    assert.ok(["fixed_target", "adaptive_break_even", "trend_runner"].includes(trade.managementMode));
    assert.ok(Number.isFinite(trade.continuationScore));
    assert.ok(trade.continuationScore >= 0 && trade.continuationScore <= 85);
  }
});
