import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, paperTradesTable } from "@workspace/db";
import { scanBinanceUsdmOpportunities } from "../../lib/binance-opportunities.ts";

const router: IRouter = Router();

router.get("/futures/opportunities", async (req, res): Promise<void> => {
  try {
    const openRows = await db
      .select({ symbol: paperTradesTable.symbol })
      .from(paperTradesTable)
      .where(eq(paperTradesTable.status, "open"));
    const trading = [...new Set(openRows.map(row => row.symbol.toUpperCase()))].sort();
    const tradingSet = new Set(trading);

    const scan = await scanBinanceUsdmOpportunities();
    const awaitingEntrySignals = scan.activeAiSignals.filter(signal => !tradingSet.has(signal.symbol));
    const awaitingEntry = [...new Set(awaitingEntrySignals.map(signal => signal.symbol))].sort();
    const excludedSymbols = new Set([...trading, ...awaitingEntry]);
    const { activeAiSignals: _activeAiSignals, ...publicScan } = scan;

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
