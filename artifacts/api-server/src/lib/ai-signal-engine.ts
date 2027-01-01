import { classifyMarketRegime, type MarketRegime } from "./market-regime-engine.ts";
import {
  calculateAiStrategyIndicators,
  MIN_AI_BACKTEST_HISTORY,
  calculateTargetPrice,
  DEFAULT_ATR_MULTIPLIER,
  type Candle,
  type RiskRewardTarget,
} from "./futures-calculations.ts";

const SIGNAL_CANDLE_INTERVAL_MS = 15 * 60 * 1000;

export type AiSignal = {
  symbol: string;
  side: "long" | "short";
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  targetRR: RiskRewardTarget;
  confidence: number;
  reasons: string[];
  evaluatedAt: string;
  marketRegime: MarketRegime;
  selectedStrategyIds: string[];
};

export function isOrderBookConfirmedSignal(
  signal: { side: "long" | "short" },
  book: { pressure: string; spreadBps: number } | null | undefined,
  maxSpreadBps = 10,
): boolean {
  if (!book || !Number.isFinite(book.spreadBps) ||
      book.spreadBps < 0 || book.spreadBps > maxSpreadBps) return false;
  return book.pressure === (signal.side === "long" ? "bullish" : "bearish");
}

export function evaluateAiSignal(input: {
  symbol: string;
  candles: Candle[];
  targetRR?: RiskRewardTarget;
  atrMultiplier?: number;
  asOf?: number;
}): AiSignal | null {
  const { symbol, candles } = input;
  const targetRR = input.targetRR ?? 3;
  const atrMultiplier = input.atrMultiplier ?? DEFAULT_ATR_MULTIPLIER;
  const asOf = input.asOf ?? Date.now();
  if (!/^[A-Z0-9]{4,20}$/.test(symbol) ||
      !Number.isFinite(asOf) ||
      !Number.isFinite(atrMultiplier) || atrMultiplier <= 0) return null;

  const closedCandles = candles.filter((candle) =>
    Number.isFinite(candle.openTime) &&
    candle.openTime + SIGNAL_CANDLE_INTERVAL_MS <= asOf
  );
  if (closedCandles.length < MIN_AI_BACKTEST_HISTORY) return null;
  const strategySelection = classifyMarketRegime(closedCandles);
  if (!strategySelection.allowNewEntries) return null;

  const last = closedCandles[closedCandles.length - 1];
  const previous = closedCandles[closedCandles.length - 2];
  const index = closedCandles.length - 1;
  const indicators = calculateAiStrategyIndicators(closedCandles);
  const fast = indicators.ema20[index];
  const medium = indicators.ema50[index];
  const rsi = indicators.rsi14[index];
  const atr = indicators.atr14[index];
  const longTerm = indicators.ema200[index];
  const macd = indicators.macd[index];
  const macdSignal = indicators.macdSignal[index];
  const vwap = indicators.sessionVwap[index];
  const relativeVolume = indicators.relativeVolume[index];
  const macdBullish = macd != null && macdSignal != null && macd > macdSignal;
  const macdBearish = macd != null && macdSignal != null && macd < macdSignal;

  if (fast == null || medium == null || longTerm == null || rsi == null ||
      atr == null || atr <= 0 || last.close <= 0 || previous.close <= 0 ||
      macd == null || macdSignal == null || vwap == null || relativeVolume == null) return null;

  const longChecks = [
    fast > medium && medium > longTerm,
    rsi >= 52 && rsi <= 68,
    last.close > fast && last.close > previous.close,
    macdBullish,
    last.close > vwap,
    relativeVolume >= 0.8,
  ];
  const shortChecks = [
    fast < medium && medium < longTerm,
    rsi >= 32 && rsi <= 48,
    last.close < fast && last.close < previous.close,
    macdBearish,
    last.close < vwap,
    relativeVolume >= 0.8,
  ];
  const longScore = longChecks.filter(Boolean).length;
  const shortScore = shortChecks.filter(Boolean).length;
  const side = longScore >= 5 && longScore > shortScore
    ? "long"
    : shortScore >= 5 && shortScore > longScore ? "short" : null;
  if (!side) return null;
  if ((side === "long" && !strategySelection.allowLong) ||
      (side === "short" && !strategySelection.allowShort)) return null;

  const stopDistance = atr * atrMultiplier;
  const stopPrice = side === "long"
    ? last.close - stopDistance
    : last.close + stopDistance;
  if (stopPrice <= 0) return null;

  const reasons = side === "long"
    ? [
        "EMA20 above EMA50 and EMA50 above EMA200",
        "RSI in bullish momentum range",
        "Price above EMA20 with positive candle momentum",
        "MACD line above signal line",
        "Price above UTC-session VWAP",
        `Relative volume ${relativeVolume.toFixed(2)}× average`,
      ]
    : [
        "EMA20 below EMA50 and EMA50 below EMA200",
        "RSI in bearish momentum range",
        "Price below EMA20 with negative candle momentum",
        "MACD line below signal line",
        "Price below UTC-session VWAP",
        `Relative volume ${relativeVolume.toFixed(2)}× average`,
      ];

  // This is a six-check strategy score, not a calibrated probability of winning.
  // Automated paper eligibility uses a separate minimum score and order-book confirmation.
  return {
    symbol,
    side,
    entryPrice: last.close,
    stopPrice,
    targetPrice: calculateTargetPrice(side, last.close, stopPrice, targetRR),
    targetRR,
    confidence: Math.min(99, Math.round((Math.max(longScore, shortScore) / 6) * 100)),
    reasons: [...reasons, strategySelection.reason],
    marketRegime: strategySelection.regime as "bull_trend" | "bear_trend",
    selectedStrategyIds: strategySelection.selectedStrategyIds,
    evaluatedAt: new Date(last.openTime + SIGNAL_CANDLE_INTERVAL_MS).toISOString(),
  };
}
