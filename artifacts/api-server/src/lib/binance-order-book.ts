import { binanceRestFetch } from "./binance-futures-data.ts";

export type OrderBookLevel = [price: number, quantity: number];

export type OrderBookIntelligence = {
  symbol: string;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  weightedMidPrice: number;
  weightedMidOffsetBps: number;
  spreadBps: number;
  topBidNotional: number;
  topAskNotional: number;
  bidNotional: number;
  askNotional: number;
  totalDepthNotional: number;
  imbalance: number;
  depthImbalance5: number;
  depthImbalance10: number;
  depthImbalance20: number;
  pressure: "bullish" | "bearish" | "balanced";
  bidDepth: number;
  askDepth: number;
  bidLevels: Array<{ price: number; quantity: number; notional: number }>;
  askLevels: Array<{ price: number; quantity: number; notional: number }>;
  observedAt: string;
};

function parseLevels(value: unknown, side: "bid" | "ask"): OrderBookLevel[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`Invalid Binance ${side} levels.`);
  }
  const levels: OrderBookLevel[] = [];
  for (const level of value.slice(0, 20)) {
    if (!Array.isArray(level) || level.length < 2) {
      throw new Error(`Malformed Binance ${side} level.`);
    }
    const price = Number(level[0]);
    const quantity = Number(level[1]);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(`Non-positive or non-finite Binance ${side} level.`);
    }
    const previous = levels[levels.length - 1];
    if (previous && (side === "bid" ? price > previous[0] : price < previous[0])) {
      throw new Error(`Binance ${side} levels are not price-sorted.`);
    }
    levels.push([price, quantity]);
  }
  return levels;
}

function notional(levels: OrderBookLevel[]): number {
  return levels.reduce((sum, [price, quantity]) => sum + price * quantity, 0);
}

function calculateImbalance(bidNotional: number, askNotional: number): number {
  const total = bidNotional + askNotional;
  return total > 0 ? (bidNotional - askNotional) / total : 0;
}

/**
 * Calculates snapshot liquidity metrics only. Spoofing and durable liquidity
 * require repeated time-series observations and are intentionally not inferred here.
 */
export function analyzeOrderBook(symbol: string, payload: unknown): OrderBookIntelligence {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol) || !payload || typeof payload !== "object") {
    throw new Error("Invalid order-book response.");
  }
  const row = payload as Record<string, unknown>;
  const bids = parseLevels(row.bids, "bid");
  const asks = parseLevels(row.asks, "ask");
  const bestBid = bids[0][0];
  const bestAsk = asks[0][0];
  if (bestAsk <= bestBid) throw new Error("Order book is crossed or locked.");

  const bidNotional = notional(bids);
  const askNotional = notional(asks);
  const midPrice = (bestBid + bestAsk) / 2;
  const spreadBps = ((bestAsk - bestBid) / midPrice) * 10_000;
  const topBidNotional = bestBid * bids[0][1];
  const topAskNotional = bestAsk * asks[0][1];

  // Microprice weights each quote by the size resting on the opposite quote.
  const bestBidSize = bids[0][1];
  const bestAskSize = asks[0][1];
  const weightedMidPrice = (bestAsk * bestBidSize + bestBid * bestAskSize) /
    (bestBidSize + bestAskSize);
  const weightedMidOffsetBps = ((weightedMidPrice - midPrice) / midPrice) * 10_000;

  const depthImbalance5 = calculateImbalance(notional(bids.slice(0, 5)), notional(asks.slice(0, 5)));
  const depthImbalance10 = calculateImbalance(notional(bids.slice(0, 10)), notional(asks.slice(0, 10)));
  const depthImbalance20 = calculateImbalance(bidNotional, askNotional);

  return {
    symbol,
    bestBid,
    bestAsk,
    midPrice,
    weightedMidPrice,
    weightedMidOffsetBps,
    spreadBps,
    topBidNotional,
    topAskNotional,
    bidNotional,
    askNotional,
    totalDepthNotional: bidNotional + askNotional,
    imbalance: depthImbalance10,
    depthImbalance5,
    depthImbalance10,
    depthImbalance20,
    pressure: depthImbalance10 >= 0.15 ? "bullish" : depthImbalance10 <= -0.15 ? "bearish" : "balanced",
    bidDepth: bids.length,
    askDepth: asks.length,
    bidLevels: bids.map(([price, quantity]) => ({ price, quantity, notional: price * quantity })),
    askLevels: asks.map(([price, quantity]) => ({ price, quantity, notional: price * quantity })),
    observedAt: new Date().toISOString(),
  };
}

export async function fetchBinanceOrderBook(symbol: string): Promise<OrderBookIntelligence> {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) throw new Error("Invalid Binance futures symbol.");
  const url = new URL("https://fapi.binance.com/fapi/v1/depth");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("limit", "20");
  const response = await binanceRestFetch(url, 8_000);
  if (!response.ok) throw new Error(`Binance order-book request failed for ${symbol} with HTTP ${response.status}.`);
  return analyzeOrderBook(symbol, await response.json());
}
