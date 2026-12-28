export type OrderBookLevel = [price: number, quantity: number];

export type OrderBookIntelligence = {
  symbol: string;
  bestBid: number;
  bestAsk: number;
  spreadBps: number;
  bidNotional: number;
  askNotional: number;
  imbalance: number;
  pressure: "bullish" | "bearish" | "balanced";
  bidDepth: number;
  askDepth: number;
  observedAt: string;
};

function parseLevels(value: unknown): OrderBookLevel[] {
  if (!Array.isArray(value)) throw new Error("Invalid Binance order-book levels.");
  return value.slice(0, 10).flatMap((level) => {
    if (!Array.isArray(level) || level.length < 2) return [];
    const price = Number(level[0]);
    const quantity = Number(level[1]);
    return Number.isFinite(price) && price > 0 &&
      Number.isFinite(quantity) && quantity > 0
      ? [[price, quantity] as OrderBookLevel]
      : [];
  });
}

export function analyzeOrderBook(symbol: string, payload: unknown): OrderBookIntelligence {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol) || !payload || typeof payload !== "object") {
    throw new Error("Invalid order-book response.");
  }
  const row = payload as Record<string, unknown>;
  const bids = parseLevels(row.bids);
  const asks = parseLevels(row.asks);
  if (!bids.length || !asks.length) throw new Error("Order book has no usable bid or ask depth.");
  const bestBid = bids[0][0];
  const bestAsk = asks[0][0];
  if (bestAsk <= bestBid) throw new Error("Order book is crossed or locked.");
  const bidNotional = bids.reduce((sum, [price, quantity]) => sum + price * quantity, 0);
  const askNotional = asks.reduce((sum, [price, quantity]) => sum + price * quantity, 0);
  const total = bidNotional + askNotional;
  const imbalance = total > 0 ? (bidNotional - askNotional) / total : 0;
  const mid = (bestBid + bestAsk) / 2;
  return {
    symbol,
    bestBid,
    bestAsk,
    spreadBps: ((bestAsk - bestBid) / mid) * 10_000,
    bidNotional,
    askNotional,
    imbalance,
    pressure: imbalance >= 0.15 ? "bullish" : imbalance <= -0.15 ? "bearish" : "balanced",
    bidDepth: bids.length,
    askDepth: asks.length,
    observedAt: new Date().toISOString(),
  };
}

export async function fetchBinanceOrderBook(symbol: string): Promise<OrderBookIntelligence> {
  if (!/^[A-Z0-9]{4,20}$/.test(symbol)) throw new Error("Invalid Binance futures symbol.");
  const url = new URL("https://fapi.binance.com/fapi/v1/depth");
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("limit", "20");
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Binance order-book request failed for ${symbol} with HTTP ${response.status}.`);
  return analyzeOrderBook(symbol, await response.json());
}
