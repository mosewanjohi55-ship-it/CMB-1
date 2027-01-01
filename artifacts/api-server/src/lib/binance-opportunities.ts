import {
  CANDLE_INTERVAL_MS,
  DEFAULT_ATR_MULTIPLIER,
  MIN_AI_BACKTEST_HISTORY,
  calculateAiStrategyIndicators,
  calculateTargetPrice,
  type Candle,
} from "./futures-calculations.ts";
import { evaluateAiSignal, type AiSignal } from "./ai-signal-engine.ts";
import { fetchBinanceFuturesCandles, fetchBinanceUsdtPerpetualMarketSnapshot } from "./binance-futures-data.ts";

const HISTORY_CANDLES = 300;
const REQUEST_CONCURRENCY = 8;
const CACHE_TTL_MS = 45_000;
const DEFAULT_TARGET_RR = 3 as const;

export type IndependentOpportunity = {
  symbol: string;
  side: "long" | "short";
  entryPrice: number;
  secondEntryPrice: number;
  currentPrice: number;
  stopPrice: number;
  targetPrice: number;
  riskReward: 3;
  strength: number;
  explanation: string;
  signalTime: string;
  signalAgeMinutes: number;
  quoteVolume24h: number;
  chartCandles?: Array<{ openTime: number; open: number; high: number; low: number; close: number }>;
};

export type OpportunityScanResult = {
  scannedAt: string;
  marketUniverse: number;
  marketsAnalyzed: number;
  marketsSucceeded: number;
  marketDataFailures: number;
  skippedNoVolumeCount: number;
  scanComplete: boolean;
  scanCoverage: "all_liquid_eligible_markets" | "partial_market_data" | `rotating_liquid_batch_${number}`;
  opportunities: IndependentOpportunity[];
  activeAiSignals: AiSignal[];
  strategy: string;
  source: string;
  executionEnabled: false;
};

type MarketEvaluation = {
  opportunity: IndependentOpportunity | null;
  activeAiSignal: AiSignal | null;
};

function evaluateSide(
  side: "long" | "short",
  input: {
    close: number;
    previousClose: number;
    ema20: number;
    ema50: number;
    rsi: number;
    macd: number;
    macdSignal: number;
    vwap: number;
    relativeVolume: number;
    priorHigh: number;
    priorLow: number;
  },
): { score: number; reasons: string[]; core: boolean } {
  const isLong = side === "long";
  const checks = [
    {
      ok: isLong ? input.ema20 > input.ema50 : input.ema20 < input.ema50,
      points: 20,
      label: isLong ? "EMA20 above EMA50" : "EMA20 below EMA50",
    },
    {
      ok: isLong ? input.close > input.ema20 : input.close < input.ema20,
      points: 15,
      label: isLong ? "Price above EMA20" : "Price below EMA20",
    },
    {
      ok: isLong ? input.rsi >= 52 && input.rsi <= 68 : input.rsi >= 32 && input.rsi <= 48,
      points: 15,
      label: isLong ? "RSI14 in bullish momentum range" : "RSI14 in bearish momentum range",
    },
    {
      ok: isLong ? input.close > input.previousClose : input.close < input.previousClose,
      points: 10,
      label: isLong ? "Latest candle momentum is positive" : "Latest candle momentum is negative",
    },
    {
      ok: isLong ? input.macd > input.macdSignal : input.macd < input.macdSignal,
      points: 15,
      label: isLong ? "MACD confirms bullish momentum" : "MACD confirms bearish momentum",
    },
    {
      ok: isLong ? input.close > input.vwap : input.close < input.vwap,
      points: 10,
      label: isLong ? "Price above UTC-session VWAP" : "Price below UTC-session VWAP",
    },
    {
      ok: input.relativeVolume >= 0.8,
      points: 10,
      label: `Relative volume ${input.relativeVolume.toFixed(2)}× average`,
    },
    {
      ok: isLong ? input.close > input.priorHigh : input.close < input.priorLow,
      points: 5,
      label: isLong ? "20-candle upside breakout" : "20-candle downside breakdown",
    },
  ];
  const trend = checks[0].ok;
  const price = checks[1].ok;
  const momentumBand = checks[2].ok;
  return {
    score: checks.reduce((sum, check) => sum + (check.ok ? check.points : 0), 0),
    reasons: checks.filter(check => check.ok).map(check => check.label),
    core: trend && price && momentumBand,
  };
}

