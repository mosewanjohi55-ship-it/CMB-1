import { eq } from "drizzle-orm";
import {
  db,
  futuresSettingsTable,
  type FuturesSettings as FuturesSettingsRow,
  type PaperTrade as PaperTradeRow,
} from "@workspace/db";
import {
  inferRiskRewardTarget,
  normalizeRiskRewardTarget,
  type RiskRewardTarget,
} from "./futures-calculations.ts";

export type FuturesSettingsValue = {
  initialBalance: number;
  targetRR: RiskRewardTarget;
  leverage: number;
  riskPerTrade: number;
  maxAggregateOpenRiskPercent: number;
  dailyLossCap: number;
  maxTradesPerDay: number;
  feeBps: number;
  slippageBps: number;
  fundingBpsPer8h: number;
};

export async function getOrCreateFuturesSettings(): Promise<FuturesSettingsRow> {
  const [existing] = await db
    .select()
    .from(futuresSettingsTable)
    .where(eq(futuresSettingsTable.id, "default"))
    .limit(1);
  if (existing) return existing;

  await db
    .insert(futuresSettingsTable)
    .values({ id: "default", initialBalance: 100, leverage: 5, riskPerTrade: 5, maxAggregateOpenRiskPercent: 10, dailyLossCap: 10, maxTradesPerDay: 3, targetRR: 3 })
    .onConflictDoNothing();
  const [created] = await db
    .select()
    .from(futuresSettingsTable)
    .where(eq(futuresSettingsTable.id, "default"))
    .limit(1);
  if (!created) throw new Error("Could not initialize paper trading settings.");
  return created;
}

export function serializeSettings(
  row: FuturesSettingsRow,
): FuturesSettingsValue {
  return {
    initialBalance: row.initialBalance,
    targetRR: normalizeRiskRewardTarget(row.targetRR),
    leverage: row.leverage,
    riskPerTrade: row.riskPerTrade,
    maxAggregateOpenRiskPercent: row.maxAggregateOpenRiskPercent,
    dailyLossCap: row.dailyLossCap,
    maxTradesPerDay: row.maxTradesPerDay,
    feeBps: row.feeBps,
    slippageBps: row.slippageBps,
    fundingBpsPer8h: row.fundingBpsPer8h,
  };
}

export function serializePaperTrade(row: PaperTradeRow) {
  return {
    id: row.id,
    symbol: row.symbol,
    side: row.side === "short" ? ("short" as const) : ("long" as const),
    status: row.status === "closed" ? ("closed" as const) : ("open" as const),
    entryPrice: row.entryPrice,
    stopPrice: row.stopPrice,
    targetPrice: row.targetPrice,
    targetRR:
      row.targetRR == null
        ? inferRiskRewardTarget(row.entryPrice, row.stopPrice, row.targetPrice)
        : normalizeRiskRewardTarget(row.targetRR),
    initialStopPrice: row.initialStopPrice ?? row.stopPrice,
    managementMode: row.managementMode === "trend_runner" || row.managementMode === "adaptive_break_even"
      ? row.managementMode : "fixed_target",
    continuationScore: row.continuationScore,
    managementReason: row.managementReason,
    managementEvidence: row.managementEvidence,
    breakEvenActivatedAt: row.breakEvenActivatedAt?.toISOString() ?? null,
    lastManagedAt: row.lastManagedAt?.toISOString() ?? null,
    exitPrice: row.exitPrice,
    leverage: row.leverage,
    riskDollars: row.riskDollars,
    quantity: row.quantity,
    marginRequired: row.marginRequired,
    grossPnl: row.grossPnl,
    fees: row.fees,
    slippage: row.slippage,
    funding: row.funding,
    netPnl: row.netPnl,
    openedAt: row.openedAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}

export function utcDayBounds(date = new Date()) {
  const start = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}
