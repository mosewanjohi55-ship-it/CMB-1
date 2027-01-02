export const CANDLE_INTERVAL_MS = 15 * 60 * 1000;
export type HistoricalBlackSwanAssessment = {
  triggered: boolean;
  reason: string | null;
  oneBarDropPercent: number | null;
  fourBarDropPercent: number | null;
  dailyDropPercent: number | null;
};

export function assessHistoricalBlackSwan(candles: Candle[], index: number): HistoricalBlackSwanAssessment {
  const current = candles[index];
  if (!current || current.close <= 0) {
    return { triggered: false, reason: null, oneBarDropPercent: null, fourBarDropPercent: null, dailyDropPercent: null };
  }
  const percentDrop = (previous: number | undefined) =>
    previous != null && previous > 0 ? ((current.close - previous) / previous) * 100 : null;
  const oneBarDropPercent = percentDrop(candles[index - 1]?.close);
  const fourBarDropPercent = percentDrop(candles[index - 4]?.close);
  const dailyDropPercent = percentDrop(candles[index - 96]?.close);
  const intrabarDrop = current.open > 0 ? ((current.close - current.open) / current.open) * 100 : null;
  const reason =
    (oneBarDropPercent != null && oneBarDropPercent <= -2.5) || (intrabarDrop != null && intrabarDrop <= -2.5)
      ? "BTC 15-minute candle fell at least 2.5%"
      : fourBarDropPercent != null && fourBarDropPercent <= -4.5
        ? "BTC fell at least 4.5% over 1 hour"
        : dailyDropPercent != null && dailyDropPercent <= -8
          ? "BTC fell at least 8% over 24 hours"
          : null;
  return { triggered: reason !== null, reason, oneBarDropPercent, fourBarDropPercent, dailyDropPercent };
}

export const DEFAULT_ATR_MULTIPLIER = 2.5;
const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;

