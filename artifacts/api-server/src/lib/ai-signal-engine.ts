import {
  calculateIndicators,
  calculateTargetPrice,
  type Candle,
  type RiskRewardTarget,
} from "./futures-calculations.ts";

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

export function evaluateAiSignal(input: {
  symbol: string;
  candles: Candle[];
  targetRR?: RiskRewardTarget;
  atrMultiplier?: number;
}): AiSignal | null {
  const { symbol, candles } = input;
  const targetRR = input.targetRR ?? 9;
  const atrMultiplier = input.atrMultiplier ?? 1.5;
  if (!/^[A-Z0-9]{4,20}$/.test(symbol) || candles.length < 50 ||
      !Number.isFinite(atrMultiplier) || atrMultiplier <= 0) return null;

  const last = candles[candles.length - 1];
  const previous = candles[candles.length - 2];
  const indicators = calculateIndicators(candles);
  const index = candles.length - 1;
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
    evaluatedAt: new Date(last.openTime + 15 * 60 * 1000).toISOString(),
  };
}
