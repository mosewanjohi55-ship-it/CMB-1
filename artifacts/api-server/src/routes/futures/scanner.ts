import { Router, type IRouter } from "express";
import { fetchBinanceUsdtPerpetualMarketSnapshot } from "../../lib/binance-futures-data";

const router: IRouter = Router();

router.get("/futures/scanner", async (_req, res): Promise<void> => {
  try {
    const markets = await fetchBinanceUsdtPerpetualMarketSnapshot();
    res.json({
      source: "binance_usdm_public_market_data",
      executionEnabled: false,
      scannedAt: new Date().toISOString(),
      symbolCount: markets.length,
      markets,
    });
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : "Binance scanner data is unavailable.",
      executionEnabled: false,
    });
  }
});

export default router;
