import { observeBlackSwanBtcPrice } from "./black-swan-protocol.ts";
export type LiveMarketQuote = {
  symbol: string;
  lastPrice: number | null;
  markPrice: number | null;
  changePercent24h: number | null;
  quoteVolume24h: number | null;
  updatedAt: string;
  lastPriceUpdatedAt: string | null;
  markPriceUpdatedAt: string | null;
};

type BinanceEvent = Record<string, unknown>;
type SocketLike = {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
};
type SocketConstructor = new (url: string) => SocketLike;

const STREAM_URL =
  "wss://fstream.binance.com/stream?streams=!ticker@arr/!markPrice@arr@1s";
const quotes = new Map<string, LiveMarketQuote>();
const listeners = new Set<(quote: LiveMarketQuote) => void>();
let socket: SocketLike | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelayMs = 1_000;
let started = false;
let connected = false;
let lastMessageAt: string | null = null;
let rotationTimer: ReturnType<typeof setTimeout> | null = null;

function positiveNumber(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function nullableNumber(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function publish(symbol: string, patch: Partial<LiveMarketQuote>): void {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) return;
  const previous = quotes.get(symbol);
  const quote: LiveMarketQuote = {
    symbol,
    lastPrice: previous?.lastPrice ?? null,
    markPrice: previous?.markPrice ?? null,
    changePercent24h: previous?.changePercent24h ?? null,
    quoteVolume24h: previous?.quoteVolume24h ?? null,
    lastPriceUpdatedAt: previous?.lastPriceUpdatedAt ?? null,
    markPriceUpdatedAt: previous?.markPriceUpdatedAt ?? null,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  quotes.set(symbol, quote);
  for (const listener of listeners) listener(quote);
}

export function ingestBinanceMarketEvent(payload: unknown): number {
  if (!payload || typeof payload !== "object") return 0;
  const envelope = payload as BinanceEvent;
  const event = envelope.data && typeof envelope.data === "object"
    ? envelope.data as BinanceEvent
    : envelope;
  let updates = 0;

  if (Array.isArray(event)) {
    for (const item of event) updates += ingestBinanceMarketEvent(item);
    return updates;
  }

  if (typeof event.s !== "string") return 0;
  const symbol = event.s.toUpperCase();
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) return 0;

  if (event.e === "24hrTicker") {
    const lastPrice = positiveNumber(event.c);
    if (lastPrice == null) return 0;
    publish(symbol, {
      lastPrice,
      changePercent24h: nullableNumber(event.P),
      quoteVolume24h: nullableNumber(event.q),
      lastPriceUpdatedAt: new Date().toISOString(),
    });
    if (symbol === "BTCUSDT") {
      observeBlackSwanBtcPrice(lastPrice, nullableNumber(event.P));
    }
    updates += 1;
  } else if (event.e === "markPriceUpdate") {
    const markPrice = positiveNumber(event.p);
    if (markPrice == null) return 0;
    publish(symbol, {
      markPrice,
      markPriceUpdatedAt: new Date().toISOString(),
    });
    updates += 1;
  }
  return updates;
}

export function isLiveQuoteFresh(
  quote: LiveMarketQuote,
  now = Date.now(),
  maxAgeMs = 15_000,
): boolean {
  const lastPriceAt = quote.lastPriceUpdatedAt ? Date.parse(quote.lastPriceUpdatedAt) : Number.NaN;
  const markPriceAt = quote.markPriceUpdatedAt ? Date.parse(quote.markPriceUpdatedAt) : Number.NaN;
  return Number.isFinite(lastPriceAt) && Number.isFinite(markPriceAt) &&
    now - lastPriceAt >= 0 && now - lastPriceAt <= maxAgeMs &&
    now - markPriceAt >= 0 && now - markPriceAt <= maxAgeMs &&
    quote.lastPrice != null && quote.markPrice != null;
}

export function getLiveMarketSnapshot() {
  return {
    source: "binance_usdm_websocket",
    connected,
    lastMessageAt,
    symbolCount: quotes.size,
    quotes: [...quotes.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)),
  };
}

export function subscribeToLiveMarket(listener: (quote: LiveMarketQuote) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function scheduleReconnect(): void {
  if (!started || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 30_000);
  reconnectTimer.unref?.();
}

function connect(): void {
  if (!started || socket) return;
  const WebSocketImpl = (globalThis as typeof globalThis & {
    WebSocket?: SocketConstructor;
  }).WebSocket;
  if (!WebSocketImpl) {
    console.error("This Node.js runtime does not expose WebSocket; live market feed is unavailable.");
    scheduleReconnect();
    return;
  }

  try {
    const current = new WebSocketImpl(STREAM_URL);
    socket = current;
    current.addEventListener("open", () => {
      if (socket !== current) return;
      connected = true;
      reconnectDelayMs = 1_000;
      if (rotationTimer) clearTimeout(rotationTimer);
      rotationTimer = setTimeout(() => current.close(), 23 * 60 * 60 * 1000 + 55 * 60 * 1000);
      rotationTimer.unref?.();
      console.info("Connected to Binance USDⓈ-M live market streams");
    });
    current.addEventListener("message", (message) => {
      if (socket !== current || typeof message.data !== "string") return;
      try {
        const parsed: unknown = JSON.parse(message.data);
        const updates = ingestBinanceMarketEvent(parsed);
        if (updates > 0) lastMessageAt = new Date().toISOString();
      } catch (error) {
        console.warn({ err: error }, "Ignored an invalid Binance market event");
      }
    });
    const disconnect = () => {
      if (socket !== current) return;
      socket = null;
      connected = false;
      if (rotationTimer) clearTimeout(rotationTimer);
      rotationTimer = null;
      scheduleReconnect();
    };
    current.addEventListener("close", disconnect);
    current.addEventListener("error", disconnect);
  } catch (error) {
    socket = null;
    connected = false;
    console.error({ err: error }, "Could not open Binance market-data WebSocket");
    scheduleReconnect();
  }
}

export function startBinanceLiveMarketData(): void {
  if (started) return;
  started = true;
  connect();
}