export type Candle = {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export const RISK_REWARD_TARGETS = [1.5, 2, 3, 9] as const;
export type RiskRewardTarget = (typeof RISK_REWARD_TARGETS)[number];

export function normalizeRiskRewardTarget(value: number): RiskRewardTarget {
  return RISK_REWARD_TARGETS.find((target) => target === value) ?? 3;
}

export function inferRiskRewardTarget(
  entryPrice: number,
  stopPrice: number,
  targetPrice: number,
): number {
  const stopDistance = Math.abs(entryPrice - stopPrice);
  if (!Number.isFinite(stopDistance) || stopDistance <= 0) return 3;
  const ratio = Math.abs(targetPrice - entryPrice) / stopDistance;
  return Number.isFinite(ratio) ? Number(ratio.toFixed(3)) : 3;
}

export function calculateTargetPrice(
  side: "long" | "short",
  entryPrice: number,
  stopPrice: number,
  targetRR: RiskRewardTarget,
): number {
  const targetDistance = Math.abs(entryPrice - stopPrice) * targetRR;
  return side === "long"
    ? entryPrice + targetDistance
    : entryPrice - targetDistance;
}

export type BacktestConfig = {
  months: number;
  targetRR: RiskRewardTarget;
  leverage: number;
  riskPerTrade: number;
  atrMultiplier: number;
  dailyLossCap: number;
  maxTradesPerDay: number;
  feeBps: number;
  slippageBps: number;
  fundingBpsPer8h: number;
  maxAggregateOpenRiskPercent?: number;
  strategyMode?: "ai_v2" | "legacy";
};

export type BacktestTradeResult = {
  side: "long" | "short";
  entryTime: string;
  exitTime: string;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  exitPrice: number;
  quantity: number;
  leverage: number;
  marginRequired: number;
  plannedRiskDollars: number;
  grossPnl: number;
  fees: number;
  slippage: number;
  funding: number;
  netPnl: number;
  exitReason: "stop" | "target" | "end_of_data";
  managementMode: "fixed_target" | "adaptive_break_even" | "trend_runner";
  continuationScore: number;
};

export type BacktestMetricsResult = {
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number | null;
  expectancy: number;
  maxDrawdown: number;
  longestLosingStreak: number;
  grossPnl: number;
  netPnl: number;
  totalFees: number;
  totalSlippage: number;
  totalFunding: number;
};

export type EquityPoint = { time: string; equity: number };
export type DailyPnl = { date: string; netPnl: number; tradeCount: number };
export type TradeCosts = {
  grossPnl: number;
  fees: number;
  slippage: number;
  funding: number;
  netPnl: number;
};

type Position = {
  side: "long" | "short";
  entryTime: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  quantity: number;
  marginRequired: number;
  initialStopPrice: number;
  managementMode: "fixed_target" | "adaptive_break_even" | "trend_runner";
  continuationScore: number;
};

export type BacktestCalculation = {
  trades: BacktestTradeResult[];
  metrics: BacktestMetricsResult;
  equityCurve: EquityPoint[];
  dailyPnl: DailyPnl[];
  startTime: string;
  endTime: string;
};

export function addUtcMonths(date: Date, months: number): Date {
  const result = new Date(date);
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export function riskGateStatus(
  tradesToday: number,
  realizedNetPnlToday: number,
  dailyLossCap: number,
  maxTradesPerDay: number,
  unrealizedNetPnlToday = 0,
): "within_limits" | "daily_cap_reached" | "trade_limit_reached" {
  if (realizedNetPnlToday + unrealizedNetPnlToday <= -dailyLossCap) return "daily_cap_reached";
  if (tradesToday >= maxTradesPerDay) return "trade_limit_reached";
  return "within_limits";
}
export function aggregateRiskGateStatus(
  currentRisk: number,
  proposedRisk: number,
  maxAggregateRisk: number,
): "within_limits" | "aggregate_risk_cap_reached" {
  if (currentRisk + proposedRisk > maxAggregateRisk) {
    return "aggregate_risk_cap_reached";
  }
  return "within_limits";
}

export function calculatePositionSize(
  riskDollars: number,
  entryPrice: number,
  stopPrice: number,
  leverage: number,
): { quantity: number; marginRequired: number } {
  const stopDistance = Math.abs(entryPrice - stopPrice);
  if (
    !Number.isFinite(riskDollars) ||
    !Number.isFinite(entryPrice) ||
    !Number.isFinite(stopPrice) ||
    !Number.isFinite(leverage) ||
    riskDollars <= 0 ||
    entryPrice <= 0 ||
    stopDistance <= 0 ||
    leverage < 1
  ) {
    throw new Error("Risk, entry, stop distance and leverage must be valid.");
  }
  const quantity = riskDollars / stopDistance;
  return {
    quantity,
    marginRequired: (quantity * entryPrice) / leverage,
  };
}

export function calculateCostAwarePositionSize(input: {
  side: "long" | "short";
  riskBudgetDollars: number;
  entryPrice: number;
  stopPrice: number;
  leverage: number;
  estimatedHoldingPeriodMs: number;
  feeBps: number;
  slippageBps: number;
  fundingBpsPer8h: number;
}): {
  quantity: number;
  marginRequired: number;
  estimatedStopLoss: number;
} {
  const {
    side, riskBudgetDollars, entryPrice, stopPrice, leverage,
    estimatedHoldingPeriodMs, feeBps, slippageBps, fundingBpsPer8h,
  } = input;
  if (
    !Number.isFinite(riskBudgetDollars) || riskBudgetDollars <= 0 ||
    !Number.isFinite(entryPrice) || entryPrice <= 0 ||
    !Number.isFinite(stopPrice) || stopPrice <= 0 ||
    !Number.isFinite(leverage) || leverage < 1 ||
    !Number.isFinite(estimatedHoldingPeriodMs) || estimatedHoldingPeriodMs < 0 ||
    ![feeBps, slippageBps, fundingBpsPer8h].every(
      value => Number.isFinite(value) && value >= 0,
    ) ||
    (side === "long" && stopPrice >= entryPrice) ||
    (side === "short" && stopPrice <= entryPrice)
  ) {
    throw new Error("Risk budget, prices, leverage, holding period and trading costs must be valid.");
  }
  const unitCosts = calculateTradeCosts({
    side, entryPrice, exitPrice: stopPrice, quantity: 1,
    entryTime: 0, exitTime: estimatedHoldingPeriodMs,
    feeBps, slippageBps, fundingBpsPer8h,
  });
  const estimatedLossPerUnit = -unitCosts.netPnl;
  if (!Number.isFinite(estimatedLossPerUnit) || estimatedLossPerUnit <= 0) {
    throw new Error("Estimated stop loss per unit must be positive.");
  }
  const quantity = riskBudgetDollars / estimatedLossPerUnit;
  return {
    quantity,
    marginRequired: (quantity * entryPrice) / leverage,
    estimatedStopLoss: quantity * estimatedLossPerUnit,
  };
}

export const AI_RISK_PERCENT = 1;

export const AUTOMATED_PAPER_MIN_CONFIDENCE = 83;

export function calculateRiskBudget(currentEquity: number, riskPercent: number, maximumRiskPercent = 5): number {
  if (!Number.isFinite(currentEquity) || currentEquity <= 0 ||
      !Number.isFinite(riskPercent) || riskPercent < 0.1 ||
      !Number.isFinite(maximumRiskPercent) || maximumRiskPercent <= 0 ||
      riskPercent > maximumRiskPercent) {
    throw new Error("Equity and risk percentage must be valid and within the configured maximum.");
  }
  return currentEquity * (riskPercent / 100);
}

export function calculateDailyLossLimit(currentEquity: number, dailyLossCapPercent: number): number {
  if (!Number.isFinite(currentEquity) || currentEquity <= 0 ||
      !Number.isFinite(dailyLossCapPercent) || dailyLossCapPercent <= 0 || dailyLossCapPercent > 100) {
    throw new Error("Current equity and daily loss percentage must be valid.");
  }
  return currentEquity * (dailyLossCapPercent / 100);
}

export function calculateAiPositionSize(input: {
  side: "long" | "short";
  currentEquity: number;
  entryPrice: number;
  stopPrice: number;
  leverage: number;
  estimatedHoldingPeriodMs: number;
  feeBps: number;
  slippageBps: number;
  fundingBpsPer8h: number;
}): {
  riskDollars: number;
  quantity: number;
  marginRequired: number;
  estimatedStopLoss: number;
} {
  const {
    side, currentEquity, entryPrice, stopPrice, leverage,
    estimatedHoldingPeriodMs, feeBps, slippageBps, fundingBpsPer8h,
  } = input;

  if (!Number.isFinite(currentEquity) || currentEquity <= 0) {
    throw new Error("Current equity must be positive and finite.");
  }
  if (
    !Number.isFinite(estimatedHoldingPeriodMs) ||
    estimatedHoldingPeriodMs < 0 ||
    ![feeBps, slippageBps, fundingBpsPer8h].every(
      value => Number.isFinite(value) && value >= 0,
    )
  ) {
    throw new Error("Holding period and trading costs must be valid.");
  }
  if (
    (side === "long" && stopPrice >= entryPrice) ||
    (side === "short" && stopPrice <= entryPrice)
  ) {
    throw new Error("Stop price must be beyond entry in the loss direction.");
  }

  const riskDollars = currentEquity * (AI_RISK_PERCENT / 100);
  const unitCosts = calculateTradeCosts({
    side,
    entryPrice,
    exitPrice: stopPrice,
    quantity: 1,
    entryTime: 0,
    exitTime: estimatedHoldingPeriodMs,
    feeBps,
    slippageBps,
    fundingBpsPer8h,
  });

  const estimatedLossPerUnit = -unitCosts.netPnl;
  if (!Number.isFinite(estimatedLossPerUnit) || estimatedLossPerUnit <= 0) {
    throw new Error("Estimated stop loss per unit must be positive.");
  }

  const quantity = riskDollars / estimatedLossPerUnit;
  const marginRequired = (quantity * entryPrice) / leverage;

  return {
    riskDollars,
    quantity,
    marginRequired,
    estimatedStopLoss: quantity * estimatedLossPerUnit,
  };
}


export type MaintenanceMarginBracket = {
  bracket: number;
  notionalFloor: number;
  notionalCap: number;
  maintMarginRatio: number;
  cum: number;
};

export function calculateLiquidationSafety(input: {
  side: "long" | "short";
  entryPrice: number;
  stopPrice: number;
  quantity: number;
  isolatedMargin: number;
  minimumBufferPercent: number;
  brackets: MaintenanceMarginBracket[];
}): {
  safe: boolean;
  liquidationPrice: number;
  maintenanceMargin: number;
  bufferPercent: number;
  bracket: number;
} {
  const {
    side, entryPrice, stopPrice, quantity, isolatedMargin,
    minimumBufferPercent, brackets,
  } = input;

  if (
    ![entryPrice, stopPrice, quantity, isolatedMargin, minimumBufferPercent]
      .every(Number.isFinite) ||
    entryPrice <= 0 || stopPrice <= 0 || quantity <= 0 ||
    isolatedMargin <= 0 || minimumBufferPercent < 0 ||
    !brackets.length
  ) {
    throw new Error("Invalid liquidation-safety inputs.");
  }

  if (
    (side === "long" && stopPrice >= entryPrice) ||
    (side === "short" && stopPrice <= entryPrice)
  ) {
    throw new Error("Stop price must be on the loss side of entry.");
  }

  const tiers = [...brackets].sort(
    (a, b) => a.notionalFloor - b.notionalFloor,
  );

  for (const tier of tiers) {
    if (
      ![tier.notionalFloor, tier.notionalCap, tier.maintMarginRatio, tier.cum]
        .every(Number.isFinite) ||
      tier.notionalFloor < 0 ||
      tier.notionalCap <= tier.notionalFloor ||
      tier.maintMarginRatio < 0 ||
      tier.maintMarginRatio >= 1 ||
      tier.cum < 0
    ) {
      throw new Error("Invalid Binance maintenance-margin bracket.");
    }
  }

  const findBracket = (notional: number) =>
    tiers.filter(tier =>
      notional >= tier.notionalFloor && notional <= tier.notionalCap
    ).at(-1);

  let tier = findBracket(entryPrice * quantity);
  if (!tier) throw new Error("No maintenance-margin bracket for position.");

  let liquidationPrice = 0;

  for (let i = 0; i < tiers.length + 2; i++) {
    const marginPerUnit = isolatedMargin / quantity;

    liquidationPrice = side === "long"
      ? (entryPrice - marginPerUnit - tier.cum / quantity) /
        (1 - tier.maintMarginRatio)
      : (entryPrice + marginPerUnit + tier.cum / quantity) /
        (1 + tier.maintMarginRatio);

    if (!Number.isFinite(liquidationPrice) || liquidationPrice <= 0) {
      throw new Error("Invalid estimated liquidation price.");
    }

    const nextTier = findBracket(liquidationPrice * quantity);
    if (!nextTier) {
      throw new Error("No maintenance-margin bracket at liquidation price.");
    }

    if (nextTier.bracket === tier.bracket) break;
    tier = nextTier;

    if (i === tiers.length + 1) {
      throw new Error("Liquidation bracket calculation did not converge.");
    }
  }

  const stopIsSafe = side === "long"
    ? stopPrice > liquidationPrice
    : stopPrice < liquidationPrice;

  const bufferPercent = side === "long"
    ? ((stopPrice - liquidationPrice) / stopPrice) * 100
    : ((liquidationPrice - stopPrice) / stopPrice) * 100;

  return {
    safe: stopIsSafe && bufferPercent >= minimumBufferPercent,
    liquidationPrice,
    maintenanceMargin: Math.max(
      0,
      liquidationPrice * quantity * tier.maintMarginRatio - tier.cum,
    ),
    bufferPercent,
    bracket: tier.bracket,
  };
}

export function calculateTradeCosts(input: {
  side: "long" | "short";
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  entryTime: number;
  exitTime: number;
  feeBps: number;
  slippageBps: number;
  fundingBpsPer8h: number;
}): TradeCosts {
  const direction = input.side === "long" ? 1 : -1;
  const slipRate = input.slippageBps / 10_000;
  const entryExecution =
    input.side === "long"
      ? input.entryPrice * (1 + slipRate)
      : input.entryPrice * (1 - slipRate);
  const exitExecution =
    input.side === "long"
      ? input.exitPrice * (1 - slipRate)
      : input.exitPrice * (1 + slipRate);
  const grossPnl =
    direction * (input.exitPrice - input.entryPrice) * input.quantity;
  const slippage =
    (Math.abs(entryExecution - input.entryPrice) +
      Math.abs(exitExecution - input.exitPrice)) *
    input.quantity;
  const fees =
    (entryExecution + exitExecution) *
    input.quantity *
    (input.feeBps / 10_000);
  // Paper funding is modeled in completed 8-hour holding intervals. Do not
  // accrue a fractional interval before a full interval has elapsed.
  const completedFundingIntervals = Math.floor(
    Math.max(0, input.exitTime - input.entryTime) / EIGHT_HOURS_MS,
  );
  const funding =
    entryExecution *
    input.quantity *
    (input.fundingBpsPer8h / 10_000) *
    completedFundingIntervals;
  return {
    grossPnl,
    fees,
    slippage,
    funding,
    netPnl: grossPnl - slippage - fees - funding,
  };
}

export function calculateIndicators(candles: Candle[]) {
  const closes = candles.map((candle) => candle.close);
  const ema20 = exponentialMovingAverage(closes, 20);
  const ema50 = exponentialMovingAverage(closes, 50);
  const rsi14 = relativeStrengthIndex(closes, 14);
  const atr14 = averageTrueRange(candles, 14);
  return { ema20, ema50, rsi14, atr14 };
}

export const MIN_AI_BACKTEST_HISTORY = 250;
export type AiStrategyIndicators = ReturnType<typeof calculateIndicators> & {
  ema200: Array<number | null>;
  macd: Array<number | null>;
  macdSignal: Array<number | null>;
  sessionVwap: Array<number | null>;
  relativeVolume: Array<number | null>;
};

/** Closed-candle indicators used by the AI strategy and its backtest. */
export function calculateAiStrategyIndicators(candles: Candle[]): AiStrategyIndicators {
  const base = calculateIndicators(candles);
  const closes = candles.map(candle => candle.close);
  const ema12 = exponentialMovingAverage(closes, 12);
  const ema26 = exponentialMovingAverage(closes, 26);
  const macd = closes.map((_, index) =>
    ema12[index] == null || ema26[index] == null ? null : ema12[index]! - ema26[index]!,
  );
  const macdSignal = exponentialMovingAverage(macd.map(value => value ?? 0), 9);
  const sessionVwap: Array<number | null> = Array(candles.length).fill(null);
  const relativeVolume: Array<number | null> = Array(candles.length).fill(null);
  let sessionDay = "";
  let sessionVolume = 0;
  let sessionPriceVolume = 0;

  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index];
    const day = new Date(candle.openTime).toISOString().slice(0, 10);
    if (day !== sessionDay) {
      sessionDay = day;
      sessionVolume = 0;
      sessionPriceVolume = 0;
    }
    sessionVolume += candle.volume;
    sessionPriceVolume += ((candle.high + candle.low + candle.close) / 3) * candle.volume;
    sessionVwap[index] = sessionVolume > 0 ? sessionPriceVolume / sessionVolume : null;
    if (index >= 20) {
      const averageVolume = candles.slice(index - 20, index)
        .reduce((sum, previous) => sum + previous.volume, 0) / 20;
      relativeVolume[index] = averageVolume > 0 ? candle.volume / averageVolume : 0;
    }
  }

  return {
    ...base,
    ema200: exponentialMovingAverage(closes, 200),
    macd,
    macdSignal,
    sessionVwap,
    relativeVolume,
  };
}

