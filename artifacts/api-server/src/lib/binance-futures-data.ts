import {
  CANDLE_INTERVAL_MS,
  type Candle,
  validateCandles,
} from "./futures-calculations.ts";

const BINANCE_KLINES_URL = "https://fapi.binance.com/fapi/v1/klines";
const BINANCE_MARK_PRICE_URL = "https://fapi.binance.com/fapi/v1/premiumIndex";
const BINANCE_TICKER_24H_URL = "https://fapi.binance.com/fapi/v1/ticker/24hr";
const BINANCE_EXCHANGE_INFO_URL = "https://fapi.binance.com/fapi/v1/exchangeInfo";
const PAGE_LIMIT = 1500;

// Shared REST pacing and a circuit breaker for Binance 418/429 responses.
const MIN_REST_INTERVAL_MS = 250;
let nextRestRequestAt = 0;
let restBlockedUntil = 0;
let restQueue: Promise<void> = Promise.resolve();
const symbolCache = { value: null as BinanceFuturesSymbol[] | null, expiresAt: 0 };
const snapshotCache = { value: null as BinanceFuturesTicker[] | null, expiresAt: 0 };
const candleCache = new Map<string, { candles: Candle[]; latestClosedOpenTime: number }>();
const candleInFlight = new Map<string, Promise<Candle[]>>();

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function scheduleRestRequest(): Promise<void> {
  let release!: () => void;
  const previous = restQueue;
  restQueue = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    const now = Date.now();
    if (now < restBlockedUntil) {
      throw new Error(`Binance REST circuit open until ${new Date(restBlockedUntil).toISOString()}.`);
    }
    const delay = Math.max(0, nextRestRequestAt - now);
    if (delay) await wait(delay);
    nextRestRequestAt = Date.now() + MIN_REST_INTERVAL_MS;
  } finally {
    release();
  }
}

export async function binanceRestFetch(url: string | URL, timeoutMs: number): Promise<Response> {
  await scheduleRestRequest();
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 418 || response.status === 429) {
    const retryAfter = Number(response.headers.get("retry-after"));
    let blockedUntil = Number.isFinite(retryAfter) && retryAfter > 0
      ? Date.now() + retryAfter * 1000
      : Date.now() + 60_000;
    try {
      const body = await response.clone().json() as { msg?: unknown };
      if (typeof body.msg === "string") {
        const match = body.msg.match(/banned until (\d{13})/i);
        if (match) blockedUntil = Math.max(blockedUntil, Number(match[1]));
      }
    } catch { /* Optional diagnostic body. */ }
    restBlockedUntil = Math.max(restBlockedUntil, blockedUntil);
    throw new Error(`Binance REST rate limit HTTP ${response.status}; requests paused until ${new Date(restBlockedUntil).toISOString()}.`);
  }
  return response;
}


export type BinanceFuturesSymbol = {
  symbol: string;
  baseAsset: string;
  quoteAsset: "USDT";
  status: "TRADING";
};

export function parseTradableUsdtPerpetualSymbols(payload: unknown): BinanceFuturesSymbol[] {
  if (!payload || typeof payload !== "object" || !("symbols" in payload) ||
      !Array.isArray(payload.symbols)) {
    throw new Error("Binance returned an invalid exchange-info response.");
  }

  const symbols: BinanceFuturesSymbol[] = [];
  for (const item of payload.symbols) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (
      row.status !== "TRADING" ||
      row.contractType !== "PERPETUAL" ||
      row.quoteAsset !== "USDT" ||
      typeof row.symbol !== "string" ||
      !/^[A-Z0-9]{4,20}$/.test(row.symbol) ||
      typeof row.baseAsset !== "string" ||
      !/^[A-Z0-9]{2,15}$/.test(row.baseAsset)
    ) continue;

    symbols.push({
      symbol: row.symbol,
      baseAsset: row.baseAsset,
      quoteAsset: "USDT",
      status: "TRADING",
    });
  }
  return symbols.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export async function fetchBinanceUsdtPerpetualSymbols(): Promise<BinanceFuturesSymbol[]> {
  if (symbolCache.value && symbolCache.expiresAt > Date.now()) return symbolCache.value;
  const response = await binanceRestFetch(BINANCE_EXCHANGE_INFO_URL, 10_000);
  if (!response.ok) {
    throw new Error(`Binance exchange-info request failed with HTTP ${response.status}.`);
  }
  const symbols = parseTradableUsdtPerpetualSymbols(await response.json());
  symbolCache.value = symbols;
  symbolCache.expiresAt = Date.now() + 6 * 60 * 60 * 1000;
  return symbols;
}


export type BinanceFuturesTicker = {
  symbol: string;
  markPrice: number;
  lastPrice: number;
  priceChangePercent: number | null;
  quoteVolume: number | null;
};

