import { calculateTradeCosts, type Candle } from "./futures-calculations.ts";
import type { OrderBookIntelligence } from "./binance-order-book.ts";

export type TradeManagementMode = "fixed_target" | "adaptive_break_even" | "trend_runner";
export type TradeManagementSide = "long" | "short";

export type TradeManagementInput = {
  side: TradeManagementSide;
  entryPrice: number;
  currentStopPrice: number;
  originalTargetPrice: number;
  markPrice: number;
  openedAt: number;
  initialStopPrice?: number;
  previousMode?: TradeManagementMode;
  feeBps?: number;
  slippageBps?: number;
  fundingBpsPer8h?: number;
  now?: number;
  candles: Candle[];
  orderBook: OrderBookIntelligence | null;
};

export type TradeManagementDecision = {
  mode: TradeManagementMode;
  continuationScore: number;
  rMultiple: number;
  breakEvenEligible: boolean;
  proposedStopPrice: number | null;
  shouldUpdateStop: boolean;
  exitNow: boolean;
  reason: string;
  evidence: string[];
  components: {
    trend: number;
    higherTimeframe: number;
    structure: number;
    orderBook: number;
    volume: number;
    volatility: number;
  };
};

const INTERVAL_MS = 15 * 60 * 1000;
const MAX_BOOK_AGE_MS = 15_000;

function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
  const multiplier = 2 / (period + 1);
  for (let index = period; index < values.length; index += 1) {
    value += (values[index]! - value) * multiplier;
  }
  return value;
}

function atr(candles: Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  const ranges = candles.slice(-period).map((candle, index) => {
    const previous = candles[candles.length - period - 1 + index]!;
    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previous.close),
      Math.abs(candle.low - previous.close),
    );
  });
  return ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
}

function validCandles(candles: Candle[], now: number): Candle[] {
  const closed = candles.filter(candle =>
    Number.isSafeInteger(candle.openTime) &&
    candle.openTime + INTERVAL_MS <= now &&
    [candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite) &&
    candle.open > 0 && candle.high > 0 && candle.low > 0 && candle.close > 0 && candle.volume >= 0 &&
    candle.high >= Math.max(candle.open, candle.close, candle.low) &&
    candle.low <= Math.min(candle.open, candle.close, candle.high),
  ).sort((a, b) => a.openTime - b.openTime);
  const contiguous: Candle[] = [];
  for (const candle of closed) {
    if (!contiguous.length || candle.openTime === contiguous[contiguous.length - 1]!.openTime + INTERVAL_MS) {
      contiguous.push(candle);
    } else {
      contiguous.length = 0;
      contiguous.push(candle);
    }
  }
  return contiguous;
}

function scoreStructure(candles: Candle[], side: TradeManagementSide): number {
  const recent = candles.slice(-24);
  if (recent.length < 12) return 0;
  const first = recent.slice(0, 12);
  const second = recent.slice(12);
  const firstHigh = Math.max(...first.map(c => c.high));
  const secondHigh = Math.max(...second.map(c => c.high));
  const firstLow = Math.min(...first.map(c => c.low));
  const secondLow = Math.min(...second.map(c => c.low));
  const bullish = secondHigh > firstHigh && secondLow > firstLow;
  const bearish = secondHigh < firstHigh && secondLow < firstLow;
  return side === "long" ? (bullish ? 20 : bearish ? 0 : 8) : (bearish ? 20 : bullish ? 0 : 8);
}

function higherTimeframeScore(candles: Candle[], side: TradeManagementSide): number {
  // Aggregate closed 15m candles into hourly closes; require 50 hourly bars.
  const hourly: number[] = [];
  for (let index = 3; index < candles.length; index += 4) hourly.push(candles[index]!.close);
  const fast = ema(hourly, 20);
  const slow = ema(hourly, 50);
  if (fast == null || slow == null) return 0;
  const aligned = side === "long" ? fast > slow : fast < slow;
  return aligned ? 20 : 0;
}

function volatilityScore(candles: Candle[]): number {
  const currentAtr = atr(candles);
  if (currentAtr == null || candles.length < 80) return 0;
  const priorRanges: number[] = [];
  for (let end = candles.length - 15; end >= candles.length - 75; end -= 4) {
    const value = atr(candles.slice(0, end));
    if (value != null && value > 0) priorRanges.push(value);
  }
  if (!priorRanges.length) return 0;
  const sorted = priorRanges.sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const ratio = currentAtr / median;
  if (ratio >= 1.8) return 0;
  if (ratio >= 1.4) return 3;
  if (ratio >= 0.7) return 10;
  return 5;
}

