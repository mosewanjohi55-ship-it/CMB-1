import { createRequire } from "node:module";

// Resolve pg from the workspace database package, which owns this dependency.
const require = createRequire(new URL("../../../lib/db/package.json", import.meta.url));
const { Client } = require("pg") as typeof import("pg");
import { calculateTradeCosts } from "../src/lib/futures-calculations.ts";

const tradeId = "42ab64c4-a76a-438c-a202-e20d886d0168";
const expected = {
  symbol: "BTCUSDT",
  side: "short",
  status: "closed",
  entryPrice: 49132.4,
  exitPrice: 49132.4,
  quantity: 0.009667754882725043,
  netPnl: -0.607509687100011,
};

// Binance USDⓈ-M aggregate trade 3665176098 printed 12 ms before the
// persisted close timestamp (21:39:53.076 UTC). Use the nearest preceding
// exchange trade rather than a minute-candle close or a user estimate.
const correctedExitPrice = 47778.4;
const verifiedPriceEvidence = {
  source: "Binance USDⓈ-M /fapi/v1/aggTrades",
  aggregateTradeId: 3665176098,
  exchangeTradeTime: "2027-01-01T21:39:53.064Z",
  persistedCloseTime: "2027-01-01T21:39:53.076Z",
  differenceMs: -12,
  price: correctedExitPrice,
  buyerWasMaker: true,
};
const apply = process.env.APPLY_HISTORICAL_BTC_RECONCILIATION === "true";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10000,
});

const closeEnough = (a: number | string | null, b: number, tolerance = 1e-8) =>
  a != null && Math.abs(Number(a) - b) <= tolerance;

try {
  await client.connect();
  await client.query("BEGIN");

  const result = await client.query(
    `SELECT id, symbol, side, status, entry_price, exit_price, quantity,
            net_pnl, fee_bps, slippage_bps, funding_bps_per_8h,
            opened_at, closed_at
       FROM paper_trades
      WHERE id = $1
      FOR UPDATE`,
    [tradeId],
  );
  if (result.rowCount !== 1) throw new Error("Expected exactly one BTC trade row; refusing to continue.");
  const trade = result.rows[0];

  for (const key of ["symbol", "side", "status"] as const) {
    if (trade[key] !== expected[key]) throw new Error(`Trade guard failed for ${key}: found ${trade[key]}.`);
  }
  for (const key of ["entry_price", "exit_price", "quantity", "net_pnl"] as const) {
    if (!closeEnough(trade[key], expected[
      key === "entry_price" ? "entryPrice" :
      key === "exit_price" ? "exitPrice" :
      key === "quantity" ? "quantity" : "netPnl"
    ])) throw new Error(`Trade guard failed for ${key}: found ${trade[key]}.`);
  }
  if (!trade.closed_at || !trade.opened_at) throw new Error("Trade timestamps are missing; refusing to infer them.");
  if (new Date(trade.closed_at).toISOString() !== verifiedPriceEvidence.persistedCloseTime) {
    throw new Error("Persisted close timestamp differs from the timestamp used to verify Binance price.");
  }

  const costs = calculateTradeCosts({
    side: "short",
    entryPrice: Number(trade.entry_price),
    exitPrice: correctedExitPrice,
    quantity: Number(trade.quantity),
    entryTime: new Date(trade.opened_at).getTime(),
    exitTime: new Date(trade.closed_at).getTime(),
    feeBps: Number(trade.fee_bps),
    slippageBps: Number(trade.slippage_bps),
    fundingBpsPer8h: Number(trade.funding_bps_per_8h),
  });

  console.log("===== HISTORICAL BTC PAPER TRADE RECONCILIATION =====");
  console.log(JSON.stringify({
    mode: apply ? "APPLY" : "DRY RUN",
    tradeId,
    side: trade.side,
    entryPrice: Number(trade.entry_price),
    correctedExitPrice,
    verifiedPriceEvidence,
    quantity: Number(trade.quantity),
    closedAt: new Date(trade.closed_at).toISOString(),
    previous: {
      exitPrice: Number(trade.exit_price),
      grossPnl: null,
      fees: null,
      slippage: null,
      funding: null,
      netPnl: Number(trade.net_pnl),
    },
    recalculated: costs,
    fundingNote: "Funding follows the current completed-8-hour-interval model; this trade's recorded holding duration is under 8 hours, so recalculated funding is zero.",
  }, null, 2));

  if (!apply) {
    await client.query("ROLLBACK");
    console.log("DRY RUN ONLY: no database rows were changed. Re-run with APPLY_HISTORICAL_BTC_RECONCILIATION=true to commit this one guarded trade correction.");
  } else {
    const updated = await client.query(
      `UPDATE paper_trades
          SET exit_price = $2,
              gross_pnl = $3,
              fees = $4,
              slippage = $5,
              funding = $6,
              net_pnl = $7
        WHERE id = $1
          AND status = 'closed'
          AND exit_price = $8
          AND net_pnl = $9
      RETURNING id, exit_price, gross_pnl, fees, slippage, funding, net_pnl, closed_at`,
      [tradeId, correctedExitPrice, costs.grossPnl, costs.fees, costs.slippage,
       costs.funding, costs.netPnl, expected.exitPrice, expected.netPnl],
    );
    if (updated.rowCount !== 1) throw new Error("Conditional update did not affect exactly one row; rolling back.");
    await client.query("COMMIT");
    console.log("COMMITTED: exactly one historical BTC paper-trade row was corrected.");
    console.log("Wallet balance and PnL calendar are derived from closed trade rows; they will recalculate from this corrected net PnL.");
    console.log(JSON.stringify(updated.rows[0], null, 2));
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  console.error("RECONCILIATION FAILED; transaction rolled back:", error);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