/** Scores independent manual opportunities from closed 15-minute candles only. */
export function evaluateIndependentOpportunity(input: {
  symbol: string;
  quoteVolume24h: number;
  candles: Candle[];
  asOf?: number;
}): IndependentOpportunity | null {
  const asOf = input.asOf ?? Date.now();
  if (!/^[A-Z0-9]{4,20}$/.test(input.symbol) ||
      !Number.isFinite(input.quoteVolume24h) || input.quoteVolume24h <= 0 ||
      !Number.isFinite(asOf)) return null;

  const candles = input.candles.filter(candle =>
    Number.isFinite(candle.openTime) &&
    candle.openTime + CANDLE_INTERVAL_MS <= asOf
  );
  if (candles.length < MIN_AI_BACKTEST_HISTORY) return null;

  const index = candles.length - 1;
  const last = candles[index];
  const previous = candles[index - 1];
  const indicators = calculateAiStrategyIndicators(candles);
  const values = {
    ema20: indicators.ema20[index],
    ema50: indicators.ema50[index],
    rsi: indicators.rsi14[index],
    atr: indicators.atr14[index],
    macd: indicators.macd[index],
    macdSignal: indicators.macdSignal[index],
    vwap: indicators.sessionVwap[index],
    relativeVolume: indicators.relativeVolume[index],
  };
  if (Object.values(values).some(value => value == null) ||
      (values.atr ?? 0) <= 0 || last.close <= 0 || previous.close <= 0) return null;

  const priorCandles = candles.slice(-21, -1);
  if (priorCandles.length < 20) return null;
  const priorHigh = Math.max(...priorCandles.map(candle => candle.high));
  const priorLow = Math.min(...priorCandles.map(candle => candle.low));
  const common = {
    close: last.close,
    previousClose: previous.close,
    ema20: values.ema20!,
    ema50: values.ema50!,
    rsi: values.rsi!,
    macd: values.macd!,
    macdSignal: values.macdSignal!,
    vwap: values.vwap!,
    relativeVolume: values.relativeVolume!,
    priorHigh,
    priorLow,
  };
  const long = evaluateSide("long", common);
  const short = evaluateSide("short", common);
  const selected = long.core && long.score >= 70 && long.score > short.score
    ? { side: "long" as const, result: long }
    : short.core && short.score >= 70 && short.score > long.score
      ? { side: "short" as const, result: short }
      : null;
  if (!selected) return null;

  const stopDistance = values.atr! * DEFAULT_ATR_MULTIPLIER;
  const stopPrice = selected.side === "long"
    ? last.close - stopDistance
    : last.close + stopDistance;
  if (!Number.isFinite(stopPrice) || stopPrice <= 0) return null;
  const targetPrice = calculateTargetPrice(selected.side, last.close, stopPrice, DEFAULT_TARGET_RR);
  const signalTime = new Date(last.openTime + CANDLE_INTERVAL_MS).toISOString();

  return {
    symbol: input.symbol,
    side: selected.side,
    entryPrice: last.close,
    secondEntryPrice: last.close + (selected.side === "long" ? -1 : 1) * values.atr! * 0.25,
    currentPrice: last.close,
    stopPrice,
    targetPrice,
    riskReward: DEFAULT_TARGET_RR,
    strength: selected.result.score,
    explanation: selected.result.reasons.join(" · "),
    signalTime,
    signalAgeMinutes: Math.max(0, Math.floor((asOf - Date.parse(signalTime)) / 60_000)),
    quoteVolume24h: input.quoteVolume24h,
  };
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<{ values: R[]; failures: number }> {
  const values: R[] = new Array(items.length);
  let cursor = 0;
  let failures = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        values[index] = await fn(items[index]);
      } catch {
        failures += 1;
        values[index] = null as R;
      }
    }
  }));
  return { values, failures };
}

