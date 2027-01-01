import {
  calculateAiStrategyIndicators,
  CANDLE_INTERVAL_MS,
  MIN_AI_BACKTEST_HISTORY,
  type Candle,
} from "./futures-calculations.ts";

export type MarketRegime =
  | "bull_trend"
  | "bear_trend"
  | "range"
  | "high_volatility"
  | "insufficient_data";

export type StrategySelection = {
  regime: MarketRegime;
  selectedStrategyIds: string[];
  eligibleFamilies: string[];
  allowLong: boolean;
  allowShort: boolean;
  allowNewEntries: boolean;
  reason: string;
  volatilityRatio: number | null;
  trendReturnPercent: number | null;
};

/**
 * Deterministic 15m regime gate. This is a conservative first layer, not a
 * prediction model. It uses only closed candles and fails closed on bad data.
 */
export function classifyMarketRegime(candles: Candle[]): StrategySelection {
  const closed = candles.filter((candle) =>
    Number.isSafeInteger(candle.openTime) &&
    candle.openTime + CANDLE_INTERVAL_MS <= Date.now()
  );

  if (closed.length < MIN_AI_BACKTEST_HISTORY) {
    return blocked("insufficient_data", "At least 250 closed 15-minute candles are required.");
  }

  const last = closed[closed.length - 1];
  const prior = closed[closed.length - 33];
  if (!last || !prior || prior.close <= 0) {
    return blocked("insufficient_data", "Not enough contiguous candles for regime assessment.");
  }

  // Reject gaps and malformed OHLCV before computing a regime.
  for (let i = 0; i < closed.length; i += 1) {
    const candle = closed[i]!;
    if (
      ![candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite) ||
      candle.open <= 0 || candle.high <= 0 || candle.low <= 0 ||
      candle.close <= 0 || candle.volume < 0 ||
      candle.high < Math.max(candle.open, candle.close, candle.low) ||
      candle.low > Math.min(candle.open, candle.close, candle.high) ||
      (i > 0 && candle.openTime - closed[i - 1]!.openTime !== CANDLE_INTERVAL_MS)
    ) {
      return blocked("insufficient_data", "Candle history is invalid or contains gaps.");
    }
  }

  const indicators = calculateAiStrategyIndicators(closed);
  const index = closed.length - 1;
  const fast = indicators.ema20[index];
  const medium = indicators.ema50[index];
  const slow = indicators.ema200[index];
  const priorFast = indicators.ema20[index - 8];
  const atr = indicators.atr14[index];
  const trendReturnPercent = ((last.close - prior.close) / prior.close) * 100;

  if ([fast, medium, slow, priorFast, atr].some((value) => value == null) ||
      atr == null || atr <= 0) {
    return blocked("insufficient_data", "Required trend or volatility indicators are unavailable.");
  }

  const atrHistory = indicators.atr14
    .slice(Math.max(0, index - 96), index)
    .filter((value): value is number => value != null && Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  if (atrHistory.length < 48) {
    return blocked("insufficient_data", "Not enough valid ATR history for volatility comparison.");
  }
  const middle = Math.floor(atrHistory.length / 2);
  const medianAtr = atrHistory.length % 2 === 0
    ? (atrHistory[middle - 1]! + atrHistory[middle]!) / 2
    : atrHistory[middle]!;
  const volatilityRatio = atr / medianAtr;
  if (!Number.isFinite(volatilityRatio) || volatilityRatio <= 0) {
    return blocked("insufficient_data", "Volatility comparison is invalid.");
  }

  if (volatilityRatio >= 1.8) {
    return {
      regime: "high_volatility",
      selectedStrategyIds: [],
      eligibleFamilies: ["breakout_volatility", "order_flow_liquidity"],
      allowLong: false,
      allowShort: false,
      allowNewEntries: false,
      reason: "Volatility is at least 1.8× its recent median; wait for conditions to stabilise.",
      volatilityRatio,
      trendReturnPercent,
    };
  }

  const bullish = fast! > medium! && medium! > slow! &&
    fast! > priorFast! && trendReturnPercent >= 0.5;
  const bearish = fast! < medium! && medium! < slow! &&
    fast! < priorFast! && trendReturnPercent <= -0.5;

  if (bullish) {
    return {
      regime: "bull_trend",
      selectedStrategyIds: ["ema_trend"],
      eligibleFamilies: ["trend", "momentum", "order_flow_liquidity"],
      allowLong: true,
      allowShort: false,
      allowNewEntries: true,
      reason: "EMA20/50/200 alignment and positive 32-candle momentum confirm a bullish trend.",
      volatilityRatio,
      trendReturnPercent,
    };
  }
  if (bearish) {
    return {
      regime: "bear_trend",
      selectedStrategyIds: ["ema_trend"],
      eligibleFamilies: ["trend", "momentum", "order_flow_liquidity"],
      allowLong: false,
      allowShort: true,
      allowNewEntries: true,
      reason: "EMA20/50/200 alignment and negative 32-candle momentum confirm a bearish trend.",
      volatilityRatio,
      trendReturnPercent,
    };
  }

  return {
    regime: "range",
    selectedStrategyIds: [],
    eligibleFamilies: ["mean_reversion", "breakout_volatility", "order_flow_liquidity"],
    allowLong: false,
    allowShort: false,
    allowNewEntries: false,
    reason: "No confirmed directional trend; mean-reversion and breakout strategies remain research-only.",
    volatilityRatio,
    trendReturnPercent,
  };
}

function blocked(regime: "insufficient_data", reason: string): StrategySelection {
  return {
    regime,
    selectedStrategyIds: [],
    eligibleFamilies: [],
    allowLong: false,
    allowShort: false,
    allowNewEntries: false,
    reason,
    volatilityRatio: null,
    trendReturnPercent: null,
  };
}
