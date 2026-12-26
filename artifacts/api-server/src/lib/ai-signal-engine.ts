import {
  calculateIndicators,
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
  const targetRR = input.targetRR ?? 9;
  const atrMultiplier = input.atrMultiplier ?? DEFAULT_ATR_MULTIPLIER;
  const asOf = input.asOf ?? Date.now();
  if (!/^[A-Z0-9]{4,20}$/.test(symbol) ||
      !Number.isFinite(asOf) ||
      !Number.isFinite(atrMultiplier) || atrMultiplier <= 0) return null;

  // Never evaluate a still-forming 15-minute candle. The injectable asOf
  // timestamp makes this boundary deterministic in tests.
  const closedCandles = candles.filter((candle) =>
    Number.isFinite(candle.openTime) &&
    candle.openTime + SIGNAL_CANDLE_INTERVAL_MS <= asOf
  );
  if (closedCandles.length < 50) return null;

  const last = closedCandles[closedCandles.length - 1];
  const previous = closedCandles[closedCandles.length - 2];
  const indicators = calculateIndicators(closedCandles);
  const index = closedCandles.length - 1;
  const fast = indicators.ema20[index];
  const slow = indicators.ema50[index];
  const rsi = indicators.rsi14[index];
  const atr = indicators.atr14[index];
  if (fast == null || slow == null || rsi == null || atr == null ||
      atr <= 0 || last.close <= 0 || previous.close <= 0) return null;

  const longTrend = fast > slow;
  const shortTrend = fast < slow;
  const longRsi = rsi >= 52 && rsi <= 68;
  const shortRsi = rsi >= 32 && rsi <= 48;
  const longMomentum = last.close > fast && last.close > previous.close;
  const shortMomentum = last.close < fast && last.close < previous.close;
  const longScore = Number(longTrend) + Number(longRsi) + Number(longMomentum);
  const shortScore = Number(shortTrend) + Number(shortRsi) + Number(shortMomentum);
  const side = longScore >= 3 ? "long" : shortScore >= 3 ? "short" : null;
  if (!side) return null;

  const stopDistance = atr * atrMultiplier;
  const stopPrice = side === "long"
    ? last.close - stopDistance
    : last.close + stopDistance;
  if (stopPrice <= 0) return null;

  const reasons = side === "long"
    ? ["EMA20 above EMA50", "RSI in bullish momentum range", "Close above EMA20 with positive candle momentum"]
    : ["EMA20 below EMA50", "RSI in bearish momentum range", "Close below EMA20 with negative candle momentum"];

  return {
    symbol,
    side,
    entryPrice: last.close,
    stopPrice,
    targetPrice: calculateTargetPrice(side, last.close, stopPrice, targetRR),
    targetRR,
    confidence: Math.round((Math.max(longScore, shortScore) / 3) * 100),
    reasons,
    evaluatedAt: new Date(last.openTime + SIGNAL_CANDLE_INTERVAL_MS).toISOString(),
  };
}