export function evaluateAiStrategySide(
  candles: Candle[],
  indicators: AiStrategyIndicators,
  index: number,
): "long" | "short" | null {
  if (index < MIN_AI_BACKTEST_HISTORY - 1 || index <= 0 || index >= candles.length) return null;
  const candle = candles[index], previous = candles[index - 1];
  const fast = indicators.ema20[index], medium = indicators.ema50[index];
  const longTerm = indicators.ema200[index], rsi = indicators.rsi14[index];
  const macd = indicators.macd[index], macdSignal = indicators.macdSignal[index];
  const vwap = indicators.sessionVwap[index], relativeVolume = indicators.relativeVolume[index];
  if ([fast, medium, longTerm, rsi, macd, macdSignal, vwap, relativeVolume]
    .some(value => value == null) || (indicators.atr14[index] ?? 0) <= 0) return null;

  const longScore = [
    fast! > medium! && medium! > longTerm!,
    rsi! >= 52 && rsi! <= 68,
    candle.close > fast! && candle.close > previous.close,
    macd! > macdSignal!,
    candle.close > vwap!,
    relativeVolume! >= 0.8,
  ].filter(Boolean).length;
  const shortScore = [
    fast! < medium! && medium! < longTerm!,
    rsi! >= 32 && rsi! <= 48,
    candle.close < fast! && candle.close < previous.close,
    macd! < macdSignal!,
    candle.close < vwap!,
    relativeVolume! >= 0.8,
  ].filter(Boolean).length;
  if (longScore >= 5 && longScore > shortScore) return "long";
  if (shortScore >= 5 && shortScore > longScore) return "short";
  return null;
}

