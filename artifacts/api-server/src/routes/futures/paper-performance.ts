import { Router, type IRouter } from "express";
import { desc } from "drizzle-orm";
import { db, paperTradesTable } from "@workspace/db";
import { getOrCreateFuturesSettings } from "../../lib/futures-db";

const router: IRouter = Router();

router.get("/futures/paper-performance", async (_req, res): Promise<void> => {
  const [settings, trades] = await Promise.all([
    getOrCreateFuturesSettings(),
    db.select().from(paperTradesTable).orderBy(desc(paperTradesTable.openedAt)).limit(10_000),
  ]);

  const closed = trades.filter((trade) => trade.status === "closed" && trade.netPnl != null);
  const open = trades.filter((trade) => trade.status === "open");
  const wins = closed.filter((trade) => (trade.netPnl ?? 0) > 0);
  const losses = closed.filter((trade) => (trade.netPnl ?? 0) < 0);
  const netPnl = closed.reduce((sum, trade) => sum + (trade.netPnl ?? 0), 0);
  // These are net outcomes after costs, not gross trade PnL.
  const netProfitOnWins = wins.reduce((sum, trade) => sum + (trade.netPnl ?? 0), 0);
  const netLossOnLosses = Math.abs(losses.reduce((sum, trade) => sum + (trade.netPnl ?? 0), 0));
  const averageWin = wins.length ? netProfitOnWins / wins.length : 0;
  const averageLoss = losses.length ? -netLossOnLosses / losses.length : 0;

  const daily = new Map<string, { netPnl: number; tradeCount: number }>();
  for (const trade of closed) {
    if (!trade.closedAt) continue;
    const date = trade.closedAt.toISOString().slice(0, 10);
    const row = daily.get(date) ?? { netPnl: 0, tradeCount: 0 };
    row.netPnl += trade.netPnl ?? 0;
    row.tradeCount += 1;
    daily.set(date, row);
  }

  let equity = settings.initialBalance;
  let peak = equity;
  let maxDrawdown = 0;
  const equityCurve = [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, result]) => {
    equity += result.netPnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak > 0 ? ((peak - equity) / peak) * 100 : 0);
    return { date, equity: Number(equity.toFixed(2)), netPnl: Number(result.netPnl.toFixed(2)), tradeCount: result.tradeCount };
  });

  res.json({
    mode: "paper_only",
    initialBalance: settings.initialBalance,
    realizedBalance: Number((settings.initialBalance + netPnl).toFixed(2)),
    realizedNetPnl: Number(netPnl.toFixed(2)),
    closedTradeCount: closed.length,
    openTradeCount: open.length,
    winCount: wins.length,
    lossCount: losses.length,
    winRatePercent: closed.length ? Number((wins.length / closed.length * 100).toFixed(2)) : 0,
    profitFactor: netLossOnLosses > 0 ? Number((netProfitOnWins / netLossOnLosses).toFixed(3)) : null,
    expectancyPerTrade: closed.length ? Number((netPnl / closed.length).toFixed(2)) : 0,
    averageWin: Number(averageWin.toFixed(2)),
    averageLoss: Number(averageLoss.toFixed(2)),
    maxClosedEquityDrawdownPercent: Number(maxDrawdown.toFixed(2)),
    equityCurve,
    generatedAt: new Date().toISOString(),
    note: "Realized paper-trade statistics only; open-position unrealized PnL is excluded. Equity curve is based on UTC close dates.",
  });
});

export default router;
