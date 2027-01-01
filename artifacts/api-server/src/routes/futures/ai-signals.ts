import { Router, type IRouter } from "express";
import { evaluateAiSignal } from "../../lib/ai-signal-engine.ts";
import { orchestrateAiDecision } from "../../lib/ai-decision-orchestrator.ts";
import { fetchBinanceOrderBook } from "../../lib/binance-order-book.ts";
import { getBlackSwanStatus } from "../../lib/black-swan-protocol.ts";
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
    const blackSwan = getBlackSwanStatus();
    const decisions = await Promise.all(liquidMarkets.map(async (market, index) => {
      const signal = evaluations[index] ?? null;
      let orderBook = null;
      if (signal) {
        try { orderBook = await fetchBinanceOrderBook(signal.symbol); } catch { /* Fail closed in orchestrator. */ }
      }
      return orchestrateAiDecision({
        symbol: market.symbol,
        signal,
        orderBook,
        blackSwan,
      });
    }));
    const actionableDecisions = decisions.filter(decision => decision.action !== "abstain");

    res.json({
      engine: "cmb_unified_decision_orchestrator_v1",
      timeframe: "15m",
      marketUniverseCount: markets.length,
      evaluatedSymbolCount: liquidMarkets.length,
      skippedLowLiquidityCount: Math.max(0, markets.length - liquidMarkets.length),
      signalCount: signals.length,
      signals,
      decisionCount: decisions.length,
      actionableDecisionCount: actionableDecisions.length,
      decisions,
      blackSwan,
      executionEnabled: false,
      evaluatedAt: new Date().toISOString(),
      note: "Unified research decisions require a fresh directional signal, eligible market regime, fresh confirming order book and NORMAL Black Swan state. Confidence is a six-check technical score, not a calibrated win probability. This endpoint never opens positions or places orders.",
    });
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : "AI signal evaluation is unavailable.",
      executionEnabled: false,
    });
  }
});

export default router;
