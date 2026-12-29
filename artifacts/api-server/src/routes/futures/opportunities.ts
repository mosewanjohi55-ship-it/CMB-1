import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, paperTradesTable } from "@workspace/db";
import { scanBinanceUsdmOpportunities } from "../../lib/binance-opportunities";
import { scanActiveAiSignals } from "../../lib/ai-signal-engine";

const router: IRouter = Router();

router.get("/futures/opportunities", async (req, res): Promise<void> => {
  try {
    const openRows = await db
      .select({ symbol: paperTradesTable.symbol })
      .from(paperTradesTable)
      .where(eq(paperTradesTable.status, "open"));
    const excluded = new Set(openRows.map(row => row.symbol.toUpperCase()));
    const signalScan = await scanActiveAiSignals();
    const awaitingEntry = signalScan.signals.map(signal => signal.symbol);
    const excludedWithSignals = new Set([...excluded, ...awaitingEntry]);
    const result = await scanBinanceUsdmOpportunities(excludedWithSignals);
    res.json({
      ...result,
      activity: {
        trading: [...excluded].sort(),
        awaitingEntry: [...new Set(awaitingEntry)].sort(),
        awaitingEntryStatus: signalScan.scanComplete ? "available" : "partial",
        signalScan: {
          marketUniverse: signalScan.marketUniverse,
          evaluatedSymbolCount: signalScan.evaluatedSymbolCount,
          marketDataFailures: signalScan.marketDataFailures,
          scanComplete: signalScan.scanComplete,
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
      activePreEntrySignals: "unavailable",
    });
  }
});

export default router;
