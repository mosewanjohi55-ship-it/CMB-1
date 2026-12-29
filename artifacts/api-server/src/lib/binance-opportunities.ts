import { calculateIndicators, CANDLE_INTERVAL_MS, type Candle } from "./futures-calculations";

const BASE = "https://fapi.binance.com";
const REQUEST_TIMEOUT_MS = 8_000;
const CONCURRENCY = 8;

type ExchangeSymbol = { symbol: string; quoteAsset: string; contractType: string; status: string };
type Ticker = { symbol: string; quoteVolume: string; lastPrice: string };
export type Opportunity = {
  symbol: string;
  side: "long" | "short";
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  riskReward: 3;
  strength: number;
  explanation: string;
  signalTime: string;
  signalAgeMinutes: number;
  quoteVolume24h: number;
};

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Binance returned HTTP ${response.status}.`);
  return response.json() as Promise<T>;
}

async function candlesFor(symbol: string): Promise<Candle[]> {
  const url = new URL("/fapi/v1/klines", BASE);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", "15m");
  url.searchParams.set("limit", "100");
  const rows = await getJson<unknown[]>(url.toString());
  if (!Array.isArray(rows)) throw new Error("Binance returned invalid kline data.");
  const now = Date.now();
  return rows.flatMap((row): Candle[] => {
    if (!Array.isArray(row) || row.length < 6) return [];
    const candle = {
      openTime: Number(row[0]), open: Number(row[1]), high: Number(row[2]),
      low: Number(row[3]), close: Number(row[4]), volume: Number(row[5]),
    };
    return Number.isFinite(candle.close) && candle.close > 0 &&
      candle.openTime + CANDLE_INTERVAL_MS <= now ? [candle] : [];
  });
}

function candidate(symbol: string, volume: number, candles: Candle[]): Opportunity | null {
  if (candles.length < 55) return null;
  const indicators = calculateIndicators(candles);
  const last = candles.length - 1;
  const previous = last - 1;
  const close = candles[last].close;
  const ema20 = indicators.ema20[last];
  const ema50 = indicators.ema50[last];
  const priorEma20 = indicators.ema20[previous];
  const priorEma50 = indicators.ema50[previous];
  const rsi = indicators.rsi14[last];
  const atr = indicators.atr14[last];
  if ([ema20, ema50, priorEma20, priorEma50, rsi, atr].some(v => v == null) ||
      !(atr! > 0) || !(close > 0)) return null;

  const bullish = ema20! > ema50! && close > ema20! && rsi! >= 52 && rsi! <= 68;
  const bearish = ema20! < ema50! && close < ema20! && rsi! >= 32 && rsi! <= 48;
  if (!bullish && !bearish) return null;
  const side = bullish ? "long" : "short";
  const stopDistance = atr!;
  const stopPrice = bullish ? close - stopDistance : close + stopDistance;
  const targetPrice = bullish ? close + stopDistance * 3 : close - stopDistance * 3;
  const alignment = Math.min(1, Math.abs(ema20! - ema50!) / atr!);
  const rsiQuality = bullish ? (rsi! - 52) / 16 : (48 - rsi!) / 16;
  const strength = Math.round(Math.max(50, Math.min(95, 60 + alignment * 20 + rsiQuality * 15)));
  const signalTime = new Date(candles[last].openTime + CANDLE_INTERVAL_MS).toISOString();
  return {
    symbol, side, entryPrice: close, stopPrice, targetPrice, riskReward: 3,
    strength,
    explanation: `15m EMA20/EMA50 trend alignment; RSI14 ${rsi!.toFixed(1)}; ATR14 stop distance.`,
    signalTime,
    signalAgeMinutes: Math.max(0, Math.floor((Date.now() - new Date(signalTime).getTime()) / 60_000)),
    quoteVolume24h: volume,
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<{ output: R[]; failures: number }> {
  const output: R[] = new Array(items.length);
  let cursor = 0;
  let failures = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      try { output[index] = await fn(items[index]); } catch { failures += 1; output[index] = null as R; }
    }
  });
  await Promise.all(workers);
  if (items.length > 0 && failures === items.length) {
    throw new Error("Binance candle data could not be fetched for any analyzed market.");
  }
  return { output, failures };
}

export async function scanBinanceUsdmOpportunities(excludedSymbols: Set<string>) {
  const [exchange, tickers] = await Promise.all([
    getJson<{ symbols: ExchangeSymbol[] }>(`${BASE}/fapi/v1/exchangeInfo`),
    getJson<Ticker[]>(`${BASE}/fapi/v1/ticker/24hr`),
  ]);
  const eligible = new Set(exchange.symbols
    .filter(s => s.status === "TRADING" && s.contractType === "PERPETUAL" && s.quoteAsset === "USDT")
    .map(s => s.symbol));
  const markets = tickers
    .filter(t => eligible.has(t.symbol) && !excludedSymbols.has(t.symbol.toUpperCase()))
    .map(t => ({ symbol: t.symbol, volume: Number(t.quoteVolume) }))
    .filter(t => Number.isFinite(t.volume) && t.volume > 0)
    .sort((a, b) => b.volume - a.volume);
  const scanResults = await mapLimit(markets, CONCURRENCY, async market =>
    candidate(market.symbol, market.volume, await candlesFor(market.symbol)));
  const opportunities = scanResults.output
    .filter((item): item is Opportunity => item !== null)
    .sort((a, b) => b.strength - a.strength || b.quoteVolume24h - a.quoteVolume24h);
  return {
    scannedAt: new Date().toISOString(),
    marketUniverse: eligible.size,
    marketsAnalyzed: markets.length,
    marketDataFailures: scanResults.failures,
    scanComplete: scanResults.failures === 0,
    scanCoverage: markets.length === eligible.size ? "all_eligible_markets" : "partial_market_snapshot",
    excludedSymbols: [...excludedSymbols].sort(),
    opportunities,
    strategy: "15m EMA20/EMA50 + RSI14 + ATR14; 1:3 planned R:R",
    source: "Binance USDⓈ-M public market data",
    activePreEntrySignals: "unavailable",
  };
}
