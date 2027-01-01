import { Router, type IRouter } from "express";
import { fetchBinanceFuturesMarkPrice } from "../../lib/binance-futures-data";
import { and, desc, eq, gte, lt } from "drizzle-orm";
import {
  ClosePaperTradeBody,
  ClosePaperTradeParams,
  ClosePaperTradeResponse,
  ListPaperTradesQueryParams,
  ListPaperTradesResponse,
  OpenPaperTradeBody,
  OpenPaperTradeResponse,
} from "@workspace/api-zod";
import {
  db,
  futuresSettingsTable,
  paperTradesTable,
} from "@workspace/db";
import {
  calculateTargetPrice,
  calculateCostAwarePositionSize,
  calculateTradeCosts,
  aggregateRiskGateStatus,
  riskGateStatus,
  calculateDailyLossLimit,
  calculateRiskBudget,
} from "../../lib/futures-calculations";
import {
  getOrCreateFuturesSettings,
  serializePaperTrade,
  utcDayBounds,
} from "../../lib/futures-db";

const router: IRouter = Router();

router.get("/futures/paper-trades", async (req, res): Promise<void> => {
  const parsed = ListPaperTradesQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const status = parsed.data.status ?? "all";
  const rows =
    status === "all"
      ? await db
          .select()
          .from(paperTradesTable)
          .orderBy(desc(paperTradesTable.openedAt))
          .limit(500)
      : await db
          .select()
          .from(paperTradesTable)
          .where(eq(paperTradesTable.status, status))
          .orderBy(desc(paperTradesTable.openedAt))
          .limit(500);
  res.json(ListPaperTradesResponse.parse(rows.map(serializePaperTrade)));
});

