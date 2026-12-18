import { Router, type IRouter } from "express";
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
  calculatePositionSize,
  calculateTradeCosts,
  riskGateStatus,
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
    if (input.riskDollars > settings.riskPerTrade) {
      return {
        kind: "error" as const,
        status: 400,
        message: `Risk per trade cannot exceed the configured $${settings.riskPerTrade.toFixed(2)} limit.`,
      };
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
        })
        .from(paperTradesTable)
        .where(eq(paperTradesTable.status, "open")),
    ]);
    const realizedPnlToday = todayClosedRows.reduce(
      (sum, trade) => sum + (trade.netPnl ?? 0),
      0,
    );
    const gate = riskGateStatus(
      todayRows.length,
      realizedPnlToday,
      settings.dailyLossCap,
      settings.maxTradesPerDay,
    );
    if (gate !== "within_limits") {
      return {
        kind: "error" as const,
        status: 409,
        message:
          gate === "daily_cap_reached"
            ? "The daily realized loss cap has been reached. No new paper positions can be opened today."
            : "The maximum number of paper trades for today has been reached.",
      };
    }

    let sizing;
    try {
      sizing = calculatePositionSize(
        input.riskDollars,
        input.entryPrice,
        input.stopPrice,
        input.leverage,
      );
    } catch (error) {
      return {
        kind: "error" as const,
        status: 400,
        message: error instanceof Error ? error.message : "Invalid position sizing.",
      };
    }
    const targetDistance =
      Math.abs(input.entryPrice - input.stopPrice) * input.targetRR;
    const targetPrice =
      input.side === "long"
        ? input.entryPrice + targetDistance
        : input.entryPrice - targetDistance;
    if (targetPrice <= 0) {
      return {
        kind: "error" as const,
        status: 400,
        message: "The configured target produces an invalid price.",
      };
    }

    const allClosed = await tx
      .select({ netPnl: paperTradesTable.netPnl })
      .from(paperTradesTable)
      .where(eq(paperTradesTable.status, "closed"));
    const realizedTotal = allClosed.reduce(
      (sum, trade) => sum + (trade.netPnl ?? 0),
      0,
    );
    const availableMargin =
      settings.initialBalance +
      realizedTotal -
      openRows.reduce((sum, trade) => sum + trade.initialMargin, 0);
    if (sizing.marginRequired > Math.max(0, availableMargin)) {
      return {
        kind: "error" as const,
        status: 409,
        message: "Required margin exceeds the available simulated paper balance.",
      };
    }

    const [trade] = await tx
      .insert(paperTradesTable)
      .values({
        symbol: input.symbol.trim().toUpperCase(),
        side: input.side,
        status: "open",
        entryPrice: input.entryPrice,
        stopPrice: input.stopPrice,
        targetPrice,
        leverage: input.leverage,
        riskDollars: input.riskDollars,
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

    const result = await db.transaction(async (tx) => {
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
