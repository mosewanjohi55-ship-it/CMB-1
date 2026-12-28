import {
  calculateIndicators,
  calculateTargetPrice,
  DEFAULT_ATR_MULTIPLIER,
  type Candle,
  type RiskRewardTarget,
} from "./futures-calculations.ts";

const SIGNAL_CANDLE_INTERVAL_MS = 15 * 60 * 1000;
const MIN_SIGNAL_HISTORY = 250;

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

function ema(values: number[], period: number): Array<number | null> {
  const result: Array<number | null> = Array(values.length).fill(null);
  if (values.length < period) return result;
  let current = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  result[period - 1] = current;
  const multiplier = 2 / (period + 1);
  for (let i = period; i < values.length; i += 1) {
    current += (values[i] - current) * multiplier;
    result[i] = current;
  }
  return result;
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
  if (closedCandles.length < MIN_SIGNAL_HISTORY) return null;

  const last = closedCandles[closedCandles.length - 1];
  const previous = closedCandles[closedCandles.length - 2];
  const index = closedCandles.length - 1;
  const indicators = calculateIndicators(closedCandles);
  const fast = indicators.ema20[index];
  const medium = indicators.ema50[index];
  const rsi = indicators.rsi14[index];
  const atr = indicators.atr14[index];
  const longTerm = ema(closedCandles.map(c => c.close), 200)[index];

  // MACD(12,26,9), calculated from closed-candle prices only.
  const closes = closedCandles.map(c => c.close);
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const macdLine = closes.map((_, i) =>
    ema12[i] == null || ema26[i] == null ? null : ema12[i]! - ema26[i]!
  );
  const macdSignalInput = macdLine.map(value => value ?? 0);
  const macdSignal = ema(macdSignalInput, 9)[index];
  const macd = macdLine[index];
  const macdBullish = macd != null && macdSignal != null && macd > macdSignal;
  const macdBearish = macd != null && macdSignal != null && macd < macdSignal;

  // Session VWAP resets at UTC midnight; avoids mixing unrelated sessions.
  const sessionStart = new Date(last.openTime).setUTCHours(0, 0, 0, 0);
  const session = closedCandles.filter(c => c.openTime >= sessionStart);
  const volumeTotal = session.reduce((sum, c) => sum + c.volume, 0);
  const vwap = volumeTotal > 0
    ? session.reduce((sum, c) => sum + ((c.high + c.low + c.close) / 3) * c.volume, 0) / volumeTotal
    : null;
  const averageVolume = closedCandles.slice(-21, -1).reduce((sum, c) => sum + c.volume, 0) / 20;
  const relativeVolume = averageVolume > 0 ? last.volume / averageVolume : 0;

  if (fast == null || medium == null || longTerm == null || rsi == null ||
      atr == null || atr <= 0 || last.close <= 0 || previous.close <= 0 || vwap == null) return null;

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

  // Keep below the scheduler's 100-confidence execution threshold until this
  // expanded strategy has been independently backtested.
  return {
    symbol,
    side,
    entryPrice: last.close,
    stopPrice,
    targetPrice: calculateTargetPrice(side, last.close, stopPrice, targetRR),
    targetRR,
    confidence: Math.min(99, Math.round((Math.max(longScore, shortScore) / 6) * 100)),
    reasons,
    evaluatedAt: new Date(last.openTime + SIGNAL_CANDLE_INTERVAL_MS).toISOString(),
  };
}
