import { logger } from "./logger";
import { isOrderBookConfirmedSignal } from "./ai-signal-engine.ts";
import { AUTOMATED_PAPER_MIN_CONFIDENCE } from "./futures-calculations.ts";

type PaperTrade = {
  symbol: string;
  openedAt: string;
};
type Signal = {
  symbol: string;
  side: "long" | "short";
  entryPrice: number;
  stopPrice: number;
  targetRR: number;
  evaluatedAt: string;
  confidence: number;
};

let cycleRunning = false;

async function requestJson<T>(baseUrl: string, path: string): Promise<T> {
  const response = await fetch(new URL(path, baseUrl), {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

async function runPaperTradingCycle(baseUrl: string): Promise<void> {
  if (cycleRunning) return;
  cycleRunning = true;
  try {
    // Process protective paper exits before considering any new entry.
    const monitorResponse = await fetch(new URL("/api/futures/paper-trades/monitor", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(25_000),
    });
    if (!monitorResponse.ok) throw new Error(`Paper monitor returned HTTP ${monitorResponse.status}`);

    const blackSwan = await requestJson<{
      mode: "NORMAL" | "CAUTION" | "EMERGENCY";
      allowNewEntries: boolean;
      reason: string;
    }>(baseUrl, "/api/futures/black-swan");
    if (!blackSwan.allowNewEntries) {
      logger.warn({ mode: blackSwan.mode, reason: blackSwan.reason },
        "Black Swan protocol blocked new paper entries");
      return;
    }

    const [settings, signalsPayload, trades] = await Promise.all([
      requestJson<{
        leverage: number;
        targetRR: number;
        maxTradesPerDay: number;
        riskPerTrade: number;
      }>(baseUrl, "/api/futures/settings"),
      requestJson<{ signals: Signal[] }>(baseUrl, "/api/futures/ai-signals"),
      requestJson<PaperTrade[]>(baseUrl, "/api/futures/paper-trades?status=all"),
    ]);

    const candidates = (signalsPayload.signals ?? [])
      .filter((signal) => signal.confidence >= AUTOMATED_PAPER_MIN_CONFIDENCE)
      .slice(0, 20);
    if (!candidates.length) {
      logger.info("Paper cycle completed: no qualifying AI signals");
      return;
    }

    const symbols = candidates.map((signal) => signal.symbol).join(",");
    const books = await requestJson<{
      orderBooks: Array<{ symbol: string; pressure: string; spreadBps: number }>;
    }>(baseUrl, `/api/futures/order-book?symbols=${encodeURIComponent(symbols)}`);
    const booksBySymbol = new Map((books.orderBooks ?? []).map((book) => [book.symbol, book]));
    const existingTrades = trades ?? [];
    let opened = 0;

    for (const signal of candidates) {
      const book = booksBySymbol.get(signal.symbol);
      if (!isOrderBookConfirmedSignal(signal, book)) continue;

      // Prevent repeated entries from the same 15-minute signal candle, including after a restart.
      const alreadyTradedThisSignal = existingTrades.some((trade) =>
        trade.symbol === signal.symbol &&
        new Date(trade.openedAt).getTime() >= new Date(signal.evaluatedAt).getTime()
      );
      if (alreadyTradedThisSignal) continue;

      const response = await fetch(new URL("/api/futures/paper-trades", baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          symbol: signal.symbol,
          side: signal.side,
          entryPrice: signal.entryPrice,
          stopPrice: signal.stopPrice,
          targetRR: settings.targetRR,
          leverage: settings.leverage,
          riskPercent: settings.riskPerTrade,
        }),
        signal: AbortSignal.timeout(25_000),
      });
      if (response.ok) {
        const openedTrade = await response.json() as PaperTrade;
        existingTrades.push(openedTrade);
        opened += 1;
      } else if (response.status === 409) {
        // Risk limits, daily trade caps or margin limits take precedence over automation.
        break;
      }
    }

    logger.info({
      evaluated: candidates.length,
      opened,
      orderBookConfirmed: books.orderBooks?.filter((book) =>
        candidates.some((signal) => signal.symbol === book.symbol &&
          isOrderBookConfirmedSignal(signal, book))
      ).length ?? 0,
    }, "Paper trading cycle completed");
  } catch (error) {
    logger.error({ err: error }, "Paper trading cycle failed; no live orders were sent");
  } finally {
    cycleRunning = false;
  }
}

export function startPaperTradingScheduler(port: number): void {
  if (process.env["PAPER_TRADING_AUTOMATION_ENABLED"] !== "true") {
    logger.info("Automated paper trading is disabled; set PAPER_TRADING_AUTOMATION_ENABLED=true to opt in");
    return;
  }

  const configuredInterval = Number(process.env["PAPER_TRADING_INTERVAL_MS"] ?? 60_000);
  const intervalMs = Number.isFinite(configuredInterval)
    ? Math.max(30_000, Math.min(configuredInterval, 15 * 60_000))
    : 60_000;
  const baseUrl = `http://127.0.0.1:${port}`;

  const timer = setInterval(() => void runPaperTradingCycle(baseUrl), intervalMs);
  timer.unref();
  setTimeout(() => void runPaperTradingCycle(baseUrl), 5_000).unref();
  logger.warn({
    intervalMs,
    mode: "paper_only",
    note: "Run this scheduler on exactly one API instance to avoid duplicate cycles.",
  }, "Automated paper trading scheduler enabled");
}
