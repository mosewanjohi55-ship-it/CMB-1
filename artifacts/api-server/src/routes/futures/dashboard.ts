import { Router, type IRouter } from "express";
import { and, desc, eq, gte, lt } from "drizzle-orm";
import {
  backtestRunsTable,
  db,
  paperTradesTable,
  type BacktestRun,
} from "@workspace/db";
import { GetFuturesDashboardResponse } from "@workspace/api-zod";
import { getOrCreateFuturesSettings, serializePaperTrade, utcDayBounds } from "../../lib/futures-db";
import {
  calculateTradeCosts,
  calculateDailyLossLimit,
  riskGateStatus,
  type BacktestConfig,
  type BacktestMetricsResult,
} from "../../lib/futures-calculations";
import { fetchBinanceFuturesMarkPrice } from "../../lib/binance-futures-data";

const router: IRouter = Router();

function latestRunSummary(run: BacktestRun | undefined) {
  if (!run) return null;
  const metrics = run.metrics as BacktestMetricsResult;
  const configuration = run.configuration as Pick<BacktestConfig, "targetRR" | "leverage">;
  return {
    id: run.id,
    symbol: run.symbol,
    dataSource:
      run.dataSource === "csv_import" ? ("csv_import" as const) : ("binance_usdm" as const),
    startTime: run.startTime.toISOString(),
    endTime: run.endTime.toISOString(),
    createdAt: run.createdAt.toISOString(),
    targetRR: configuration.targetRR,
    leverage: configuration.leverage,
    tradeCount: metrics.tradeCount,
    netPnl: metrics.netPnl,
    winRate: metrics.winRate,
    profitFactor: metrics.profitFactor,
  };
}

router.get("/futures/dashboard", async (_req, res): Promise<void> => {
  const settingsRow = await getOrCreateFuturesSettings();
  const { start, end } = utcDayBounds();
  const [paperRows, todayClosedRows, todayOpenedRows, latestRuns] = await Promise.all([
    db.select().from(paperTradesTable),
    db
      .select({ netPnl: paperTradesTable.netPnl })
      .from(paperTradesTable)
      .where(
        and(
          eq(paperTradesTable.status, "closed"),
          gte(paperTradesTable.closedAt, start),
          lt(paperTradesTable.closedAt, end),
        ),
      ),
    db
      .select({ id: paperTradesTable.id })
      .from(paperTradesTable)
      .where(
        and(
          gte(paperTradesTable.openedAt, start),
          lt(paperTradesTable.openedAt, end),
        ),
      ),
    db
      .select()
      .from(backtestRunsTable)
      .orderBy(desc(backtestRunsTable.createdAt))
      .limit(1),
  ]);

  const settings = {
    initialBalance: settingsRow.initialBalance,
    targetRR: settingsRow.targetRR,
    leverage: settingsRow.leverage,
    riskPerTrade: settingsRow.riskPerTrade,
    dailyLossCap: settingsRow.dailyLossCap,
    maxTradesPerDay: settingsRow.maxTradesPerDay,
  };
  const closedRows = paperRows.filter((trade) => trade.status === "closed");
  const openRows = paperRows.filter((trade) => trade.status === "open");
  const realizedPnl = closedRows.reduce(
    (sum, trade) => sum + (trade.netPnl ?? 0),
    0,
  );
  const realizedPnlToday = todayClosedRows.reduce(
    (sum, trade) => sum + (trade.netPnl ?? 0),
    0,
  );
  const balance = settings.initialBalance + realizedPnl;
  const symbols = [...new Set(openRows.map((trade) => trade.symbol))].slice(0, 20);
  const marks = await Promise.all(
    symbols.map(async (symbol) => [
      symbol,
      await fetchBinanceFuturesMarkPrice(symbol),
    ] as const),
  );
  const markBySymbol = new Map(marks);
  const allPositionsMarked =
    openRows.length === 0 ||
    (openRows.length <= 20 && openRows.every((trade) => markBySymbol.get(trade.symbol) != null));
  const unrealizedPnl = allPositionsMarked
    ? openRows.reduce((sum, trade) => {
        const markPrice = markBySymbol.get(trade.symbol);
        if (markPrice == null) return sum;
        const costs = calculateTradeCosts({
          side: trade.side === "short" ? "short" : "long",
          entryPrice: trade.entryPrice,
          exitPrice: markPrice,
          quantity: trade.quantity,
          entryTime: trade.openedAt.getTime(),
          exitTime: Date.now(),
          feeBps: trade.feeBps,
          slippageBps: trade.slippageBps,
          fundingBpsPer8h: trade.fundingBpsPer8h,
        });
        return sum + costs.netPnl;
      }, 0)
    : null;
  const unrealizedPnlToday = unrealizedPnl == null ? null : openRows.reduce((sum, trade) => {
    if (trade.openedAt < start || trade.openedAt >= end) return sum;
    const markPrice = markBySymbol.get(trade.symbol);
    if (markPrice == null) return sum;
    return sum + calculateTradeCosts({
      side: trade.side === "short" ? "short" : "long",
      entryPrice: trade.entryPrice,
      exitPrice: markPrice,
      quantity: trade.quantity,
      entryTime: trade.openedAt.getTime(),
      exitTime: Date.now(),
      feeBps: trade.feeBps,
      slippageBps: trade.slippageBps,
      fundingBpsPer8h: trade.fundingBpsPer8h,
    }).netPnl;
  }, 0);
  const equity = unrealizedPnl == null ? null : balance + unrealizedPnl;
  const riskEquity = equity ?? balance;
  const dailyLossLimit = calculateDailyLossLimit(riskEquity, settings.dailyLossCap);
  const riskStatus = unrealizedPnlToday == null && openRows.some((trade) => trade.openedAt >= start && trade.openedAt < end)
    ? "daily_cap_reached"
    : riskGateStatus(
        todayOpenedRows.length,
        realizedPnlToday,
        dailyLossLimit,
        settings.maxTradesPerDay,
        unrealizedPnlToday ?? 0,
      );

  res.json(
    GetFuturesDashboardResponse.parse({
      paperAccount: {
        initialBalance: settings.initialBalance,
        balance,
        equity,
        realizedPnl,
        unrealizedPnl,
        openPositionCount: openRows.length,
        openPositions: openRows.map(serializePaperTrade),
      },
      risk: {
        status: riskStatus,
        riskPerTrade: riskEquity * (settings.riskPerTrade / 100),
        dailyLossCap: dailyLossLimit,
        realizedLossToday: Math.max(0, -realizedPnlToday),
        tradesToday: todayOpenedRows.length,
        maxTradesPerDay: settings.maxTradesPerDay,
      },
      scanner: {
        status: "historical_only",
        label: "Historical backtests only · no live execution",
      },
      latestBacktest: latestRunSummary(latestRuns[0]),
    }),
  );
});

export default router;