function exponentialMovingAverage(
  values: number[],
  period: number,
): Array<number | null> {
  const output: Array<number | null> = Array(values.length).fill(null);
  if (values.length < period) return output;

  let average = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  output[period - 1] = average;
  const multiplier = 2 / (period + 1);
  for (let index = period; index < values.length; index += 1) {
    average = (values[index] - average) * multiplier + average;
    output[index] = average;
  }
  return output;
}

function relativeStrengthIndex(
  closes: number[],
  period: number,
): Array<number | null> {
  const output: Array<number | null> = Array(closes.length).fill(null);
  if (closes.length <= period) return output;

  let gains = 0;
  let losses = 0;
  for (let index = 1; index <= period; index += 1) {
    const change = closes[index] - closes[index - 1];
    gains += Math.max(change, 0);
    losses += Math.max(-change, 0);
  }

  let averageGain = gains / period;
  let averageLoss = losses / period;
  output[period] = rsiFromAverages(averageGain, averageLoss);

  for (let index = period + 1; index < closes.length; index += 1) {
    const change = closes[index] - closes[index - 1];
    averageGain =
      (averageGain * (period - 1) + Math.max(change, 0)) / period;
    averageLoss =
      (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
    output[index] = rsiFromAverages(averageGain, averageLoss);
  }
  return output;
}

function rsiFromAverages(gain: number, loss: number): number {
  if (loss === 0) return gain === 0 ? 50 : 100;
  const relativeStrength = gain / loss;
  return 100 - 100 / (1 + relativeStrength);
}

function averageTrueRange(
  candles: Candle[],
  period: number,
): Array<number | null> {
  const output: Array<number | null> = Array(candles.length).fill(null);
  if (candles.length < period) return output;

  const ranges = candles.map((candle, index) => {
    if (index === 0) return candle.high - candle.low;
    const previousClose = candles[index - 1].close;
    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previousClose),
      Math.abs(candle.low - previousClose),
    );
  });

  let average =
    ranges.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  output[period - 1] = average;
  for (let index = period; index < candles.length; index += 1) {
    average = (average * (period - 1) + ranges[index]) / period;
    output[index] = average;
  }
  return output;
}

