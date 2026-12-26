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
  const response = await fetch(BINANCE_EXCHANGE_INFO_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Binance exchange-info request failed with HTTP ${response.status}.`);
  }
  return parseTradableUsdtPerpetualSymbols(await response.json());
}


export type BinanceFuturesTicker = {
  symbol: string;
  markPrice: number;
  lastPrice: number;
  priceChangePercent: number | null;
  quoteVolume: number | null;
};

export async function fetchBinanceUsdtPerpetualMarketSnapshot(): Promise<BinanceFuturesTicker[]> {
  const [symbols, marksResponse, tickerResponse] = await Promise.all([
    fetchBinanceUsdtPerpetualSymbols(),
    fetch(BINANCE_MARK_PRICE_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    }),
    fetch(BINANCE_TICKER_24H_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    }),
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
  return symbols.flatMap(({ symbol }) => {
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
}

export async function fetchBinanceFuturesMarkPrice(
  symbol: string,
): Promise<number | null> {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) return null;
  try {
    const url = new URL(BINANCE_MARK_PRICE_URL);
    url.searchParams.set("symbol", symbol);
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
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

export async function fetchBinanceFuturesCandles(
  startTime: number,
  endTime: number,
  symbol = "BTCUSDT",
): Promise<Candle[]> {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) {
    throw new Error("A valid Binance USDT-M futures symbol is required.");
  }
  const candles: Candle[] = [];
  let cursor = startTime;

  while (cursor <= endTime) {
    const url = new URL(BINANCE_KLINES_URL);
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("interval", "15m");
    url.searchParams.set("startTime", String(cursor));
    url.searchParams.set("endTime", String(endTime));
    url.searchParams.set("limit", String(PAGE_LIMIT));

    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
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
  return closedCandles;
}