router.post("/futures/paper-trades", async (req, res): Promise<void> => {
  const parsed = OpenPaperTradeBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const input = parsed.data;
  if (
    (input.side === "long" && input.stopPrice >= input.entryPrice) ||
    (input.side === "short" && input.stopPrice <= input.entryPrice)
  ) {
    res.status(400).json({
      error: "Long stops must be below entry; short stops must be above entry.",
    });
    return;
  }

  await getOrCreateFuturesSettings();
  const { start, end } = utcDayBounds();
  const result = await db.transaction(async (tx) => {
    // Lock the shared settings row so two simultaneous opens cannot bypass limits.
    const [settings] = await tx
      .select()
      .from(futuresSettingsTable)
      .where(eq(futuresSettingsTable.id, "default"))
      .for("update")
      .limit(1);
    if (!settings) {
      return { kind: "error" as const, status: 500, message: "Paper settings are unavailable." };
    }
    const [todayRows, todayClosedRows, openRows] = await Promise.all([
      tx
        .select({ id: paperTradesTable.id })
        .from(paperTradesTable)
        .where(
          and(
            gte(paperTradesTable.openedAt, start),
            lt(paperTradesTable.openedAt, end),
          ),
        ),
      tx
        .select({ netPnl: paperTradesTable.netPnl })
        .from(paperTradesTable)
        .where(
          and(
            eq(paperTradesTable.status, "closed"),
            gte(paperTradesTable.closedAt, start),
            lt(paperTradesTable.closedAt, end),
          ),
        ),
      tx
        .select({
          initialMargin: paperTradesTable.marginRequired,
          riskDollars: paperTradesTable.riskDollars,
          symbol: paperTradesTable.symbol,
          side: paperTradesTable.side,
          entryPrice: paperTradesTable.entryPrice,
          quantity: paperTradesTable.quantity,
          openedAt: paperTradesTable.openedAt,
          feeBps: paperTradesTable.feeBps,
          slippageBps: paperTradesTable.slippageBps,
          fundingBpsPer8h: paperTradesTable.fundingBpsPer8h,
        })
        .from(paperTradesTable)
        .where(eq(paperTradesTable.status, "open")),
    ]);
    const realizedPnlToday = todayClosedRows.reduce(
      (sum, trade) => sum + (trade.netPnl ?? 0),
      0,
    );
    const currentAggregateRisk = openRows.reduce(
      (sum, trade) => sum + trade.riskDollars,
      0,
    );
    const allClosed = await tx
      .select({ netPnl: paperTradesTable.netPnl })
      .from(paperTradesTable)
      .where(eq(paperTradesTable.status, "closed"));
    const realizedTotal = allClosed.reduce(
      (sum, trade) => sum + (trade.netPnl ?? 0),
      0,
    );

    let unrealizedPnl = 0;
    let unrealizedPnlToday = 0;
    try {
      const marks = await Promise.all(
        [...new Set(openRows.map((trade) => trade.symbol))].map(
          async (symbol) => [symbol, await fetchBinanceFuturesMarkPrice(symbol)] as const,
        ),
      );
      const markBySymbol = new Map(marks);
      for (const trade of openRows) {
        const mark = markBySymbol.get(trade.symbol);
        if (mark == null || !Number.isFinite(mark)) {
          throw new Error("An open position has no valid mark price.");
        }
        const costs = calculateTradeCosts({
          side: trade.side === "short" ? "short" : "long",
          entryPrice: trade.entryPrice,
          exitPrice: mark,
          quantity: trade.quantity,
          entryTime: trade.openedAt.getTime(),
          exitTime: Date.now(),
          feeBps: trade.feeBps,
          slippageBps: trade.slippageBps,
          fundingBpsPer8h: trade.fundingBpsPer8h,
        });
        unrealizedPnl += costs.netPnl;
        if (trade.openedAt >= start && trade.openedAt < end) {
          unrealizedPnlToday += costs.netPnl;
        }
      }
    } catch {
      return {
        kind: "error" as const,
        status: 503,
        message: "Current equity is unavailable because an open position could not be marked. Try again later.",
      };
    }

    const currentEquity = settings.initialBalance + realizedTotal + unrealizedPnl;
    let riskDollars: number;
    try {
      riskDollars = calculateRiskBudget(currentEquity, input.riskPercent, 5);
    } catch {
      return { kind: "error" as const, status: 400, message: "Paper risk per trade must be between 0.1% and 5% of current equity." };
    }
    const maximumManualRisk = currentEquity * 0.05;
    const dailyLossLimit = calculateDailyLossLimit(currentEquity, settings.dailyLossCap);
    if (
      !Number.isFinite(currentEquity) ||
      currentEquity <= 0 ||
      input.riskPercent < 0.1 ||
      input.riskPercent > 5
    ) {
      return {
        kind: "error" as const,
        status: 400,
        message: `Manual risk cannot exceed 5% of current equity. Maximum: $${Math.max(0, maximumManualRisk).toFixed(2)}.`,
      };
    }
    const maxAggregateRisk =
      (currentEquity * settings.maxAggregateOpenRiskPercent) / 100;

    if (
      aggregateRiskGateStatus(
        currentAggregateRisk,
        riskDollars,
        maxAggregateRisk,
      ) !== "within_limits"
    ) {
      return {
        kind: "error" as const,
        status: 409,
        message: `Maximum aggregate open risk exceeded. Current: $${currentAggregateRisk.toFixed(2)}, proposed: $${riskDollars.toFixed(2)}, limit: $${maxAggregateRisk.toFixed(2)}.`,
      };
    }
    const gate = riskGateStatus(
      todayRows.length,
      realizedPnlToday,
      dailyLossLimit,
      settings.maxTradesPerDay,
      unrealizedPnlToday,
    );
    if (gate !== "within_limits") {
      return {
        kind: "error" as const,
        status: 409,
        message:
          gate === "daily_cap_reached"
            ? "The daily loss cap, including today's open-position PnL, has been reached. No new paper positions can be opened today."
            : "The maximum number of paper trades for today has been reached.",
      };
    }

    let sizing;
    try {
      sizing = calculateCostAwarePositionSize({
        side: input.side,
        riskBudgetDollars: riskDollars,
        entryPrice: input.entryPrice,
        stopPrice: input.stopPrice,
        leverage: input.leverage,
        // Reserve one 8-hour funding interval until an expected holding period is configurable.
        estimatedHoldingPeriodMs: 8 * 60 * 60 * 1000,
        feeBps: settings.feeBps,
        slippageBps: settings.slippageBps,
        fundingBpsPer8h: settings.fundingBpsPer8h,
      });
    } catch (error) {
      return {
        kind: "error" as const,
        status: 400,
        message: error instanceof Error ? error.message : "Invalid position sizing.",
      };
    }
    const targetPrice = calculateTargetPrice(
      input.side,
      input.entryPrice,
      input.stopPrice,
      input.targetRR,
    );
    if (targetPrice <= 0) {
      return {
        kind: "error" as const,
        status: 400,
        message: "The configured target produces an invalid price.",
      };
    }

    const availableMargin = Math.max(
      0,
      currentEquity -
        openRows.reduce((sum, trade) => sum + trade.initialMargin, 0),
    );
    // Keep a small free-equity buffer for fees, slippage and mark-to-market
    // changes. If the stop-based size needs too much margin, scale the paper
    // quantity down rather than rejecting an otherwise valid manual trade.
    const usableMargin = availableMargin * 0.95;
    if (usableMargin <= 0) {
      return {
        kind: "error" as const,
        status: 409,
        message: "No free paper margin is available. Close an open position or add simulated equity.",
      };
    }
    if (sizing.marginRequired > usableMargin) {
      const marginScale = usableMargin / sizing.marginRequired;
      sizing = {
        ...sizing,
        quantity: sizing.quantity * marginScale,
        marginRequired: usableMargin,
        estimatedStopLoss: sizing.estimatedStopLoss * marginScale,
      };
    }
    // Persist the actual risk of the margin-capped quantity, not the larger
    // requested risk budget.
    const executedRiskDollars = sizing.estimatedStopLoss;

    const [trade] = await tx
      .insert(paperTradesTable)
      .values({
        symbol: input.symbol.trim().toUpperCase(),
        side: input.side,
        status: "open",
        entryPrice: input.entryPrice,
        stopPrice: input.stopPrice,
        targetPrice,
        targetRR: input.targetRR,
        leverage: input.leverage,
        riskDollars: executedRiskDollars,
        quantity: sizing.quantity,
        marginRequired: sizing.marginRequired,
        feeBps: settings.feeBps,
        slippageBps: settings.slippageBps,
        fundingBpsPer8h: settings.fundingBpsPer8h,
      })
      .returning();
    return { kind: "success" as const, trade };
  });

  if (result.kind === "error") {
    res.status(result.status).json({ error: result.message });
    return;
  }
  res.status(201).json(OpenPaperTradeResponse.parse(serializePaperTrade(result.trade)));
});

