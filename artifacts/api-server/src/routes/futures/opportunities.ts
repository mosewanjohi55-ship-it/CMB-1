import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, paperTradesTable } from "@workspace/db";
import { scanBinanceUsdmOpportunities } from "../../lib/binance-opportunities.ts";
import { fetchRecentBinanceFuturesChartCandles } from "../../lib/binance-futures-data.ts";
import { fetchBinanceOrderBook } from "../../lib/binance-order-book.ts";
import { getBlackSwanStatus } from "../../lib/black-swan-protocol.ts";
import { isHighestConfidenceAwaitingEntry, MIN_AI_AWAITING_ENTRY_CONFIDENCE, orchestrateAiDecision } from "../../lib/ai-decision-orchestrator.ts";

const router: IRouter = Router();

// Selected-opportunity chart endpoint: fetch a fresh, independent slice of closed Binance candles.
router.get("/futures/opportunities/:symbol/candles", async (req, res): Promise<void> => {
  const symbol = String(req.params.symbol ?? "").toUpperCase();
  if (!/^[A-Z0-9]{4,20}$/.test(symbol) || !symbol.endsWith("USDT")) {
    res.status(400).json({ error: "A valid Binance USDT-M perpetual symbol is required." });
    return;
  }
  try {
    const candles = await fetchRecentBinanceFuturesChartCandles(symbol, 60);
    const chartCandles = candles.slice(-48).map(({ openTime, open, high, low, close }) => ({
      openTime, open, high, low, close,
    }));
    if (chartCandles.length < 2) {
      res.status(503).json({ error: `Binance returned only ${chartCandles.length} closed candles for ${symbol}; chart needs at least 2.`, symbol, candles: chartCandles });
      return;
    }
    res.json({ symbol, interval: "15m", source: "Binance USDⓈ-M public klines", fetchedAt: new Date().toISOString(), candles: chartCandles });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown candle-data error.";
    req.log.warn({ symbol, error: message }, "Selected opportunity candle history unavailable");
    res.status(503).json({ error: `Candle history unavailable for ${symbol}: ${message}`, symbol, candles: [] });
  }
});

router.get("/futures/opportunities", async (req, res): Promise<void> => {
  try {
    const openRows = await db
      .select({ symbol: paperTradesTable.symbol })
      .from(paperTradesTable)
      .where(eq(paperTradesTable.status, "open"));
    const trading = [...new Set(openRows.map(row => row.symbol.toUpperCase()))].sort();
    const tradingSet = new Set(trading);

    const scan = await scanBinanceUsdmOpportunities();
    const { activeAiSignals, ...publicScan } = scan;
    const blackSwan = getBlackSwanStatus();

    // Awaiting-entry is reserved for the strongest AI tier: all six technical
    // checks must pass (100/100), and the live order book, signal freshness,
    // directional regime and Black Swan gates must all confirm the setup.
    // This is a technical score, not a calibrated probability of winning.
    const awaitingEntryDecisions = await Promise.all(activeAiSignals
      .filter(signal => signal.confidence >= MIN_AI_AWAITING_ENTRY_CONFIDENCE && !tradingSet.has(signal.symbol))
      .map(async signal => {
        let orderBook: Awaited<ReturnType<typeof fetchBinanceOrderBook>> | null = null;
        try {
          orderBook = await fetchBinanceOrderBook(signal.symbol);
        } catch {
          // Fail closed: an unavailable order book cannot qualify an AI entry.
        }
        return orchestrateAiDecision({
          symbol: signal.symbol,
          signal,
          orderBook,
          blackSwan,
        });
      }));
    const awaitingEntrySignals = awaitingEntryDecisions
      .filter(isHighestConfidenceAwaitingEntry)
      .sort((a, b) => (b.confidenceScore ?? 0) - (a.confidenceScore ?? 0));
    const awaitingEntry = [...new Set(awaitingEntrySignals.map(signal => signal.symbol))].sort();
    const excludedSymbols = new Set([...trading, ...awaitingEntry]);

    res.json({
      ...publicScan,
      opportunities: scan.opportunities.filter(opportunity => !excludedSymbols.has(opportunity.symbol)),
      excludedSymbols: [...excludedSymbols].sort(),
      activity: {
        trading,
        awaitingEntry,
        awaitingEntryStatus: scan.scanComplete ? "available" : "partial",
        signalScan: {
          signalCount: awaitingEntry.length,
          minimumConfidenceScore: MIN_AI_AWAITING_ENTRY_CONFIDENCE,
          confidenceMeaning: "six_check_technical_score_not_win_probability",
          marketUniverse: scan.marketUniverse,
          evaluatedSymbolCount: scan.marketsSucceeded,
          marketDataFailures: scan.marketDataFailures,
          scanComplete: scan.scanComplete,
        },
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown market-data error.";
    req.log.warn({ error: message }, "Independent opportunity scan unavailable");
    res.status(503).json({
      error: `Independent scanner unavailable: ${message}`,
      scannedAt: new Date().toISOString(),
      opportunities: [],
      executionEnabled: false,
    });
  }
});

export default router;
