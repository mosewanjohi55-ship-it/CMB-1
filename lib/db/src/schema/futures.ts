import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const futuresSettingsTable = pgTable("futures_settings", {
  id: text("id").primaryKey().default("default"),
  initialBalance: doublePrecision("initial_balance").notNull().default(100),
  targetRR: doublePrecision("target_rr").notNull().default(3),
  leverage: integer("leverage").notNull().default(5),
  riskPerTrade: doublePrecision("risk_per_trade").notNull().default(5),
  maxAggregateOpenRiskPercent: doublePrecision("max_aggregate_open_risk_percent")
    .notNull()
    .default(10),
  dailyLossCap: doublePrecision("daily_loss_cap").notNull().default(10),
  maxTradesPerDay: integer("max_trades_per_day").notNull().default(3),
  feeBps: doublePrecision("fee_bps").notNull().default(4),
  slippageBps: doublePrecision("slippage_bps").notNull().default(2),
  fundingBpsPer8h: doublePrecision("funding_bps_per_8h").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const backtestRunsTable = pgTable(
  "backtest_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    symbol: text("symbol").notNull(),
    dataSource: text("data_source").notNull(),
    startTime: timestamp("start_time", { withTimezone: true }).notNull(),
    endTime: timestamp("end_time", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    configuration: jsonb("configuration").notNull().$type<Record<string, unknown>>(),
    metrics: jsonb("metrics").notNull().$type<Record<string, unknown>>(),
    equityCurve: jsonb("equity_curve")
      .notNull()
      .$type<Array<{ time: string; equity: number }>>(),
    dailyPnl: jsonb("daily_pnl")
      .notNull()
      .$type<Array<{ date: string; netPnl: number; tradeCount: number }>>(),
  },
  (table) => [index("backtest_runs_created_at_idx").on(table.createdAt)],
);

export const backtestTradesTable = pgTable(
  "backtest_trades",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => backtestRunsTable.id, { onDelete: "cascade" }),
    side: text("side").notNull(),
    entryTime: timestamp("entry_time", { withTimezone: true }).notNull(),
    exitTime: timestamp("exit_time", { withTimezone: true }).notNull(),
    entryPrice: doublePrecision("entry_price").notNull(),
    stopPrice: doublePrecision("stop_price").notNull(),
    targetPrice: doublePrecision("target_price").notNull(),
    targetRR: doublePrecision("target_rr"),
    exitPrice: doublePrecision("exit_price").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    leverage: integer("leverage").notNull(),
    marginRequired: doublePrecision("margin_required").notNull(),
    plannedRiskDollars: doublePrecision("planned_risk_dollars").notNull(),
    grossPnl: doublePrecision("gross_pnl").notNull(),
    fees: doublePrecision("fees").notNull(),
    slippage: doublePrecision("slippage").notNull(),
    funding: doublePrecision("funding").notNull(),
    netPnl: doublePrecision("net_pnl").notNull(),
    exitReason: text("exit_reason").notNull(),
    managementMode: text("management_mode").notNull().default("fixed_target"),
    continuationScore: doublePrecision("continuation_score").notNull().default(0),
  },
  (table) => [
    index("backtest_trades_run_id_idx").on(table.runId),
    index("backtest_trades_exit_time_idx").on(table.exitTime),
  ],
);