async function performOpportunityScan(): Promise<OpportunityScanResult> {
  const markets = await fetchBinanceUsdtPerpetualMarketSnapshot();
  const liquidMarkets = markets.filter(market =>
    market.quoteVolume != null && Number.isFinite(market.quoteVolume) && market.quoteVolume > 0
  );
  const skippedNoVolumeCount = markets.length - liquidMarkets.length;
  if (liquidMarkets.length === 0) {
    throw new Error("Binance returned no liquid USDT-M perpetual markets to analyze.");
  }

  // Bound each live scan to the most liquid contracts so a complete refresh finishes
  // promptly instead of issuing hundreds of sequentially paced REST requests.
  const SCAN_MARKET_LIMIT = 60;
  const volumeRankedMarkets = [...liquidMarkets]
    .sort((a, b) => (b.quoteVolume ?? 0) - (a.quoteVolume ?? 0));
  const batchSize = Math.min(SCAN_MARKET_LIMIT, volumeRankedMarkets.length);
  const scanMarkets = Array.from({ length: batchSize }, (_, index) =>
    volumeRankedMarkets[(marketScanCursor + index) % volumeRankedMarkets.length]
  );
  // Rotate batches so repeated scans eventually cover the entire eligible market universe.
  marketScanCursor = (marketScanCursor + batchSize) % volumeRankedMarkets.length;

  const asOf = Date.now();
  const startTime = asOf - HISTORY_CANDLES * CANDLE_INTERVAL_MS;
  const scan = await mapLimit(scanMarkets, REQUEST_CONCURRENCY, async market => {
    const candles = await fetchBinanceFuturesCandles(startTime, asOf, market.symbol);
    const activeAiSignal = evaluateAiSignal({ symbol: market.symbol, candles, asOf });
    const evaluated = evaluateIndependentOpportunity({
      symbol: market.symbol,
      quoteVolume24h: market.quoteVolume!,
      candles,
      asOf,
    });
    const opportunity: IndependentOpportunity | null = evaluated ? {
      ...evaluated,
      currentPrice: market.lastPrice,
      chartCandles: candles.slice(-48).map(({ openTime, open, high, low, close }) => ({
        openTime, open, high, low, close,
      })),
    } : null;
    return { opportunity, activeAiSignal };
  });

  if (scan.failures === scanMarkets.length) {
    throw new Error("Binance candle data could not be fetched for any liquid USDT-M market.");
  }
  const values = scan.values.filter((value): value is MarketEvaluation => value != null);
  const opportunities = values
    .map(value => value.opportunity)
    .filter((value): value is IndependentOpportunity => value !== null)
    .sort((a, b) => b.strength - a.strength || b.quoteVolume24h - a.quoteVolume24h);
  const activeAiSignals = values
    .map(value => value.activeAiSignal)
    .filter((value): value is AiSignal => value !== null)
    .sort((a, b) => b.confidence - a.confidence || a.symbol.localeCompare(b.symbol));

  return {
    scannedAt: new Date().toISOString(),
    marketUniverse: markets.length,
    marketsAnalyzed: scanMarkets.length,
    marketsSucceeded: scanMarkets.length - scan.failures,
    marketDataFailures: scan.failures,
    skippedNoVolumeCount,
    scanComplete: scan.failures === 0,
    scanCoverage: scan.failures === 0 ? `rotating_liquid_batch_${scanMarkets.length}` : "partial_market_data",
    opportunities,
    activeAiSignals,
    strategy: "15m closed candles · EMA20/50 · RSI14 · MACD · UTC VWAP · relative volume · 20-candle breakout · 2.5× ATR stop · 1:3 planned R:R",
    source: "Binance USDⓈ-M public market data",
    executionEnabled: false,
  };
}

let inFlightScan: Promise<OpportunityScanResult> | null = null;
let marketScanCursor = 0;
let cachedScan: { expiresAt: number; value: OpportunityScanResult } | null = null;

/** Shares one market scan across requests and caches successful results briefly. */
export async function scanBinanceUsdmOpportunities(): Promise<OpportunityScanResult> {
  if (cachedScan && cachedScan.expiresAt > Date.now()) return cachedScan.value;
  if (inFlightScan) return inFlightScan;

  inFlightScan = performOpportunityScan();
  try {
    const result = await inFlightScan;
    cachedScan = { expiresAt: Date.now() + CACHE_TTL_MS, value: result };
    return result;
  } finally {
    inFlightScan = null;
  }
}
