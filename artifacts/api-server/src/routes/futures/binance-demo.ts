import { Router, type IRouter } from "express";
import { BinanceDemoFuturesClient } from "../../lib/binance-demo-futures.ts";
import { requireDemoExecutionAuth } from "../../lib/demo-execution-auth.ts";
import { db, binanceDemoExecutionOrdersTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";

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
  const idempotencyKey = req.header("idempotency-key")?.trim() ?? "";

  if (!/^[A-Z0-9]{4,20}$/.test(symbol) ||
      (side !== "long" && side !== "short") ||
      ![quantity, referencePrice, leverage, stopPrice, takeProfitPrice].every(Number.isFinite) ||
      quantity <= 0 || referencePrice <= 0 ||
      !Number.isInteger(leverage) || leverage < 1 || leverage > 10 ||
      stopPrice <= 0 || takeProfitPrice <= 0 ||
      !/^[A-Za-z0-9_-]{8,48}$/.test(idempotencyKey)) {
    res.status(400).json({ error: "Invalid demo order. Include a unique Idempotency-Key header and valid symbol, side, quantity, reference price, 1–10x leverage, stop and take-profit." });
    return;
  }
  if ((side === "long" && !(stopPrice < referencePrice && takeProfitPrice > referencePrice)) ||
      (side === "short" && !(stopPrice > referencePrice && takeProfitPrice < referencePrice))) {
    res.status(400).json({ error: "Stop-loss and take-profit must bracket the reference entry price." });
    return;
  }

  const clientOrderId = `ce-${idempotencyKey}`.slice(0, 36);
  const [created] = await db.insert(binanceDemoExecutionOrdersTable).values({
    idempotencyKey,
    clientOrderId,
    symbol,
    side,
    status: "pending",
    requestedQuantity: quantity,
    referencePrice,
    leverage,
    stopPrice,
    takeProfitPrice,
  }).onConflictDoNothing({ target: binanceDemoExecutionOrdersTable.idempotencyKey }).returning();

  if (!created) {
    const [existing] = await db.select().from(binanceDemoExecutionOrdersTable)
      .where(eq(binanceDemoExecutionOrdersTable.idempotencyKey, idempotencyKey)).limit(1);
    res.status(200).json({
      replay: true,
      message: "This idempotency key has already been accepted. No second Binance order was submitted.",
      order: existing,
      reconciliationRequired: existing?.status === "pending" || existing?.status === "protection_error",
    });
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
      clientOrderId,
    });
    const [saved] = await db.update(binanceDemoExecutionOrdersTable).set({
      status: "protected",
      executedQuantity: result.executedQuantity,
      averageEntryPrice: result.averageEntryPrice,
      entryOrderId: String(result.entryOrder.orderId ?? ""),
      stopAlgoId: String(result.stopOrder.algoId ?? ""),
      takeProfitAlgoId: String(result.takeProfitOrder.algoId ?? ""),
      exchangePayload: {
        entryOrder: result.entryOrder,
        stopOrder: result.stopOrder,
        takeProfitOrder: result.takeProfitOrder,
      },
      updatedAt: new Date(),
    }).where(eq(binanceDemoExecutionOrdersTable.id, created.id)).returning();
    res.status(201).json({
      source: "binance_usdm_demo",
      liveExecutionEnabled: false,
      order: saved,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Binance Demo order failed.";
    await db.update(binanceDemoExecutionOrdersTable).set({
      status: /Protective bracket failed|outcome may be unknown/i.test(message) ? "protection_error" : "rejected",
      lastError: message,
      updatedAt: new Date(),
    }).where(eq(binanceDemoExecutionOrdersTable.id, created.id));
    const status = /disabled|credentials are not configured/i.test(message) ? 403 : 503;
    res.status(status).json({
      error: message,
      liveExecutionEnabled: false,
      reconciliationRequired: /Protective bracket failed|outcome may be unknown/i.test(message),
      idempotencyKey,
    });
  }
});

router.get("/futures/demo/reconcile", requireDemoExecutionAuth, async (_req, res): Promise<void> => {
  try {
    const client = getDemoClient();
    const [positions, openAlgoOrders, journal] = await Promise.all([
      client.getOpenPositions(),
      client.getOpenAlgoOrders(),
      db.select().from(binanceDemoExecutionOrdersTable)
        .orderBy(desc(binanceDemoExecutionOrdersTable.createdAt)).limit(100),
    ]);
    const openSymbols = new Set(positions.map((position) => String(position.symbol ?? "")));
    const report = journal.filter((order) => order.status !== "rejected").map((order) => {
      const position = positions.find((item) => item.symbol === order.symbol);
      const algos = openAlgoOrders.filter((item) => item.symbol === order.symbol);
      const stopPresent = algos.some((item) =>
        item.type === "STOP_MARKET" || item.orderType === "STOP_MARKET");
      const targetPresent = algos.some((item) =>
        item.type === "TAKE_PROFIT_MARKET" || item.orderType === "TAKE_PROFIT_MARKET");
      return {
        order,
        exchangePosition: position ?? null,
        openProtectiveOrders: algos,
        positionPresent: Boolean(position),
        stopPresent,
        takeProfitPresent: targetPresent,
        state: position
          ? stopPresent && targetPresent ? "protected" : "protection_attention"
          : order.status === "pending" || order.status === "protection_error" ? "reconciliation_required" : "no_open_position",
      };
    });
    res.json({
      source: "binance_usdm_demo",
      liveExecutionEnabled: false,
      positions,
      openAlgoOrders,
      journal: report,
      unjournaledOpenSymbols: [...openSymbols].filter((symbol) =>
        !journal.some((order) => order.symbol === symbol && order.status !== "rejected")),
    });
  } catch (error) {
    res.status(503).json({
      error: error instanceof Error ? error.message : "Binance Demo reconciliation failed.",
    });
  }
});

export default router;
