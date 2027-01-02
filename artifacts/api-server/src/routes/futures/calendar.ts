import { Router, type IRouter } from "express";
import { and, eq, gte, lt } from "drizzle-orm";
import {
  backtestRunsTable,
  backtestTradesTable,
  db,
  paperTradesTable,
} from "@workspace/db";
import {
  GetPnlCalendarQueryParams,
  GetPnlCalendarResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();
type CalendarTrade = {
  id: string;
  symbol: string;
  side: "long" | "short";
  entryTime: string;
  exitTime: string;
  entryPrice: number;
  exitPrice: number;
  leverage: number;
  fees: number;
  netPnl: number;
};

router.get("/futures/calendar", async (req, res): Promise<void> => {
  const parsed = GetPnlCalendarQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { month, source, runId } = parsed.data;
  const [yearText, monthText] = month.split("-");
  const year = Number(yearText);
  const monthNumber = Number(monthText);
  if (monthNumber < 1 || monthNumber > 12) {
    res.status(400).json({ error: "Month must use a valid YYYY-MM value." });
    return;
  }
  if (source === "backtest" && !runId) {
    res.status(400).json({ error: "Choose a saved backtest to view its calendar." });
    return;
  }

  const start = new Date(Date.UTC(year, monthNumber - 1, 1));
  const end = new Date(Date.UTC(year, monthNumber, 1));
  let trades: CalendarTrade[];

  if (source === "backtest") {
    const [run] = await db
      .select({ id: backtestRunsTable.id, symbol: backtestRunsTable.symbol })
      .from(backtestRunsTable)
      .where(eq(backtestRunsTable.id, runId!))
      .limit(1);
    if (!run) {
      res.status(404).json({ error: "Backtest run not found." });
      return;
    }
    const rows = await db
      .select()
      .from(backtestTradesTable)
      .where(
        and(
          eq(backtestTradesTable.runId, runId!),
          gte(backtestTradesTable.exitTime, start),
          lt(backtestTradesTable.exitTime, end),
        ),
      );
    trades = rows.map((trade) => ({
      id: trade.id,
      symbol: run.symbol,
      side: trade.side === "short" ? "short" : "long",
      entryTime: trade.entryTime.toISOString(),
      exitTime: trade.exitTime.toISOString(),
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
      leverage: trade.leverage,
      fees: trade.fees,
      netPnl: trade.netPnl,
    }));
  } else {
    const rows = await db
      .select()
      .from(paperTradesTable)
      .where(
        and(
          eq(paperTradesTable.status, "closed"),
          gte(paperTradesTable.closedAt, start),
          lt(paperTradesTable.closedAt, end),
        ),
      );
    trades = rows.flatMap((trade) =>
      trade.closedAt && trade.exitPrice !== null && trade.netPnl !== null
        ? [
            {
              id: trade.id,
              symbol: trade.symbol,
              side: trade.side === "short" ? ("short" as const) : ("long" as const),
              entryTime: trade.openedAt.toISOString(),
              exitTime: trade.closedAt.toISOString(),
              entryPrice: trade.entryPrice,
              exitPrice: trade.exitPrice,
              leverage: trade.leverage,
              fees: trade.fees,
              netPnl: trade.netPnl,
            },
          ]
        : [],
    );
  }

  const days = new Map<
    string,
    { date: string; netPnl: number; tradeCount: number; trades: CalendarTrade[] }
  >();
  for (const trade of trades) {
    const date = trade.exitTime.slice(0, 10);
    const day = days.get(date) ?? {
      date,
      netPnl: 0,
      tradeCount: 0,
      trades: [],
    };
    day.netPnl += trade.netPnl;
    day.tradeCount += 1;
    day.trades.push(trade);
    days.set(date, day);
  }

  res.json(
    GetPnlCalendarResponse.parse(
      [...days.values()]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((day) => ({ ...day, netPnl: Number(day.netPnl.toFixed(2)) })),
    ),
  );
});

export default router;
