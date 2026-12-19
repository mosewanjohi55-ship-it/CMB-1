export const CANDLE_INTERVAL_MS = 15 * 60 * 1000;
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
  return RISK_REWARD_TARGETS.find((target) => target === value) ?? 9;
}

export function inferRiskRewardTarget(
  entryPrice: number,
  stopPrice: number,
  targetPrice: number,
): number {
  const stopDistance = Math.abs(entryPrice - stopPrice);
  if (!Number.isFinite(stopDistance) || stopDistance <= 0) return 9;
  const ratio = Math.abs(targetPrice - entryPrice) / stopDistance;
  return Number.isFinite(ratio) ? Number(ratio.toFixed(3)) : 9;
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
  dailyLossCap: number;
  maxTradesPerDay: number;
  feeBps: number;
  slippageBps: number;
  fundingBpsPer8h: number;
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
): "within_limits" | "daily_cap_reached" | "trade_limit_reached" {
  if (realizedNetPnlToday <= -dailyLossCap) return "daily_cap_reached";
  if (tradesToday >= maxTradesPerDay) return "trade_limit_reached";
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
  const funding =
    entryExecution *
    input.quantity *
    (input.fundingBpsPer8h / 10_000) *
    (Math.max(0, input.exitTime - input.entryTime) / EIGHT_HOURS_MS);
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
    previousTime = candle.openTime;
  }
  return null;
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

  const indicators = calculateIndicators(candles);
  const entryCounts = new Map<string, number>();
  const realizedByDay = new Map<string, number>();
  const trades: BacktestTradeResult[] = [];
  const equityCurve: EquityPoint[] = [
    { time: windowStart.toISOString(), equity: initialBalance },
  ];

  let equity = initialBalance;
  let position: Position | null = null;
  let closedOnThisCandle = false;

  const finishPosition = (
    exitBasePrice: number,
    exitTime: number,
    exitReason: BacktestTradeResult["exitReason"],
  ) => {
    if (!position) return;
    const current = position;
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
      plannedRiskDollars: config.riskPerTrade,
      ...costs,
      exitReason,
    };
    trades.push(trade);
    equity += costs.netPnl;
    equityCurve.push({ time: trade.exitTime, equity });

    const day = new Date(exitTime).toISOString().slice(0, 10);
    realizedByDay.set(
      day,
      (realizedByDay.get(day) ?? 0) + costs.netPnl,
    );
    position = null;
  };

  const inspectExit = (candle: Candle) => {
    if (!position) return false;
    const long = position.side === "long";
    const stopHit =
      long
        ? candle.open <= position.stopPrice || candle.low <= position.stopPrice
        : candle.open >= position.stopPrice || candle.high >= position.stopPrice;
    const targetHit =
      long
        ? candle.high >= position.targetPrice
        : candle.low <= position.targetPrice;

    // If one candle touches both levels, assume the stop was filled first.
    if (stopHit) {
      const gapThroughStop =
        long
          ? candle.open <= position.stopPrice
          : candle.open >= position.stopPrice;
      finishPosition(
        gapThroughStop ? candle.open : position.stopPrice,
        candle.openTime,
        "stop",
      );
      return true;
    }
    if (targetHit) {
      finishPosition(position.targetPrice, candle.openTime, "target");
      return true;
    }
    return false;
  };

  for (let index = 1; index < candles.length; index += 1) {
    const candle = candles[index];
    closedOnThisCandle = false;

    if (position && inspectExit(candle)) {
      closedOnThisCandle = true;
    }

    const signalIndex = index - 1;
    if (
      position ||
      closedOnThisCandle ||
      candle.openTime < windowStart.getTime()
    ) {
      continue;
    }

    const { ema20, ema50, rsi14, atr14 } = indicators;
    const fast = ema20[signalIndex];
    const slow = ema50[signalIndex];
    const rsi = rsi14[signalIndex];
    const atr = atr14[signalIndex];
    if (fast == null || slow == null || rsi == null || atr == null || atr <= 0) {
      continue;
    }

    const side: Position["side"] | null =
      fast > slow && rsi >= 52 && rsi <= 68
        ? "long"
        : fast < slow && rsi >= 32 && rsi <= 48
          ? "short"
          : null;
    if (!side) continue;

    const entryDay = new Date(candle.openTime).toISOString().slice(0, 10);
    const entriesToday = entryCounts.get(entryDay) ?? 0;
    const pnlToday = realizedByDay.get(entryDay) ?? 0;
    if (
      riskGateStatus(
        entriesToday,
        pnlToday,
        config.dailyLossCap,
        config.maxTradesPerDay,
      ) !== "within_limits"
    ) {
      continue;
    }

    const entryPrice = candle.open;
    const stopPrice = side === "long" ? entryPrice - atr : entryPrice + atr;
    const stopDistance = Math.abs(entryPrice - stopPrice);
    if (stopPrice <= 0 || stopDistance <= 0) continue;

    const { quantity, marginRequired } = calculatePositionSize(
      config.riskPerTrade,
      entryPrice,
      stopPrice,
      config.leverage,
    );
    if (marginRequired > Math.max(0, equity)) continue;

    const targetPrice = calculateTargetPrice(
      side,
      entryPrice,
      stopPrice,
      config.targetRR,
    );
    position = {
      side,
      entryTime: candle.openTime,
      entryPrice,
      stopPrice,
      targetPrice,
      quantity,
      marginRequired,
    };
    entryCounts.set(entryDay, entriesToday + 1);

    // Entry is at this candle's open; any subsequent stop/target touch is valid.
    if (inspectExit(candle)) closedOnThisCandle = true;
  }

  if (position && candles.length > 0) {
    const last = candles[candles.length - 1];
    finishPosition(last.close, last.openTime + CANDLE_INTERVAL_MS, "end_of_data");
  }

  const metrics = calculateMetrics(trades, initialBalance);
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
    startTime: new Date(
      Math.max(windowStart.getTime(), candles[0].openTime),
    ).toISOString(),
    endTime: new Date(
      candles[candles.length - 1].openTime + CANDLE_INTERVAL_MS,
    ).toISOString(),
  };
}

function calculateMetrics(
  trades: BacktestTradeResult[],
  initialBalance: number,
): BacktestMetricsResult {
  const wins = trades.filter((trade) => trade.netPnl > 0);
  const losses = trades.filter((trade) => trade.netPnl < 0);
  const grossWins = wins.reduce((sum, trade) => sum + trade.netPnl, 0);
  const grossLosses = losses.reduce((sum, trade) => sum + trade.netPnl, 0);
  let equity = initialBalance;
  let peak = initialBalance;
  let maxDrawdown = 0;
  let currentLosingStreak = 0;
  let longestLosingStreak = 0;

  for (const trade of trades) {
    equity += trade.netPnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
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
    maxDrawdown,
    longestLosingStreak,
    grossPnl: trades.reduce((sum, trade) => sum + trade.grossPnl, 0),
    netPnl,
    totalFees: trades.reduce((sum, trade) => sum + trade.fees, 0),
    totalSlippage: trades.reduce((sum, trade) => sum + trade.slippage, 0),
    totalFunding: trades.reduce((sum, trade) => sum + trade.funding, 0),
  };
}