router.post("/futures/paper-trades/monitor", async (_req, res): Promise<void> => {
  const openTrades = await db
    .select()
    .from(paperTradesTable)
    .where(eq(paperTradesTable.status, "open"));

  if (openTrades.length === 0) {
    res.json({ checked: 0, closed: [], unavailableSymbols: [] });
    return;
  }

  const symbols = [...new Set(openTrades.map((trade) => trade.symbol))];
  const markResults = await Promise.all(
    symbols.map(async (symbol) => [symbol, await fetchBinanceFuturesMarkPrice(symbol)] as const),
  );
  const markBySymbol = new Map(markResults);
  const unavailableSymbols = symbols.filter((symbol) => markBySymbol.get(symbol) == null);
  const closed = [];

  for (const snapshot of openTrades) {
    const mark = markBySymbol.get(snapshot.symbol);
    if (mark == null || !Number.isFinite(mark)) continue;

    const long = snapshot.side === "long";
    const stopTriggered = long ? mark <= snapshot.stopPrice : mark >= snapshot.stopPrice;
    const targetTriggered = long ? mark >= snapshot.targetPrice : mark <= snapshot.targetPrice;
    if (!stopTriggered && !targetTriggered) continue;

    const result = await db.transaction(async (tx) => {
      const [settings] = await tx
        .select({ id: futuresSettingsTable.id })
        .from(futuresSettingsTable)
        .where(eq(futuresSettingsTable.id, "default"))
        .for("update")
        .limit(1);
      if (!settings) throw new Error("Paper settings are unavailable.");

      const [trade] = await tx
        .select()
        .from(paperTradesTable)
        .where(eq(paperTradesTable.id, snapshot.id))
        .for("update")
        .limit(1);
      if (!trade || trade.status !== "open") return null;

      const closedAt = new Date();
      const costs = calculateTradeCosts({
        side: trade.side === "short" ? "short" : "long",
        entryPrice: trade.entryPrice,
        exitPrice: mark,
        quantity: trade.quantity,
        entryTime: trade.openedAt.getTime(),
        exitTime: closedAt.getTime(),
        feeBps: trade.feeBps,
        slippageBps: trade.slippageBps,
        fundingBpsPer8h: trade.fundingBpsPer8h,
      });
      const [updated] = await tx
        .update(paperTradesTable)
        .set({
          status: "closed",
          exitPrice: mark,
          grossPnl: costs.grossPnl,
          fees: costs.fees,
          slippage: costs.slippage,
          funding: costs.funding,
          netPnl: costs.netPnl,
          closedAt,
        })
        .where(eq(paperTradesTable.id, trade.id))
        .returning();
      return {
        reason: stopTriggered ? "stop" as const : "target" as const,
        trade: serializePaperTrade(updated),
      };
    });
    if (result) closed.push(result);
  }

  res.json({
    checked: openTrades.length - unavailableSymbols.length,
    closed,
    unavailableSymbols,
    executionEnabled: false,
    note: "Paper-only mark-price monitoring; this endpoint must be scheduled or called to process exits.",
  });
});