export function validateCandles(candles: Candle[]): string | null {
  if (candles.length < 50) {
    return "At least 50 closed 15-minute candles are required for EMA50 warm-up.";
  }

  let previousTime = -Infinity;
  for (const candle of candles) {
    const values = [
      candle.open,
      candle.high,
      candle.low,
      candle.close,
      candle.volume,
    ];
    if (
      !Number.isSafeInteger(candle.openTime) ||
      candle.openTime % CANDLE_INTERVAL_MS !== 0 ||
      values.some((value) => !Number.isFinite(value)) ||
      candle.open <= 0 ||
      candle.close <= 0 ||
      candle.high <= 0 ||
      candle.low <= 0 ||
      candle.volume < 0 ||
      candle.high < Math.max(candle.open, candle.close, candle.low) ||
      candle.low > Math.min(candle.open, candle.close, candle.high)
    ) {
      return "Candle data has invalid 15-minute timestamps or OHLCV values.";
    }
    if (candle.openTime <= previousTime) {
      return "Candle timestamps must be unique and in ascending order.";
    }
    if (
      previousTime !== -Infinity &&
      candle.openTime - previousTime !== CANDLE_INTERVAL_MS
    ) {
      return "Candle history contains a missing 15-minute candle.";
    }
    previousTime = candle.openTime;
  }
  return null;
}

