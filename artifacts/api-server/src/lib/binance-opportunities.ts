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
  scanCoverage: "full_liquid_eligible_universe" | `progressive_batch_${number}_of_${number}`;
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

export function selectMarketBatch<T>(
  markets: T[],
  cursor: number,
  limit: number,
): { items: T[]; nextCursor: number } {
  const start = Math.max(0, Math.min(markets.length, Math.floor(cursor)));
  const safeLimit = Math.max(1, Math.floor(limit));
  const items = markets.slice(start, start + safeLimit);
  const next = start + items.length;
  return { items, nextCursor: next >= markets.length ? 0 : next };
}

let marketScanCursor = 0;
let marketScanUniverseKey = "";
let marketScanSymbols: string[] = [];
const marketScanResults = new Map<string, MarketEvaluation>();
const marketScanFailures = new Set<string>();

async function performOpportunityScan(): Promise<OpportunityScanResult> {
  const markets = await fetchBinanceUsdtPerpetualMarketSnapshot();
  const liquidMarkets = markets.filter(market =>
    market.quoteVolume != null && Number.isFinite(market.quoteVolume) && market.quoteVolume > 0
  );
  const skippedNoVolumeCount = markets.length - liquidMarkets.length;
  if (liquidMarkets.length === 0) {
    throw new Error("Binance returned no liquid USDT-M perpetual markets to analyze.");
  }

  const volumeRankedMarkets = [...liquidMarkets]
    .sort((a, b) => (b.quoteVolume ?? 0) - (a.quoteVolume ?? 0));
  const universeKey = liquidMarkets.map(market => market.symbol).sort().join(",");
  if (universeKey !== marketScanUniverseKey) {
    marketScanUniverseKey = universeKey;
    marketScanSymbols = volumeRankedMarkets.map(market => market.symbol);
    marketScanCursor = 0;
    marketScanResults.clear();
    marketScanFailures.clear();
  } else if (marketScanCursor === 0 && marketScanResults.size + marketScanFailures.size >= volumeRankedMarkets.length) {
    // Freeze one volume-ranked ordering per pass; refresh the ranking only between complete passes.
    marketScanSymbols = volumeRankedMarkets.map(market => market.symbol);
    marketScanResults.clear();
    marketScanFailures.clear();
  }

  // Keep each request bounded; successive refreshes advance through non-overlapping
  // volume-ranked batches until every eligible contract has been evaluated once.
  const SCAN_MARKET_LIMIT = 100;
  const batch = selectMarketBatch(marketScanSymbols, marketScanCursor, SCAN_MARKET_LIMIT);
  const marketBySymbol = new Map(volumeRankedMarkets.map(market => [market.symbol, market]));
  const scanMarkets = batch.items.flatMap(symbol => {
    const market = marketBySymbol.get(symbol);
    return market ? [market] : [];
  });
  marketScanCursor = batch.nextCursor;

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

  scanMarkets.forEach((market, index) => {
    const value = scan.values[index];
    if (value == null) {
      marketScanResults.delete(market.symbol);
      marketScanFailures.add(market.symbol);
    } else {
      marketScanFailures.delete(market.symbol);
      marketScanResults.set(market.symbol, value);
    }
  });

  const values = [...marketScanResults.values()];
  const marketsAnalyzed = marketScanResults.size + marketScanFailures.size;
  const scanComplete = marketsAnalyzed === volumeRankedMarkets.length && marketScanFailures.size === 0;
  const latestMarketBySymbol = new Map(markets.map(market => [market.symbol, market]));
  const opportunities = values
    .map(value => value.opportunity)
    .filter((value): value is IndependentOpportunity => value !== null)
    .map(opportunity => {
      const latest = latestMarketBySymbol.get(opportunity.symbol);
      return {
        ...opportunity,
        currentPrice: latest?.lastPrice ?? opportunity.currentPrice,
        quoteVolume24h: latest?.quoteVolume ?? opportunity.quoteVolume24h,
        signalAgeMinutes: Math.max(0, Math.floor((Date.now() - Date.parse(opportunity.signalTime)) / 60_000)),
      };
    })
    // Do not present an old closed-candle setup as a fresh manual entry.
    .filter(opportunity => opportunity.signalAgeMinutes <= 20)
    .sort((a, b) => b.strength - a.strength || b.quoteVolume24h - a.quoteVolume24h);
  const activeAiSignals = values
    .map(value => value.activeAiSignal)
    .filter((value): value is AiSignal => value !== null)
    .sort((a, b) => b.confidence - a.confidence || a.symbol.localeCompare(b.symbol));

  return {
    scannedAt: new Date().toISOString(),
    marketUniverse: markets.length,
    marketsAnalyzed,
    marketsSucceeded: marketScanResults.size,
    marketDataFailures: marketScanFailures.size,
    skippedNoVolumeCount,
    scanComplete,
    scanCoverage: scanComplete
      ? "full_liquid_eligible_universe"
      : `progressive_batch_${marketsAnalyzed}_of_${volumeRankedMarkets.length}`,
    opportunities,
    activeAiSignals,
    strategy: "15m closed candles · EMA20/50 · RSI14 · MACD · UTC VWAP · relative volume · 20-candle breakout · 2.5× ATR stop · 1:3 planned R:R",
    source: "Binance USDⓈ-M public market data",
    executionEnabled: false,
  };
}

let inFlightScan: Promise<OpportunityScanResult> | null = null;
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
