import { and, eq, inArray } from "drizzle-orm";
import { db, binanceDemoExecutionOrdersTable } from "@workspace/db";
import { BinanceDemoFuturesClient } from "./binance-demo-futures.ts";
import { logger } from "./logger";

const RECONCILE_INTERVAL_MS = 30_000;
let interval: ReturnType<typeof setInterval> | undefined;
let running = false;

function isEnabled(): boolean {
  return process.env["BINANCE_DEMO_TRADING_ENABLED"] === "true" &&
    Boolean(process.env["BINANCE_DEMO_API_KEY"]) &&
    Boolean(process.env["BINANCE_DEMO_API_SECRET"]);
}

/**
 * Read-only recovery loop. It reconciles the durable CMB journal against
 * Binance Demo after every API start and periodically thereafter. It never
 * submits, cancels, or modifies exchange orders automatically.
 */
export function startBinanceDemoReconciliationScheduler(): void {
  if (interval) return;
  if (!isEnabled()) {
    logger.info("Binance Demo reconciliation is dormant until Demo credentials and explicit execution opt-in are configured.");
    return;
  }

  const reconcile = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const client = new BinanceDemoFuturesClient();
      const [positions, algoOrders, journal] = await Promise.all([
        client.getOpenPositions(),
        client.getOpenAlgoOrders(),
        db.select().from(binanceDemoExecutionOrdersTable)
          .where(inArray(binanceDemoExecutionOrdersTable.status, [
            "pending", "protected", "protection_error", "protection_attention", "reconciliation_required",
          ])),
      ]);

      const now = new Date();
      for (const order of journal) {
        const position = positions.find((item) =>
          item.symbol === order.symbol && Number(item.positionAmt) !== 0);
        const algos = algoOrders.filter((item) => item.symbol === order.symbol);
        const stopPresent = algos.some((item) =>
          (item.type === "STOP_MARKET" || item.orderType === "STOP_MARKET") &&
          Number(item.triggerPrice) > 0 &&
          Math.abs(Number(item.triggerPrice) - order.stopPrice) <= Math.max(order.stopPrice * 0.0002, 1e-8));
        const targetPresent = algos.some((item) =>
          (item.type === "TAKE_PROFIT_MARKET" || item.orderType === "TAKE_PROFIT_MARKET") &&
          Number(item.triggerPrice) > 0 &&
          Math.abs(Number(item.triggerPrice) - order.takeProfitPrice) <= Math.max(order.takeProfitPrice * 0.0002, 1e-8));

        let status = order.status;
        let lastError: string | null = null;
        if (position) {
          status = stopPresent && targetPresent ? "protected" : "protection_attention";
          if (status === "protection_attention") {
            lastError = "An exchange position exists but its expected protective bracket could not be fully verified. Manual reconciliation required; no duplicate orders were submitted.";
          }
        } else if (order.status === "protected" || order.status === "protection_attention") {
          status = "closed";
        } else if (order.status === "pending" || order.status === "protection_error" || order.status === "reconciliation_required") {
          status = "reconciliation_required";
          lastError = "No matching open position was found for an unresolved execution journal entry. Verify the Binance Demo order history before retrying.";
        }

        await db.update(binanceDemoExecutionOrdersTable).set({
          status,
          lastError,
          exchangePayload: {
            ...(order.exchangePayload ?? {}),
            lastReconciliation: {
              checkedAt: now.toISOString(),
              position: position ?? null,
              protectiveOrders: algos,
              stopPresent,
              takeProfitPresent: targetPresent,
            },
          },
          updatedAt: now,
        }).where(and(
          eq(binanceDemoExecutionOrdersTable.id, order.id),
          inArray(binanceDemoExecutionOrdersTable.status, [
            "pending", "protected", "protection_error", "protection_attention", "reconciliation_required",
          ]),
        ));
      }
      logger.info({
        positions: positions.length,
        journalEntries: journal.length,
        protectionAttention: journal.filter((order) => {
          const position = positions.find((item) => item.symbol === order.symbol);
          if (!position) return false;
          const algos = algoOrders.filter((item) => item.symbol === order.symbol);
          const stop = algos.some((item) => item.type === "STOP_MARKET" || item.orderType === "STOP_MARKET");
          const target = algos.some((item) => item.type === "TAKE_PROFIT_MARKET" || item.orderType === "TAKE_PROFIT_MARKET");
          return !stop || !target;
        }).length,
      }, "Binance Demo journal reconciliation completed");
    } catch (error) {
      logger.error({ err: error }, "Binance Demo journal reconciliation failed");
    } finally {
      running = false;
    }
  };

  void reconcile();
  interval = setInterval(() => void reconcile(), RECONCILE_INTERVAL_MS);
  interval.unref?.();
  logger.info({ intervalMs: RECONCILE_INTERVAL_MS }, "Binance Demo journal reconciliation scheduler started");
}