function updateBacktestManagement(
  position: Position,
  candles: Candle[],
  indicators: AiStrategyIndicators,
  candleIndex: number,
  currentCandle: Candle,
  config: BacktestConfig,
): void {
  const signalIndex = candleIndex - 1;
  if (signalIndex < 199) return;
  const closed = candles.slice(0, signalIndex + 1);
  const fast = indicators.ema20[signalIndex];
  const medium = indicators.ema50[signalIndex];
  const slow = indicators.ema200[signalIndex];
  const momentumBase = closed[signalIndex - 32]?.close;
  const latestClose = closed[signalIndex]?.close;
  const trendAligned = fast != null && medium != null && slow != null &&
    (position.side === "long" ? fast > medium && medium > slow : fast < medium && medium < slow);
  const momentumAligned = momentumBase != null && latestClose != null &&
    (position.side === "long" ? latestClose > momentumBase : latestClose < momentumBase);
  const trendScore = trendAligned && momentumAligned ? 25 : trendAligned || momentumAligned ? 12 : 0;

  const hourlyCloses: number[] = [];
  for (let index = 3; index <= signalIndex; index += 4) hourlyCloses.push(closed[index]!.close);
  const hourlyFast = hourlyCloses.length >= 20 ? exponentialMovingAverage(hourlyCloses, 20).at(-1) : null;
  const hourlySlow = hourlyCloses.length >= 50 ? exponentialMovingAverage(hourlyCloses, 50).at(-1) : null;
  const higherTimeframeScore = hourlyFast != null && hourlySlow != null &&
    (position.side === "long" ? hourlyFast > hourlySlow : hourlyFast < hourlySlow) ? 20 : 0;

  const structureWindow = closed.slice(Math.max(0, signalIndex - 23), signalIndex + 1);
  const firstHalf = structureWindow.slice(0, 12), secondHalf = structureWindow.slice(12);
  let structureScore = 0;
  if (firstHalf.length === 12 && secondHalf.length === 12) {
    const firstHigh = Math.max(...firstHalf.map(item => item.high));
    const secondHigh = Math.max(...secondHalf.map(item => item.high));
    const firstLow = Math.min(...firstHalf.map(item => item.low));
    const secondLow = Math.min(...secondHalf.map(item => item.low));
    const aligned = position.side === "long"
      ? secondHigh > firstHigh && secondLow > firstLow
      : secondHigh < firstHigh && secondLow < firstLow;
    const opposed = position.side === "long"
      ? secondHigh < firstHigh && secondLow < firstLow
      : secondHigh > firstHigh && secondLow > firstLow;
    structureScore = aligned ? 20 : opposed ? 0 : 8;
  }

  const relativeVolume = indicators.relativeVolume[signalIndex] ?? 0;
  const volumeScore = relativeVolume >= 1.5 ? 10 : relativeVolume >= 0.9 ? 7 : relativeVolume >= 0.6 ? 3 : 0;
  const currentAtr = indicators.atr14[signalIndex] ?? 0;
  const atrHistory = indicators.atr14.slice(Math.max(0, signalIndex - 60), signalIndex)
    .filter((value): value is number => value != null && value > 0).sort((a, b) => a - b);
  const medianAtr = atrHistory.length ? atrHistory[Math.floor(atrHistory.length / 2)]! : 0;
  const volatilityRatio = medianAtr > 0 ? currentAtr / medianAtr : Number.POSITIVE_INFINITY;
  const volatilityScore = volatilityRatio >= 0.7 && volatilityRatio < 1.4 ? 10
    : volatilityRatio >= 1.4 && volatilityRatio < 1.8 ? 3 : 0;
  // Historical order-book snapshots are not available in the candle file; no order-flow points are fabricated.
  const score = trendScore + higherTimeframeScore + structureScore + volumeScore + volatilityScore;
  position.continuationScore = score;

  const riskDistance = Math.abs(position.entryPrice - position.initialStopPrice);
  const favourableMove = position.side === "long"
    ? currentCandle.open - position.entryPrice
    : position.entryPrice - currentCandle.open;
  const rMultiple = riskDistance > 0 ? favourableMove / riskDistance : 0;
  if (score >= 70 && rMultiple >= 1) position.managementMode = "trend_runner";
  else if (position.managementMode === "trend_runner" && score >= 50) position.managementMode = "trend_runner";
  else if (rMultiple >= 1) position.managementMode = "adaptive_break_even";
  else position.managementMode = "fixed_target";

  if (position.managementMode === "adaptive_break_even") {
    let low = position.side === "long" ? position.entryPrice : position.entryPrice * 0.5;
    let high = position.side === "long" ? position.entryPrice * 1.5 : position.entryPrice;
    for (let iteration = 0; iteration < 70; iteration += 1) {
      const middle = (low + high) / 2;
      const net = calculateTradeCosts({
        side: position.side, entryPrice: position.entryPrice, exitPrice: middle,
        quantity: 1, entryTime: position.entryTime, exitTime: currentCandle.openTime,
        feeBps: config.feeBps, slippageBps: config.slippageBps,
        fundingBpsPer8h: config.fundingBpsPer8h,
      }).netPnl;
      if (position.side === "long") {
        if (net >= 0) high = middle; else low = middle;
      } else {
        if (net >= 0) low = middle; else high = middle;
      }
    }
    const breakEven = (low + high) / 2;
    position.stopPrice = position.side === "long"
      ? Math.max(position.stopPrice, Math.min(breakEven, currentCandle.open * 0.999))
      : Math.min(position.stopPrice, Math.max(breakEven, currentCandle.open * 1.001));
  } else if (position.managementMode === "trend_runner" && currentAtr > 0) {
    const recent = closed.slice(-6);
    const swing = position.side === "long"
      ? Math.min(...recent.map(item => item.low))
      : Math.max(...recent.map(item => item.high));
    let low = position.side === "long" ? position.entryPrice : position.entryPrice * 0.5;
    let high = position.side === "long" ? position.entryPrice * 1.5 : position.entryPrice;
    for (let iteration = 0; iteration < 70; iteration += 1) {
      const middle = (low + high) / 2;
      const net = calculateTradeCosts({
        side: position.side, entryPrice: position.entryPrice, exitPrice: middle,
        quantity: 1, entryTime: position.entryTime, exitTime: currentCandle.openTime,
        feeBps: config.feeBps, slippageBps: config.slippageBps,
        fundingBpsPer8h: config.fundingBpsPer8h,
      }).netPnl;
      if (position.side === "long") {
        if (net >= 0) high = middle; else low = middle;
      } else {
        if (net >= 0) low = middle; else high = middle;
      }
    }
    const breakEvenFloor = (low + high) / 2;
    const candidate = position.side === "long"
      ? Math.max(breakEvenFloor, swing - currentAtr * 0.5)
      : Math.min(breakEvenFloor, swing + currentAtr * 0.5);
    position.stopPrice = position.side === "long"
      ? Math.max(position.stopPrice, Math.min(candidate, currentCandle.open * 0.999))
      : Math.min(position.stopPrice, Math.max(candidate, currentCandle.open * 1.001));
  }
}

