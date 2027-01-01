import { Router, type IRouter } from "express";
import { fetchBinanceOrderBook } from "../../lib/binance-order-book.ts";
import { fetchBinanceUsdtPerpetualMarketSnapshot } from "../../lib/binance-futures-data.ts";

const router: IRouter = Router();
const MAX_SYMBOLS = 20;

router.get("/futures/order-book", async (req, res): Promise<void> => {
  try {
    let symbols: string[];
    if (typeof req.query.symbols === "string" && req.query.symbols.trim()) {
      symbols = [...new Set(req.query.symbols.split(",").map((value) => value.trim().toUpperCase()))];
      if (symbols.length > MAX_SYMBOLS || symbols.some((symbol) => !/^[A-Z0-9]{4,20}$/.test(symbol))) {
        res.status(400).json({ error: `Provide no more than ${MAX_SYMBOLS} valid comma-separated symbols.` });
        return;
      }
    } else {
      const markets = await fetchBinanceUsdtPerpetualMarketSnapshot();
      symbols = [...markets]
        .sort((a, b) => (b.quoteVolume ?? 0) - (a.quoteVolume ?? 0))
        .slice(0, MAX_SYMBOLS)
        .map((market) => market.symbol);
    }

    const results: Awaited<ReturnType<typeof fetchBinanceOrderBook>>[] = [];
    const unavailableSymbols: string[] = [];
    const unavailableReasons: Array<{ symbol: string; reason: string }> = [];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(5, symbols.length) }, async () => {
      while (cursor < symbols.length) {
        const symbol = symbols[cursor++];
        try {
          results.push(await fetchBinanceOrderBook(symbol));
        } catch (error) {
          unavailableSymbols.push(symbol);
          unavailableReasons.push({
            symbol,
            reason: error instanceof Error ? error.message : "Unknown Binance depth request failure.",
          });
        }
      }
    });
    await Promise.all(workers);
    results.sort((a, b) => a.symbol.localeCompare(b.symbol));
    res.json({
      source: "binance_usdm_public_order_book",
      depthLimitPerSide: 20,
      depthMetrics: [5, 10, 20],
      analyzedSymbolCount: results.length,
      unavailableSymbols,
      unavailableReasons,
      orderBooks: results,
      executionEnabled: false,
      note: "Includes 5/10/20-level notional imbalance, top-of-book weighted mid-price and quoted spread. These are snapshots, not guaranteed executable liquidity; spoofing and persistent liquidity require time-series analysis.",
    });
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : "Order-book intelligence is unavailable.",
      executionEnabled: false,
    });
  }
});

export default router;
