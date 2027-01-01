import assert from "node:assert/strict";
import { db, pool, futuresSettingsTable, paperTradesTable, paperTradeManagementEventsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  aggregateRiskGateStatus,
  calculateCostAwarePositionSize,
  calculateDailyLossLimit,
  calculateRiskBudget,
  riskGateStatus,
} from "./futures-calculations.ts";
import { getOrCreateFuturesSettings } from "./futures-db.ts";

function assertIsDisposableCiDatabase() {
  if (process.env.CMB_DB_INTEGRATION_TEST !== "true") {
    throw new Error("Refusing database integration test: explicit CI test flag is missing.");
  }
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error("DATABASE_URL is required.");
  const url = new URL(raw);
  if (!["localhost", "127.0.0.1", "::1"].includes(url.hostname) || url.pathname !== "/cmb_test") {
    throw new Error("Refusing to run: integration tests are restricted to the disposable local cmb_test database.");
  }
}

async function main() {
  assertIsDisposableCiDatabase();
  try {
    await db.delete(paperTradeManagementEventsTable);
    await db.delete(paperTradesTable);
    await db.delete(futuresSettingsTable);

    const settings = await getOrCreateFuturesSettings();
    assert.equal(settings.initialBalance, 100);
    assert.equal(settings.leverage, 5);
    assert.equal(settings.riskPerTrade, 5);
    assert.equal(settings.maxAggregateOpenRiskPercent, 10);
    assert.equal(settings.dailyLossCap, 10);
    assert.equal(settings.maxTradesPerDay, 3);
    assert.equal(settings.targetRR, 3);

    const equity = settings.initialBalance;
    const riskBudget = calculateRiskBudget(equity, settings.riskPerTrade);
    const dailyLossLimit = calculateDailyLossLimit(equity, settings.dailyLossCap);
    assert.equal(riskBudget, 5);
    assert.equal(dailyLossLimit, 10);

    const sizing = calculateCostAwarePositionSize({
      side: "long",
      riskBudgetDollars: riskBudget,
      entryPrice: 100,
      stopPrice: 98,
      leverage: settings.leverage,
      estimatedHoldingPeriodMs: 8 * 60 * 60 * 1000,
      feeBps: settings.feeBps,
      slippageBps: settings.slippageBps,
      fundingBpsPer8h: settings.fundingBpsPer8h,
    });
    assert.ok(sizing.estimatedStopLoss <= 5.000001);
    assert.ok(sizing.quantity > 0 && sizing.marginRequired > 0);

    const now = new Date();
    const openTrade = {
      symbol: "TESTUSDT",
      side: "long",
      status: "open",
      entryPrice: 100,
      stopPrice: 98,
      targetPrice: 106,
      targetRR: 3,
      leverage: 5,
      riskDollars: 5,
      quantity: sizing.quantity,
      marginRequired: sizing.marginRequired,
      feeBps: settings.feeBps,
      slippageBps: settings.slippageBps,
      fundingBpsPer8h: settings.fundingBpsPer8h,
      openedAt: now,
    } as const;

    await db.insert(paperTradesTable).values([openTrade, { ...openTrade, symbol: "TEST2USDT" }]);
    const openRows = await db.select().from(paperTradesTable).where(eq(paperTradesTable.status, "open"));
    assert.equal(openRows.length, 2, "two independent paper positions should persist");
    await db.insert(paperTradeManagementEventsTable).values({
      tradeId: openRows[0]!.id,
      eventType: "mode_changed",
      managementMode: "adaptive_break_even",
      continuationScore: 64,
      markPrice: 102,
      previousStopPrice: 98,
      newStopPrice: 100.1,
      reason: "Continuation evidence is moderate.",
      evidence: ["Trend alignment confirmed."],
      occurredAt: now,
    });
    const auditRows = await db.select().from(paperTradeManagementEventsTable)
      .where(eq(paperTradeManagementEventsTable.tradeId, openRows[0]!.id));
    assert.equal(auditRows.length, 1, "adaptive management audit event should persist with its paper trade");

    const currentOpenRisk = openRows.reduce((sum, row) => sum + row.riskDollars, 0);
    assert.equal(currentOpenRisk, 10);
    assert.equal(aggregateRiskGateStatus(currentOpenRisk - 5, 5, 10), "within_limits");
    assert.equal(aggregateRiskGateStatus(currentOpenRisk, 0.01, 10), "aggregate_risk_cap_reached");

    await db.insert(paperTradesTable).values({
      symbol: "LOSSUSDT",
      side: "long",
      status: "closed",
      entryPrice: 100,
      stopPrice: 98,
      targetPrice: 106,
      targetRR: 3,
      exitPrice: 98,
      leverage: 5,
      riskDollars: 5,
      quantity: 1,
      marginRequired: 20,
      grossPnl: -5,
      fees: 0.5,
      slippage: 0.25,
      funding: 0.25,
      netPnl: -6,
      feeBps: settings.feeBps,
      slippageBps: settings.slippageBps,
      fundingBpsPer8h: settings.fundingBpsPer8h,
      openedAt: now,
      closedAt: now,
    });
    const closedRows = await db.select({ netPnl: paperTradesTable.netPnl })
      .from(paperTradesTable).where(eq(paperTradesTable.status, "closed"));
    const realizedToday = closedRows.reduce((sum, row) => sum + (row.netPnl ?? 0), 0);
    assert.equal(realizedToday, -6);
    assert.equal(
      riskGateStatus(2, realizedToday, dailyLossLimit, settings.maxTradesPerDay, -4),
      "daily_cap_reached",
      "realized plus unrealized daily losses must block further entries at the $10 limit",
    );
    assert.equal(
      riskGateStatus(2, realizedToday, dailyLossLimit, settings.maxTradesPerDay, -3.99),
      "within_limits",
    );

    console.log("PASS: isolated PostgreSQL paper-trading integration checks");
    console.log("PASS: $100 equity -> $5 risk budget; cost-aware sizing includes fees, slippage and funding");
    console.log("PASS: two $5 positions persist; $10 aggregate cap accepts exact limit and rejects excess");
    console.log("PASS: $6 realized + $4 unrealized loss triggers $10 daily loss guard");
  } finally {
    await db.delete(paperTradesTable);
    await db.delete(futuresSettingsTable);
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
