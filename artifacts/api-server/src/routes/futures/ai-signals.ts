import { Router, type IRouter } from "express";
import { evaluateAiSignal } from "../../lib/ai-signal-engine.ts";
import {
  fetchBinanceUsdtPerpetualMarketSnapshot,
  fetchBinanceFuturesCandles,
} from "../../lib/binance-futures-data.ts";

const router: IRouter = Router();
const SIGNAL_SCAN_LIMIT = 30;
const HISTORY_CANDLES = 300;

router.get("/futures/ai-signals", async (_req, res): Promise<void> => {
  try {
    const markets = await fetchBinanceUsdtPerpetualMarketSnapshot();
    const liquidMarkets = [...markets]
      .filter((market) => (market.quoteVolume ?? 0) > 0)
      .sort((a, b) => (b.quoteVolume ?? 0) - (a.quoteVolume ?? 0))
      .slice(0, SIGNAL_SCAN_LIMIT);

    const endTime = Date.now();
    const startTime = endTime - HISTORY_CANDLES * 15 * 60 * 1000;
    const evaluations = await Promise.all(liquidMarkets.map(async (market) => {
      try {
        const candles = await fetchBinanceFuturesCandles(startTime, endTime, market.symbol);
        return evaluateAiSignal({ symbol: market.symbol, candles });
      } catch {
        return null;
      }
    }));
    const signals = evaluations.filter((signal) => signal !== null);

    res.json({
      engine: "ema20_ema50_ema200_macd_vwap_rsi14_relative_volume_v2",
      timeframe: "15m",
      executionEnabled: false,
      marketUniverseCount: markets.length,
      evaluatedSymbolCount: liquidMarkets.length,
      skippedLowLiquidityCount: Math.max(0, markets.length - liquidMarkets.length),
      signalCount: signals.length,
      signals,
      evaluatedAt: new Date().toISOString(),
      note: "Expanded deterministic research signals only. Confidence is capped below the paper-automation threshold until this strategy is backtested; this endpoint does not open positions or place orders.",
    });
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : "AI signal evaluation is unavailable.",
      executionEnabled: false,
    });
  }
});

export default router;