export const paperTradesTable = pgTable(
  "paper_trades",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    symbol: text("symbol").notNull(),
    side: text("side").notNull(),
    status: text("status").notNull().default("open"),
    entryPrice: doublePrecision("entry_price").notNull(),
    stopPrice: doublePrecision("stop_price").notNull(),
    targetPrice: doublePrecision("target_price").notNull(),
    targetRR: doublePrecision("target_rr").notNull().default(3),
    initialStopPrice: doublePrecision("initial_stop_price"),
    managementMode: text("management_mode").notNull().default("fixed_target"),
    continuationScore: doublePrecision("continuation_score").notNull().default(0),
    managementReason: text("management_reason"),
    managementEvidence: jsonb("management_evidence").notNull().$type<string[]>().default([]),
    breakEvenActivatedAt: timestamp("break_even_activated_at", { withTimezone: true }),
    lastManagedAt: timestamp("last_managed_at", { withTimezone: true }),
    exitPrice: doublePrecision("exit_price"),
    leverage: integer("leverage").notNull(),
    riskDollars: doublePrecision("risk_dollars").notNull(),
    quantity: doublePrecision("quantity").notNull(),
    marginRequired: doublePrecision("margin_required").notNull(),
    grossPnl: doublePrecision("gross_pnl"),
    fees: doublePrecision("fees").notNull().default(0),
    slippage: doublePrecision("slippage").notNull().default(0),
    funding: doublePrecision("funding").notNull().default(0),
    netPnl: doublePrecision("net_pnl"),
    feeBps: doublePrecision("fee_bps").notNull(),
    slippageBps: doublePrecision("slippage_bps").notNull(),
    fundingBpsPer8h: doublePrecision("funding_bps_per_8h").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (table) => [
    index("paper_trades_status_opened_at_idx").on(table.status, table.openedAt),
    index("paper_trades_closed_at_idx").on(table.closedAt),
  ],
);

export const paperTradeManagementEventsTable = pgTable(
  "paper_trade_management_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tradeId: uuid("trade_id").notNull().references(() => paperTradesTable.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    managementMode: text("management_mode").notNull(),
    continuationScore: doublePrecision("continuation_score").notNull(),
    markPrice: doublePrecision("mark_price").notNull(),
    previousStopPrice: doublePrecision("previous_stop_price").notNull(),
    newStopPrice: doublePrecision("new_stop_price").notNull(),
    reason: text("reason").notNull(),
    evidence: jsonb("evidence").notNull().$type<string[]>().default([]),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("paper_trade_management_events_trade_time_idx").on(table.tradeId, table.occurredAt),
  ],
);

export type FuturesSettings = typeof futuresSettingsTable.$inferSelect;
export type BacktestRun = typeof backtestRunsTable.$inferSelect;
export type BacktestTrade = typeof backtestTradesTable.$inferSelect;
export type PaperTrade = typeof paperTradesTable.$inferSelect;

/**
 * Durable journal for Binance USD-M Demo execution. A pending row is written
 * before contacting Binance so a restart can reconcile rather than duplicate.
 */
export const binanceDemoExecutionOrdersTable = pgTable(
  "binance_demo_execution_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    idempotencyKey: text("idempotency_key").notNull(),
    clientOrderId: text("client_order_id").notNull(),
    symbol: text("symbol").notNull(),
    side: text("side").notNull(),
    status: text("status").notNull().default("pending"),
    requestedQuantity: doublePrecision("requested_quantity").notNull(),
    referencePrice: doublePrecision("reference_price").notNull(),
    leverage: integer("leverage").notNull(),
    stopPrice: doublePrecision("stop_price").notNull(),
    takeProfitPrice: doublePrecision("take_profit_price").notNull(),
    executedQuantity: doublePrecision("executed_quantity"),
    averageEntryPrice: doublePrecision("average_entry_price"),
    entryOrderId: text("entry_order_id"),
    stopAlgoId: text("stop_algo_id"),
    takeProfitAlgoId: text("take_profit_algo_id"),
    exchangePayload: jsonb("exchange_payload").$type<Record<string, unknown>>(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("binance_demo_execution_orders_idempotency_key_uidx").on(table.idempotencyKey),
    index("binance_demo_execution_orders_status_created_idx").on(table.status, table.createdAt),
    index("binance_demo_execution_orders_symbol_created_idx").on(table.symbol, table.createdAt),
  ],
);

export type BinanceDemoExecutionOrder = typeof binanceDemoExecutionOrdersTable.$inferSelect;
