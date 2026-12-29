import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, paperTradesTable } from "@workspace/db";
import { scanBinanceUsdmOpportunities } from "../../lib/binance-opportunities";

const router: IRouter = Router();

router.get("/futures/opportunities", async (req, res): Promise<void> => {
  try {
    const openRows = await db
      .select({ symbol: paperTradesTable.symbol })
      .from(paperTradesTable)
      .where(eq(paperTradesTable.status, "open"));
    const excluded = new Set(openRows.map(row => row.symbol.toUpperCase()));
    const result = await scanBinanceUsdmOpportunities(excluded);
    res.json({
      ...result,
      activity: {
        trading: [...excluded].sort(),
        awaitingEntry: [],
        awaitingEntryStatus: "unavailable",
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
