import { Router, type IRouter } from "express";
import { desc, eq } from "drizzle-orm";
import {
  BacktestRun,
  BacktestTrade,
  backtestRunsTable,
  backtestTradesTable,
  db,
} from "@workspace/db";
import {
  CreateBacktestBody,
  CreateBacktestResponse,
  GetBacktestParams,
  GetBacktestResponse,
  ListBacktestsResponse,
} from "@workspace/api-zod";
import { fetchBinanceFuturesCandles } from "../../lib/binance-futures-data";
import {
  addUtcMonths,
  CANDLE_INTERVAL_MS,
  runBacktest,
  type BacktestConfig,
  type BacktestMetricsResult,
  type BacktestTradeResult,
  type Candle,
  validateCandles,
} from "../../lib/futures-calculations";
import { getOrCreateFuturesSettings } from "../../lib/futures-db";

const router: IRouter = Router();

function getMetrics(run: BacktestRun): BacktestMetricsResult {
  return run.metrics as BacktestMetricsResult;
}

function summaryFromRun(run: BacktestRun) {
  const metrics = getMetrics(run);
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

function serializeTrade(row: BacktestTrade) {
  return {
    id: row.id,
    side: row.side === "short" ? ("short" as const) : ("long" as const),
    entryTime: row.entryTime.toISOString(),
    exitTime: row.exitTime.toISOString(),
    entryPrice: row.entryPrice,
    stopPrice: row.stopPrice,
    targetPrice: row.targetPrice,
    exitPrice: row.exitPrice,
    quantity: row.quantity,
    leverage: row.leverage,
    marginRequired: row.marginRequired,
    plannedRiskDollars: row.plannedRiskDollars,
    grossPnl: row.grossPnl,
    fees: row.fees,
    slippage: row.slippage,
    funding: row.funding,
    netPnl: row.netPnl,
    exitReason:
      row.exitReason === "target"
        ? ("target" as const)
        : row.exitReason === "end_of_data"
          ? ("end_of_data" as const)
          : ("stop" as const),
    managementMode: row.managementMode === "trend_runner" || row.managementMode === "adaptive_break_even"
      ? row.managementMode : "fixed_target",
    continuationScore: row.continuationScore,
  };
}

function reportFromRows(run: BacktestRun, trades: BacktestTrade[]) {
  return {
    run: summaryFromRun(run),
    configuration: run.configuration as BacktestConfig,
    metrics: getMetrics(run),
    trades: trades.map(serializeTrade),
    equityCurve: run.equityCurve,
    dailyPnl: run.dailyPnl,
  };
}

router.get("/futures/backtests", async (_req, res): Promise<void> => {
  const runs = await db
    .select()
    .from(backtestRunsTable)
    .orderBy(desc(backtestRunsTable.createdAt))
    .limit(100);
  res.json(ListBacktestsResponse.parse(runs.map(summaryFromRun)));
});

router.post("/futures/backtests", async (req, res): Promise<void> => {
  const parsed = CreateBacktestBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const input = parsed.data;
  const currentTime = Date.now();
  const isCsvImport = input.candles !== undefined;
  const suppliedCandles = ((input.candles ?? []) as Candle[])
    .filter((candle) => candle.openTime + CANDLE_INTERVAL_MS <= currentTime)
    .sort((a, b) => a.openTime - b.openTime);
  if (isCsvImport && suppliedCandles.length === 0) {
    res.status(400).json({ error: "The imported CSV contains no candle rows." });
    return;
  }
  const selectedEnd = isCsvImport
    ? suppliedCandles[suppliedCandles.length - 1].openTime + CANDLE_INTERVAL_MS
    : currentTime;
  const windowStart = addUtcMonths(new Date(selectedEnd), -input.months);
  const fetchStart = windowStart.getTime() - 250 * CANDLE_INTERVAL_MS;
  let candles: Candle[];

  try {
    candles = isCsvImport
      ? suppliedCandles.filter((candle) => candle.openTime >= fetchStart)
      : await fetchBinanceFuturesCandles(fetchStart, currentTime);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown historical data error.";
    if (isCsvImport) {
      res.status(400).json({ error: message });
      return;
    }
    req.log.warn({ error: message }, "Unable to fetch Binance futures history");
    res.status(502).json({
      error: `Binance historical candles are unavailable. Import a valid 15-minute CSV and retry. ${message}`,
    });
    return;
  }

  candles = candles.filter(
    (candle) => candle.openTime + CANDLE_INTERVAL_MS <= Date.now(),
  );
  const validationError = validateCandles(candles);
  if (validationError) {
    res.status(400).json({ error: validationError });
    return;
  }
  const periodCandles = candles.filter(
    (candle) => candle.openTime + CANDLE_INTERVAL_MS > windowStart.getTime(),
  );
  if (periodCandles.length === 0) {
    res.status(400).json({
      error: "The candle file contains no closed candles in the selected period.",
    });
    return;
  }

  if (isCsvImport && periodCandles[0].openTime > windowStart.getTime()) {
    res.status(400).json({
      error: "The imported CSV does not cover the full selected backtest period. Import more historical candles and retry.",
    });
    return;
  }

  const settings = await getOrCreateFuturesSettings();
  const configuration: BacktestConfig = {
    months: input.months,
    targetRR: input.targetRR,
    leverage: input.leverage,
    riskPerTrade: input.riskPerTrade,
    atrMultiplier: input.atrMultiplier,
    dailyLossCap: input.dailyLossCap,
    maxTradesPerDay: input.maxTradesPerDay,
    feeBps: input.feeBps,
    slippageBps: input.slippageBps,
    fundingBpsPer8h: input.fundingBpsPer8h,
    maxAggregateOpenRiskPercent: settings.maxAggregateOpenRiskPercent,
  };
  let calculation;
  try {
    calculation = runBacktest(candles, configuration, settings.initialBalance, windowStart);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Backtest calculation failed.",
    });
    return;
  }

  const dataSource = isCsvImport ? "csv_import" : "binance_usdm";
  const candlePeriod = candles.filter(
    (candle) => candle.openTime + CANDLE_INTERVAL_MS > windowStart.getTime(),
  );
  const startTime = new Date(
    Math.max(windowStart.getTime(), candlePeriod[0].openTime),
  );
  const endTime = new Date(
    candlePeriod[candlePeriod.length - 1].openTime + CANDLE_INTERVAL_MS,
  );

  const persisted = await db.transaction(async (tx) => {
    const [run] = await tx
      .insert(backtestRunsTable)
      .values({
        symbol: "BTCUSDT",
        dataSource,
        startTime,
        endTime,
        configuration,
        metrics: calculation.metrics,
        equityCurve: calculation.equityCurve,
        dailyPnl: calculation.dailyPnl,
      })
      .returning();
    const tradeRows =
      calculation.trades.length > 0
        ? await tx
            .insert(backtestTradesTable)
            .values(
              calculation.trades.map((trade: BacktestTradeResult) => ({
                runId: run.id,
                side: trade.side,
                entryTime: new Date(trade.entryTime),
                exitTime: new Date(trade.exitTime),
                entryPrice: trade.entryPrice,
                stopPrice: trade.stopPrice,
                targetPrice: trade.targetPrice,
                exitPrice: trade.exitPrice,
                quantity: trade.quantity,
                leverage: trade.leverage,
                marginRequired: trade.marginRequired,
                plannedRiskDollars: trade.plannedRiskDollars,
                grossPnl: trade.grossPnl,
                fees: trade.fees,
                slippage: trade.slippage,
                funding: trade.funding,
                netPnl: trade.netPnl,
                exitReason: trade.exitReason,
                managementMode: trade.managementMode,
                continuationScore: trade.continuationScore,
              })),
            )
            .returning()
        : [];
    return { run, tradeRows };
  });

  res
    .status(201)
    .json(
      CreateBacktestResponse.parse(
        reportFromRows(persisted.run, persisted.tradeRows),
      ),
    );
});

router.get("/futures/backtests/:runId", async (req, res): Promise<void> => {
  const params = GetBacktestParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const [run] = await db
    .select()
    .from(backtestRunsTable)
    .where(eq(backtestRunsTable.id, params.data.runId))
    .limit(1);
  if (!run) {
    res.status(404).json({ error: "Backtest run not found." });
    return;
  }
  const trades = await db
    .select()
    .from(backtestTradesTable)
    .where(eq(backtestTradesTable.runId, run.id))
    .orderBy(backtestTradesTable.entryTime);
  res.json(GetBacktestResponse.parse(reportFromRows(run, trades)));
});

export default router;
