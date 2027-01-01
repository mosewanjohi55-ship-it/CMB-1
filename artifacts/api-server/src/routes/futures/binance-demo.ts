import { Router, type IRouter } from "express";
import { BinanceDemoFuturesClient } from "../../lib/binance-demo-futures.ts";
import { requireDemoExecutionAuth } from "../../lib/demo-execution-auth.ts";

const router: IRouter = Router();

function getDemoClient(): BinanceDemoFuturesClient {
  return new BinanceDemoFuturesClient();
}

router.get("/futures/demo/account", requireDemoExecutionAuth, async (_req, res): Promise<void> => {
  try {
    const account = await getDemoClient().getAccount();
    res.json({
      source: "binance_usdm_demo",
      executionEnabled: process.env["BINANCE_DEMO_TRADING_ENABLED"] === "true",
      account,
    });
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : "Unable to read Binance Demo account.",
    });
  }
});

router.post("/futures/demo/orders", requireDemoExecutionAuth, async (req, res): Promise<void> => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
  const side = body.side;
  const quantity = Number(body.quantity);
  const referencePrice = Number(body.referencePrice);
  const leverage = Number(body.leverage);
  const stopPrice = Number(body.stopPrice);
  const takeProfitPrice = Number(body.takeProfitPrice);

  if (!/^[A-Z0-9]{4,20}$/.test(symbol) ||
      (side !== "long" && side !== "short") ||
      ![quantity, referencePrice, leverage, stopPrice, takeProfitPrice].every(Number.isFinite) ||
      quantity <= 0 || referencePrice <= 0 ||
      !Number.isInteger(leverage) || leverage < 1 || leverage > 10 ||
      stopPrice <= 0 || takeProfitPrice <= 0) {
    res.status(400).json({ error: "Invalid demo order. Provide a valid symbol, side, quantity, reference price, 1–10x leverage, stop and take-profit." });
    return;
  }

  try {
    const result = await getDemoClient().placeProtectedMarketOrder({
      symbol,
      side,
      quantity,
      referencePrice,
      leverage,
      stopPrice,
      takeProfitPrice,
    });
    res.status(201).json({
      source: "binance_usdm_demo",
      liveExecutionEnabled: false,
      result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Binance Demo order failed.";
    const status = /disabled|credentials are not configured/i.test(message) ? 403 : 503;
    res.status(status).json({ error: message, liveExecutionEnabled: false });
  }
});

export default router;