function scoreVolume(candles: Candle[]): number {
  if (candles.length < 22) return 0;
  const current = candles[candles.length - 1]!.volume;
  const baseline = candles.slice(-21, -1).reduce((sum, candle) => sum + candle.volume, 0) / 20;
  if (baseline <= 0) return 0;
  const relative = current / baseline;
  return relative >= 1.5 ? 10 : relative >= 0.9 ? 7 : relative >= 0.6 ? 3 : 0;
}

export function evaluateAdaptiveTradeManagement(
  input: TradeManagementInput,
): TradeManagementDecision {
  const now = input.now ?? Date.now();
  const { side, entryPrice, currentStopPrice, originalTargetPrice, markPrice } = input;
  if (![entryPrice, currentStopPrice, originalTargetPrice, markPrice].every(Number.isFinite) ||
      entryPrice <= 0 || currentStopPrice <= 0 || originalTargetPrice <= 0 || markPrice <= 0 ||
      (side === "long" && (currentStopPrice >= entryPrice || originalTargetPrice <= entryPrice)) ||
      (side === "short" && (currentStopPrice <= entryPrice || originalTargetPrice >= entryPrice))) {
    throw new Error("Trade-management prices or direction are invalid.");
  }

  const candles = validCandles(input.candles, now);
  const riskPerUnit = Math.abs(entryPrice - (input.initialStopPrice ?? currentStopPrice));
  const favourableMove = side === "long" ? markPrice - entryPrice : entryPrice - markPrice;
  const rMultiple = favourableMove / riskPerUnit;
  const evidence: string[] = [];

  let trend = 0;
  if (candles.length >= 200) {
    const closes = candles.map(candle => candle.close);
    const fast = ema(closes, 20)!;
    const medium = ema(closes, 50)!;
    const slow = ema(closes, 200)!;
    const aligned = side === "long" ? fast > medium && medium > slow : fast < medium && medium < slow;
    const rising = side === "long"
      ? closes[closes.length - 1]! > closes[closes.length - 33]!
      : closes[closes.length - 1]! < closes[closes.length - 33]!;
    if (aligned && rising) { trend = 25; evidence.push("15m EMA20/50/200 alignment and 32-candle momentum agree."); }
    else if (aligned || rising) { trend = 12; evidence.push("Partial 15m trend alignment."); }
  }

  const higherTimeframe = higherTimeframeScore(candles, side);
  if (higherTimeframe) evidence.push("Hourly EMA20/50 alignment agrees with the position.");

  const structure = scoreStructure(candles, side);
  if (structure >= 20) evidence.push("Recent market structure confirms directional continuation.");
  else if (structure === 0) evidence.push("Recent market structure conflicts with the position.");

  let orderBook = 0;
  const book = input.orderBook;
  const bookTime = book ? Date.parse(book.observedAt) : Number.NaN;
  if (book && Number.isFinite(bookTime) && bookTime <= now && now - bookTime <= MAX_BOOK_AGE_MS &&
      Number.isFinite(book.spreadBps) && book.spreadBps >= 0) {
    const agrees = side === "long"
      ? book.pressure === "bullish" && book.depthImbalance10 >= 0.15
      : book.pressure === "bearish" && book.depthImbalance10 <= -0.15;
    if (agrees && book.spreadBps <= 10) { orderBook = 15; evidence.push("Fresh order-book pressure confirms the position."); }
    else if (book.pressure === "balanced" && book.spreadBps <= 10) orderBook = 7;
    else evidence.push("Order-book confirmation is weak or conflicts; it is not used as an exit trigger alone.");
  } else {
    evidence.push("Order-book snapshot is stale or unavailable; score contribution is zero.");
  }

  const volume = scoreVolume(candles);
  if (volume >= 7) evidence.push("Recent volume supports the move.");
  const volatility = volatilityScore(candles);
  if (volatility === 0) evidence.push("Volatility is elevated or insufficiently established; runner score is reduced.");

  const continuationScore = Math.min(100, trend + higherTimeframe + structure + orderBook + volume + volatility);
  const breakEvenEligible = rMultiple >= 1;
  let mode: TradeManagementMode = "fixed_target";
  if (continuationScore >= 70 && rMultiple >= 1) mode = "trend_runner";
  else if (input.previousMode === "trend_runner" && continuationScore >= 50) mode = "trend_runner";
  else if (breakEvenEligible) mode = "adaptive_break_even";

  const currentAtr = atr(candles);
  let proposedStopPrice: number | null = null;
  if (mode === "adaptive_break_even") {
    proposedStopPrice = calculateNetBreakEvenPrice({
      side, entryPrice, openedAt: input.openedAt, now,
      feeBps: input.feeBps ?? 0,
      slippageBps: input.slippageBps ?? 0,
      fundingBpsPer8h: input.fundingBpsPer8h ?? 0,
    });
  } else if (mode === "trend_runner" && currentAtr != null) {
    const recent = candles.slice(-12);
    const swing = side === "long"
      ? Math.min(...recent.slice(-6).map(candle => candle.low))
      : Math.max(...recent.slice(-6).map(candle => candle.high));
    const breakEvenFloor = calculateNetBreakEvenPrice({
      side, entryPrice, openedAt: input.openedAt, now,
      feeBps: input.feeBps ?? 0,
      slippageBps: input.slippageBps ?? 0,
      fundingBpsPer8h: input.fundingBpsPer8h ?? 0,
    });
    const candidate = side === "long"
      ? Math.max(swing - currentAtr * 0.5, breakEvenFloor)
      : Math.min(swing + currentAtr * 0.5, breakEvenFloor);
    // Stops are monotonic: a long stop can only rise; a short stop can only fall.
    proposedStopPrice = side === "long"
      ? Math.max(currentStopPrice, candidate)
      : Math.min(currentStopPrice, candidate);
  }

  if (proposedStopPrice != null) {
    proposedStopPrice = side === "long"
      ? Math.min(proposedStopPrice, markPrice * 0.999)
      : Math.max(proposedStopPrice, markPrice * 1.001);
    proposedStopPrice = side === "long"
      ? Math.max(currentStopPrice, proposedStopPrice)
      : Math.min(currentStopPrice, proposedStopPrice);
  }

  const shouldUpdateStop = proposedStopPrice != null &&
    (side === "long" ? proposedStopPrice > currentStopPrice : proposedStopPrice < currentStopPrice);
  const reason = mode === "trend_runner"
    ? "Strong continuation evidence; preserve the position with a structure-and-ATR trailing stop and allow it to run beyond the original target."
    : mode === "adaptive_break_even"
      ? "Continuation evidence is not strong enough for runner mode; protect the position at break-even once +1R is reached."
      : "Continuation evidence is insufficient or the position has not reached +1R; retain the original protective stop and target.";

  return {
    mode,
    continuationScore,
    rMultiple,
    breakEvenEligible,
    proposedStopPrice,
    shouldUpdateStop,
    exitNow: false,
    reason,
    evidence,
    components: { trend, higherTimeframe, structure, orderBook, volume, volatility },
  };
}