export function runBacktest(
  inputCandles: Candle[],
  config: BacktestConfig,
  initialBalance: number,
  windowStart: Date,
): BacktestCalculation {
  const candles = inputCandles.filter(
    (candle) => candle.openTime + CANDLE_INTERVAL_MS <= Date.now(),
  );
  const validationError = validateCandles(candles);
  if (validationError) throw new Error(validationError);

  const indicators = calculateAiStrategyIndicators(candles);
  const entryCounts = new Map<string, number>();
  const realizedByDay = new Map<string, number>();
  const trades: BacktestTradeResult[] = [];
  const equityCurve: EquityPoint[] = [
    { time: windowStart.toISOString(), equity: initialBalance },
  ];

  let equity = initialBalance;
  let positions: Position[] = [];
  let blackSwanCooldownUntilIndex = -1;

  const finishPosition = (
    current: Position,
    exitBasePrice: number,
    exitTime: number,
    exitReason: BacktestTradeResult["exitReason"],
  ) => {
    const costs = calculateTradeCosts({
      side: current.side,
      entryPrice: current.entryPrice,
      exitPrice: exitBasePrice,
      quantity: current.quantity,
      entryTime: current.entryTime,
      exitTime,
      feeBps: config.feeBps,
      slippageBps: config.slippageBps,
      fundingBpsPer8h: config.fundingBpsPer8h,
    });
    const trade: BacktestTradeResult = {
      side: current.side,
      entryTime: new Date(current.entryTime).toISOString(),
      exitTime: new Date(exitTime).toISOString(),
      entryPrice: current.entryPrice,
      stopPrice: current.stopPrice,
      targetPrice: current.targetPrice,
      exitPrice: exitBasePrice,
      quantity: current.quantity,
      leverage: config.leverage,
      marginRequired: current.marginRequired,
      plannedRiskDollars: current.quantity * Math.abs(current.entryPrice - current.initialStopPrice),
      ...costs,
      exitReason,
      managementMode: current.managementMode,
      continuationScore: current.continuationScore,
    };
    trades.push(trade);
    equity += costs.netPnl;
    const day = new Date(exitTime).toISOString().slice(0, 10);
    realizedByDay.set(day, (realizedByDay.get(day) ?? 0) + costs.netPnl);
  };

  const inspectExit = (current: Position, candle: Candle): boolean => {
    const long = current.side === "long";
    const stopHit = long
      ? candle.open <= current.stopPrice || candle.low <= current.stopPrice
      : candle.open >= current.stopPrice || candle.high >= current.stopPrice;
    const targetHit = current.managementMode !== "trend_runner" && (long
      ? candle.high >= current.targetPrice
      : candle.low <= current.targetPrice);
    if (stopHit) {
      const gapThroughStop = long
        ? candle.open <= current.stopPrice
        : candle.open >= current.stopPrice;
      finishPosition(current, gapThroughStop ? candle.open : current.stopPrice, candle.openTime, "stop");
      return true;
    }
    if (targetHit) {
      finishPosition(current, current.targetPrice, candle.openTime, "target");
      return true;
    }
    return false;
  };

  for (let index = 1; index < candles.length; index += 1) {
    const candle = candles[index];
    const blackSwan = assessHistoricalBlackSwan(candles, index);
    if (blackSwan.triggered) blackSwanCooldownUntilIndex = Math.max(blackSwanCooldownUntilIndex, index + 4);
    let closedOnThisCandle = false;

    const stillOpen: Position[] = [];
    for (const position of positions) {
      updateBacktestManagement(position, candles, indicators, index, candle, config);
      if (inspectExit(position, candle)) closedOnThisCandle = true;
      else stillOpen.push(position);
    }
    positions = stillOpen;

    // Record a chronological mark-to-market equity point on every candle,
    // including candles where no new entry signal is available.
    const markedUnrealized = positions.reduce((sum, position) => sum + calculateTradeCosts({
      side: position.side,
      entryPrice: position.entryPrice,
      exitPrice: candle.close,
      quantity: position.quantity,
      entryTime: position.entryTime,
      exitTime: candle.openTime + CANDLE_INTERVAL_MS,
      feeBps: config.feeBps,
      slippageBps: config.slippageBps,
      fundingBpsPer8h: config.fundingBpsPer8h,
    }).netPnl, 0);
    if (candle.openTime >= windowStart.getTime()) {
      equityCurve.push({
        time: new Date(candle.openTime + CANDLE_INTERVAL_MS).toISOString(),
        equity: equity + markedUnrealized,
      });
    }

    const signalIndex = index - 1;
    if (closedOnThisCandle || candle.openTime < windowStart.getTime()) continue;

    const atr = indicators.atr14[signalIndex];
    if (atr == null || atr <= 0) continue;
    let side: Position["side"] | null = null;
    if (config.strategyMode === "legacy") {
      const fast = indicators.ema20[signalIndex];
      const slow = indicators.ema50[signalIndex];
      const rsi = indicators.rsi14[signalIndex];
      if (fast == null || slow == null || rsi == null) continue;
      side = fast > slow && rsi >= 52 && rsi <= 68
        ? "long"
        : fast < slow && rsi >= 32 && rsi <= 48 ? "short" : null;
    } else {
      side = evaluateAiStrategySide(candles, indicators, signalIndex);
    }
    if (!side) continue;
    // Historical crash protection: preserve existing positions and their exits,
    // but suspend fresh entries during a shock and for four subsequent 15m candles.
    if (index <= blackSwanCooldownUntilIndex) continue;

    const entryDay = new Date(candle.openTime).toISOString().slice(0, 10);
    const entriesToday = entryCounts.get(entryDay) ?? 0;
    const unrealizedToday = positions.reduce((sum, position) => {
      if (new Date(position.entryTime).toISOString().slice(0, 10) !== entryDay) return sum;
      return sum + calculateTradeCosts({
        side: position.side,
        entryPrice: position.entryPrice,
        exitPrice: candle.open,
        quantity: position.quantity,
        entryTime: position.entryTime,
        exitTime: candle.openTime,
        feeBps: config.feeBps,
        slippageBps: config.slippageBps,
        fundingBpsPer8h: config.fundingBpsPer8h,
      }).netPnl;
    }, 0);
    const pnlToday = realizedByDay.get(entryDay) ?? 0;
    if (riskGateStatus(
      entriesToday, pnlToday, config.dailyLossCap, config.maxTradesPerDay, unrealizedToday,
    ) !== "within_limits") continue;

    const entryPrice = candle.open;
    const stopDistance = atr * config.atrMultiplier;
    const stopPrice = side === "long" ? entryPrice - stopDistance : entryPrice + stopDistance;
    if (stopPrice <= 0 || stopDistance <= 0) continue;

    const unrealizedAll = positions.reduce((sum, position) => sum + calculateTradeCosts({
      side: position.side,
      entryPrice: position.entryPrice,
      exitPrice: candle.open,
      quantity: position.quantity,
      entryTime: position.entryTime,
      exitTime: candle.openTime,
      feeBps: config.feeBps,
      slippageBps: config.slippageBps,
      fundingBpsPer8h: config.fundingBpsPer8h,
    }).netPnl, 0);
    const currentEquity = equity + unrealizedAll;
    const riskDollars = currentEquity * (AI_RISK_PERCENT / 100);
    if (!Number.isFinite(riskDollars) || riskDollars <= 0) continue;

    const { quantity, marginRequired } = calculatePositionSize(
      riskDollars, entryPrice, stopPrice, config.leverage,
    );
    const reservedMargin = positions.reduce((sum, position) => sum + position.marginRequired, 0);
    if (marginRequired > Math.max(0, currentEquity - reservedMargin)) continue;

    const currentAggregateRisk = positions.reduce(
      (sum, position) => sum + position.quantity * Math.abs(position.entryPrice - position.stopPrice),
      0,
    );
    const proposedRisk = quantity * stopDistance;
    const aggregateRiskLimit = currentEquity * ((config.maxAggregateOpenRiskPercent ?? 3) / 100);
    if (aggregateRiskGateStatus(currentAggregateRisk, proposedRisk, aggregateRiskLimit) !== "within_limits") continue;

    const targetPrice = calculateTargetPrice(side, entryPrice, stopPrice, config.targetRR);
    const newPosition: Position = {
      side, entryTime: candle.openTime, entryPrice, stopPrice, targetPrice,
      quantity, marginRequired, initialStopPrice: stopPrice,
      managementMode: "fixed_target", continuationScore: 0,
    };
    positions.push(newPosition);
    entryCounts.set(entryDay, entriesToday + 1);
    // Include the new position in this candle's closing mark-to-market.
    // If it exits on the entry candle, the point instead reflects realized equity.
    if (inspectExit(newPosition, candle)) {
      positions = positions.filter((position) => position !== newPosition);
    }
    const lastPoint = equityCurve[equityCurve.length - 1];
    if (lastPoint?.time === new Date(candle.openTime + CANDLE_INTERVAL_MS).toISOString()) {
      const closingUnrealized = positions.reduce((sum, position) => sum + calculateTradeCosts({
        side: position.side,
        entryPrice: position.entryPrice,
        exitPrice: candle.close,
        quantity: position.quantity,
        entryTime: position.entryTime,
        exitTime: candle.openTime + CANDLE_INTERVAL_MS,
        feeBps: config.feeBps,
        slippageBps: config.slippageBps,
        fundingBpsPer8h: config.fundingBpsPer8h,
      }).netPnl, 0);
      equityCurve[equityCurve.length - 1] = {
        time: lastPoint.time,
        equity: equity + closingUnrealized,
      };
    }

  }

  if (candles.length > 0) {
    const last = candles[candles.length - 1];
    const exitTime = last.openTime + CANDLE_INTERVAL_MS;
    for (const position of positions) {
      finishPosition(position, last.close, exitTime, "end_of_data");
    }
    const finalPoint = { time: new Date(exitTime).toISOString(), equity };
    if (equityCurve[equityCurve.length - 1]?.time === finalPoint.time) {
      equityCurve[equityCurve.length - 1] = finalPoint;
    } else {
      equityCurve.push(finalPoint);
    }
  }

  const metrics = calculateMetrics(trades, equityCurve);
  const dailyMap = new Map<string, DailyPnl>();
  for (const trade of trades) {
    const date = trade.exitTime.slice(0, 10);
    const day = dailyMap.get(date) ?? { date, netPnl: 0, tradeCount: 0 };
    day.netPnl += trade.netPnl;
    day.tradeCount += 1;
    dailyMap.set(date, day);
  }

  return {
    trades,
    metrics,
    equityCurve,
    dailyPnl: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    startTime: new Date(Math.max(windowStart.getTime(), candles[0].openTime)).toISOString(),
    endTime: new Date(candles[candles.length - 1].openTime + CANDLE_INTERVAL_MS).toISOString(),
  };
}
export function calculateMaxDrawdown(equityCurve: EquityPoint[]): number {
  let peak = equityCurve[0]?.equity ?? 0;
  let maxDrawdown = 0;
  for (const point of equityCurve) {
    peak = Math.max(peak, point.equity);
    maxDrawdown = Math.max(maxDrawdown, peak - point.equity);
  }
  return maxDrawdown;
}