export async function fetchBinanceUsdtPerpetualMarketSnapshot(): Promise<BinanceFuturesTicker[]> {
  if (snapshotCache.value && snapshotCache.expiresAt > Date.now()) return snapshotCache.value;
  const symbols = await fetchBinanceUsdtPerpetualSymbols();
  const live = await import("./binance-live-market-data.ts");
  const liveSnapshot = live.getLiveMarketSnapshot();
  const now = Date.now();
  const lastMessageAge = liveSnapshot.lastMessageAt
    ? now - Date.parse(liveSnapshot.lastMessageAt)
    : Number.POSITIVE_INFINITY;
  const liveBySymbol = new Map(liveSnapshot.quotes.map(quote => [quote.symbol, quote]));
  const liveRows = symbols.flatMap(({ symbol }) => {
    const quote = liveBySymbol.get(symbol);
    if (!quote || !live.isLiveQuoteFresh(quote, now)) return [];
    return [{
      symbol, markPrice: quote.markPrice!, lastPrice: quote.lastPrice!,
      priceChangePercent: quote.changePercent24h, quoteVolume: quote.quoteVolume24h,
    }];
  });
  if (liveSnapshot.connected && lastMessageAge >= 0 && lastMessageAge <= 15_000 &&
      liveRows.length === symbols.length) {
    snapshotCache.value = liveRows;
    snapshotCache.expiresAt = Date.now() + 10_000;
    return liveRows;
  }
  const [marksResponse, tickerResponse] = await Promise.all([
    binanceRestFetch(BINANCE_MARK_PRICE_URL, 10_000),
    binanceRestFetch(BINANCE_TICKER_24H_URL, 10_000),
  ]);
  if (!marksResponse.ok || !tickerResponse.ok) {
    throw new Error("Binance market snapshot request failed.");
  }
  const marksPayload: unknown = await marksResponse.json();
  const tickerPayload: unknown = await tickerResponse.json();
  if (!Array.isArray(marksPayload) || !Array.isArray(tickerPayload)) {
    throw new Error("Binance returned an invalid market snapshot.");
  }
  const markBySymbol = new Map<string, number>();
  for (const item of marksPayload) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const mark = Number(row.markPrice);
    if (typeof row.symbol === "string" && Number.isFinite(mark) && mark > 0) {
      markBySymbol.set(row.symbol, mark);
    }
  }
  const tickerBySymbol = new Map<string, Record<string, unknown>>();
  for (const item of tickerPayload) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.symbol === "string") tickerBySymbol.set(row.symbol, row);
  }
  const result = symbols.flatMap(({ symbol }) => {
    const markPrice = markBySymbol.get(symbol);
    const ticker = tickerBySymbol.get(symbol);
    const lastPrice = Number(ticker?.lastPrice);
    if (markPrice == null || !Number.isFinite(lastPrice) || lastPrice <= 0) return [];
    const change = Number(ticker?.priceChangePercent);
    const volume = Number(ticker?.quoteVolume);
    return [{
      symbol,
      markPrice,
      lastPrice,
      priceChangePercent: Number.isFinite(change) ? change : null,
      quoteVolume: Number.isFinite(volume) && volume >= 0 ? volume : null,
    }];
  });
  if (result.length !== symbols.length) {
    throw new Error(`Binance market snapshot is incomplete: received ${result.length} of ${symbols.length} eligible USDT-M perpetual markets.`);
  }
  snapshotCache.value = result;
  snapshotCache.expiresAt = Date.now() + 10_000;
  return result;
}

export async function fetchBinanceFuturesMarkPrice(
  symbol: string,
): Promise<number | null> {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) return null;
  try {
    const url = new URL(BINANCE_MARK_PRICE_URL);
    url.searchParams.set("symbol", symbol);
    const response = await binanceRestFetch(url, 5_000);
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || !("markPrice" in payload)) {
      return null;
    }
    const markPrice = Number(payload.markPrice);
    return Number.isFinite(markPrice) && markPrice > 0 ? markPrice : null;
  } catch {
    return null;
  }
}