/** Solves for the exit mark whose simulated net PnL, including both-side costs, is zero. */
export function calculateNetBreakEvenPrice(input: {
  side: TradeManagementSide; entryPrice: number; openedAt: number; now: number;
  feeBps: number; slippageBps: number; fundingBpsPer8h: number;
}): number {
  if (![input.entryPrice, input.openedAt, input.now, input.feeBps, input.slippageBps, input.fundingBpsPer8h].every(Number.isFinite) ||
      input.entryPrice <= 0 || input.now < input.openedAt || input.feeBps < 0 ||
      input.slippageBps < 0 || input.fundingBpsPer8h < 0) {
    throw new Error("Break-even cost inputs are invalid.");
  }
  const evaluate = (exitPrice: number) => calculateTradeCosts({
    side: input.side, entryPrice: input.entryPrice, exitPrice, quantity: 1,
    entryTime: input.openedAt, exitTime: input.now, feeBps: input.feeBps,
    slippageBps: input.slippageBps, fundingBpsPer8h: input.fundingBpsPer8h,
  }).netPnl;
  let low = input.side === "long" ? input.entryPrice : input.entryPrice * 0.5;
  let high = input.side === "long" ? input.entryPrice * 1.5 : input.entryPrice;
  for (let index = 0; index < 80; index += 1) {
    const middle = (low + high) / 2;
    const pnl = evaluate(middle);
    if (input.side === "long") {
      if (pnl >= 0) high = middle; else low = middle;
    } else {
      if (pnl >= 0) low = middle; else high = middle;
    }
  }
  return (low + high) / 2;
}