function calculateMetrics(
  trades: BacktestTradeResult[],
  equityCurve: EquityPoint[],
): BacktestMetricsResult {
  const wins = trades.filter((trade) => trade.netPnl > 0);
  const losses = trades.filter((trade) => trade.netPnl < 0);
  const grossWins = wins.reduce((sum, trade) => sum + trade.netPnl, 0);
  const grossLosses = losses.reduce((sum, trade) => sum + trade.netPnl, 0);
  let currentLosingStreak = 0;
  let longestLosingStreak = 0;

  for (const trade of trades) {
    if (trade.netPnl < 0) {
      currentLosingStreak += 1;
      longestLosingStreak = Math.max(longestLosingStreak, currentLosingStreak);
    } else {
      currentLosingStreak = 0;
    }
  }

  const netPnl = trades.reduce((sum, trade) => sum + trade.netPnl, 0);
  return {
    tradeCount: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length === 0 ? 0 : (wins.length / trades.length) * 100,
    profitFactor:
      grossLosses === 0
        ? wins.length > 0
          ? null
          : 0
        : grossWins / Math.abs(grossLosses),
    expectancy: trades.length === 0 ? 0 : netPnl / trades.length,
    maxDrawdown: calculateMaxDrawdown(equityCurve),
    longestLosingStreak,
    grossPnl: trades.reduce((sum, trade) => sum + trade.grossPnl, 0),
    netPnl,
    totalFees: trades.reduce((sum, trade) => sum + trade.fees, 0),
    totalSlippage: trades.reduce((sum, trade) => sum + trade.slippage, 0),
    totalFunding: trades.reduce((sum, trade) => sum + trade.funding, 0),
  };
}