/** Fetches a display-only recent candle window without imposing the backtest's 50-candle warm-up rule. */
export async function fetchRecentBinanceFuturesChartCandles(
  symbol: string,
  limit = 60,
): Promise<Candle[]> {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol) || !symbol.endsWith("USDT")) {
    throw new Error("A valid Binance USDⓈ-M USDT symbol is required.");
  }
  const safeLimit = Math.max(2, Math.min(150, Math.floor(limit)));
  const url = new URL(BINANCE_KLINES_URL);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("interval", "15m");
  url.searchParams.set("limit", String(safeLimit));
  const response = await binanceRestFetch(url, 12_000);
  if (!response.ok) throw new Error(`Binance candle request failed with HTTP ${response.status}.`);
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error("Binance returned an invalid candle response.");
  const now = Date.now();
  const byOpenTime = new Map<number, Candle>();
  for (const raw of payload) {
    if (!Array.isArray(raw) || raw.length < 6) continue;
    const candle: Candle = {
      openTime: Number(raw[0]),
      open: Number(raw[1]),
      high: Number(raw[2]),
      low: Number(raw[3]),
      close: Number(raw[4]),
      volume: Number(raw[5]),
    };
    if (!Number.isSafeInteger(candle.openTime) || candle.openTime % CANDLE_INTERVAL_MS !== 0 ||
        ![candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite) ||
        candle.open <= 0 || candle.high <= 0 || candle.low <= 0 || candle.close <= 0 || candle.volume < 0 ||
        candle.high < Math.max(candle.open, candle.close, candle.low) ||
        candle.low > Math.min(candle.open, candle.close, candle.high) ||
        candle.openTime + CANDLE_INTERVAL_MS > now) continue;
    byOpenTime.set(candle.openTime, candle);
  }
  return [...byOpenTime.values()].sort((a, b) => a.openTime - b.openTime).slice(-safeLimit);
}

export async function fetchBinanceFuturesCandles(
  startTime: number,
  endTime: number,
  symbol = "BTCUSDT",
): Promise<Candle[]> {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
    throw new Error("A valid Binance USDT-M futures symbol is required.");
  }
  const cached = candleCache.get(symbol);
  const earliestRequested = Math.ceil(startTime / CANDLE_INTERVAL_MS) * CANDLE_INTERVAL_MS;
  const latestExpected = Math.floor(endTime / CANDLE_INTERVAL_MS) * CANDLE_INTERVAL_MS - CANDLE_INTERVAL_MS;
  const cacheCoversStart = cached?.candles.length
    ? cached.candles[0].openTime <= earliestRequested
    : false;
  if (cached && cacheCoversStart && cached.latestClosedOpenTime >= latestExpected) {
    return cached.candles.filter(candle => candle.openTime >= earliestRequested && candle.openTime <= latestExpected);
  }
  const pending = candleInFlight.get(symbol);
  if (pending) return pending;
  const request = fetchAndCacheCandles(startTime, endTime, symbol, cached);
  candleInFlight.set(symbol, request);
  try { return await request; }
  finally { candleInFlight.delete(symbol); }
}

async function fetchAndCacheCandles(
  startTime: number,
  endTime: number,
  symbol: string,
  cached: { candles: Candle[]; latestClosedOpenTime: number } | undefined,
): Promise<Candle[]> {
  const earliestRequested = Math.ceil(startTime / CANDLE_INTERVAL_MS) * CANDLE_INTERVAL_MS;
  const cacheCoversStart = cached?.candles.length
    ? cached.candles[0].openTime <= earliestRequested
    : false;
  const candles: Candle[] = cacheCoversStart ? [...cached!.candles] : [];
  let cursor = cacheCoversStart && cached?.candles.length
    ? cached.candles[cached.candles.length - 1].openTime + CANDLE_INTERVAL_MS
    : startTime;

  while (cursor <= endTime) {
    const url = new URL(BINANCE_KLINES_URL);
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("interval", "15m");
    url.searchParams.set("startTime", String(cursor));
    url.searchParams.set("endTime", String(endTime));
    url.searchParams.set("limit", String(PAGE_LIMIT));

    const response = await binanceRestFetch(url, 20_000);
    if (!response.ok) {
      throw new Error(`Binance returned HTTP ${response.status}.`);
    }

    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      throw new Error("Binance returned an unexpected candle response.");
    }
    if (payload.length === 0) break;

    const page = payload.map((row: unknown): Candle => {
      if (!Array.isArray(row) || row.length < 6) {
        throw new Error("Binance returned an invalid candle row.");
      }
      return {
        openTime: Number(row[0]),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
        volume: Number(row[5]),
      };
    });
    candles.push(...page);

    const nextCursor = page[page.length - 1].openTime + CANDLE_INTERVAL_MS;
    if (nextCursor <= cursor) {
      throw new Error("Binance candle pagination stopped advancing.");
    }
    cursor = nextCursor;
    if (page.length < PAGE_LIMIT) break;
  }

  const closedCandles = candles.filter(
    (candle) => candle.openTime + CANDLE_INTERVAL_MS <= Date.now(),
  );
  const validationError = validateCandles(closedCandles);
  if (validationError) throw new Error(validationError);
  const latest = closedCandles[closedCandles.length - 1]?.openTime ?? 0;
  candleCache.set(symbol, { candles: closedCandles, latestClosedOpenTime: latest });
  return closedCandles;
}