router.post(
  "/futures/paper-trades/:tradeId/close",
  async (req, res): Promise<void> => {
    const params = ClosePaperTradeParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }
    const parsed = ClosePaperTradeBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    await getOrCreateFuturesSettings();
    const result = await db.transaction(async (tx) => {
      const [settings] = await tx
        .select({ id: futuresSettingsTable.id })
        .from(futuresSettingsTable)
        .where(eq(futuresSettingsTable.id, "default"))
        .for("update")
        .limit(1);
      if (!settings) throw new Error("Paper settings are unavailable.");

      const [trade] = await tx
        .select()
        .from(paperTradesTable)
        .where(eq(paperTradesTable.id, params.data.tradeId))
        .for("update")
        .limit(1);
      if (!trade || trade.status !== "open") return null;

      const closedAt = new Date();
      const costs = calculateTradeCosts({
        side: trade.side === "short" ? "short" : "long",
        entryPrice: trade.entryPrice,
        exitPrice: parsed.data.exitPrice,
        quantity: trade.quantity,
        entryTime: trade.openedAt.getTime(),
        exitTime: closedAt.getTime(),
        feeBps: trade.feeBps,
        slippageBps: trade.slippageBps,
        fundingBpsPer8h: trade.fundingBpsPer8h,
      });
      const [closedTrade] = await tx
        .update(paperTradesTable)
        .set({
          status: "closed",
          exitPrice: parsed.data.exitPrice,
          grossPnl: costs.grossPnl,
          fees: costs.fees,
          slippage: costs.slippage,
          funding: costs.funding,
          netPnl: costs.netPnl,
          closedAt,
        })
        .where(eq(paperTradesTable.id, trade.id))
        .returning();
      return closedTrade;
    });

    if (!result) {
      res.status(404).json({ error: "Open paper trade not found." });
      return;
    }
    res.json(ClosePaperTradeResponse.parse(serializePaperTrade(result)));
  },
);

export default router;
