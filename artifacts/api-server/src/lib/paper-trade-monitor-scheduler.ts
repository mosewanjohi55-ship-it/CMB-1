import { logger } from "./logger";

let monitorRunning = false;

async function monitorOpenPaperTrades(baseUrl: string): Promise<void> {
  if (monitorRunning) return;
  monitorRunning = true;
  try {
    const response = await fetch(new URL("/api/futures/paper-trades/monitor", baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) throw new Error(`Paper trade monitor returned HTTP ${response.status}.`);
    const result = await response.json() as {
      checked?: number;
      closed?: Array<{ reason: string; trade: { id: string; symbol: string } }>;
      managed?: Array<{ id: string; symbol: string; mode: string; continuationScore: number }>;
      unavailableSymbols?: string[];
    };
    if ((result.closed?.length ?? 0) > 0) {
      logger.info({ closed: result.closed }, "Adaptive paper manager closed positions");
    }
    if ((result.managed?.length ?? 0) > 0) {
      logger.info({ managed: result.managed }, "Adaptive paper manager updated open positions");
    }
    if ((result.unavailableSymbols?.length ?? 0) > 0) {
      logger.warn({ symbols: result.unavailableSymbols }, "Paper manager could not obtain mark prices");
    }
  } catch (error) {
    logger.error({ err: error }, "Automatic paper trade monitoring cycle failed");
  } finally {
    monitorRunning = false;
  }
}

/** Monitors existing paper positions only; it never creates or submits an order. */
export function startPaperTradeMonitorScheduler(port: number): void {
  if (process.env["PAPER_TRADE_MONITOR_ENABLED"] === "false") {
    logger.info("Automatic paper trade monitoring is disabled by configuration.");
    return;
  }
  const configured = Number(process.env["PAPER_TRADE_MONITOR_INTERVAL_MS"] ?? 15_000);
  const intervalMs = Number.isFinite(configured)
    ? Math.max(5_000, Math.min(configured, 60_000))
    : 15_000;
  const baseUrl = `http://127.0.0.1:${port}`;
  const timer = setInterval(() => void monitorOpenPaperTrades(baseUrl), intervalMs);
  timer.unref();
  setTimeout(() => void monitorOpenPaperTrades(baseUrl), 5_000).unref();
  logger.info({
    intervalMs,
    mode: "paper_position_management_only",
    opensNewPositions: false,
    liveExecutionEnabled: false,
  }, "Automatic adaptive paper trade monitoring started");
}
