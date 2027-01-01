/**
 * Professional strategy research catalogue for CMB.
 *
 * This registry is an inventory and implementation roadmap, NOT a set of
 * executable signals. Strategies remain research-only until they have
 * deterministic rules, data requirements, unit tests and out-of-sample
 * evidence. Execution algorithms are classified separately from alpha signals.
 */
export type StrategyFamily =
  | "trend"
  | "momentum"
  | "mean_reversion"
  | "breakout_volatility"
  | "order_flow_liquidity"
  | "statistical_relative_value"
  | "execution"
  | "price_action"
  | "macro_carry";

export type StrategyRole = "signal" | "execution" | "context" | "risk";

export type StrategyDefinition = {
  id: string;
  name: string;
  family: StrategyFamily;
  role: StrategyRole;
  status: "research_only";
  description: string;
  requiredData: readonly string[];
  riskNotes: readonly string[];
};

const commonCandles = ["closed_ohlcv_candles"] as const;
const orderBook = ["live_order_book", "trades_or_aggtrades"] as const;

function define(
  id: string,
  name: string,
  family: StrategyFamily,
  role: StrategyRole,
  description: string,
  requiredData: readonly string[] = commonCandles,
  riskNotes: readonly string[] = [],
): StrategyDefinition {
  return { id, name, family, role, status: "research_only", description, requiredData, riskNotes };
}

export const PROFESSIONAL_STRATEGY_CATALOG: readonly StrategyDefinition[] = [
  define("ema_trend", "Moving-average trend following", "trend", "signal", "Trade sustained direction using moving-average structure."),
  define("ema_crossover", "EMA crossover", "trend", "signal", "Detect short/long moving-average regime changes."),
  define("donchian_breakout", "Donchian channel breakout", "trend", "signal", "Trade breaks of prior channel extremes."),
  define("time_series_momentum", "Time-series momentum", "trend", "signal", "Follow an instrument's own trailing return direction."),
  define("multi_timeframe_trend", "Multi-timeframe trend following", "trend", "signal", "Require agreement across higher and lower timeframes."),
  define("adx_trend_strength", "ADX trend-strength", "trend", "context", "Estimate whether directional movement is sufficiently strong."),
  define("supertrend", "Supertrend", "trend", "signal", "Use an ATR-adjusted trend boundary."),
  define("trailing_stop_trend", "Trailing-stop trend capture", "trend", "execution", "Manage exits to retain a portion of an extended trend.", commonCandles, ["Trailing stops can slip or gap."]),
  define("rsi_momentum", "RSI momentum", "momentum", "signal", "Measure directional momentum using RSI."),
  define("macd_momentum", "MACD momentum", "momentum", "signal", "Measure momentum and signal-line changes."),
  define("rate_of_change", "Rate-of-change momentum", "momentum", "signal", "Measure percentage price acceleration."),
  define("relative_strength_rank", "Relative-strength ranking", "momentum", "signal", "Rank eligible contracts by relative performance."),
  define("volume_momentum", "Volume-confirmed momentum", "momentum", "signal", "Require participation to confirm price momentum."),
  define("pullback_continuation", "Momentum pullback continuation", "momentum", "signal", "Seek continuation after a controlled retracement."),
  define("momentum_divergence", "Momentum divergence", "momentum", "signal", "Detect price/oscillator disagreement."),
  define("cross_sectional_momentum", "Cross-sectional momentum", "momentum", "signal", "Compare trailing returns across a contract universe."),
  define("bollinger_reversion", "Bollinger Band reversal", "mean_reversion", "signal", "Test reversals after statistical band extensions."),
  define("vwap_reversion", "VWAP reversion", "mean_reversion", "signal", "Test reversion toward volume-weighted average price."),
  define("rsi_extremes", "RSI overbought/oversold reversal", "mean_reversion", "signal", "Test reversals from extreme RSI readings."),
  define("standard_deviation_reversion", "Standard-deviation deviation", "mean_reversion", "signal", "Measure and test price displacement from a reference mean."),
  define("keltner_reversion", "Keltner Channel reversal", "mean_reversion", "signal", "Test reversion after volatility-channel extensions."),
  define("range_reversal", "Range-bound support/resistance reversal", "mean_reversion", "signal", "Trade validated range extremes."),
  define("statistical_mean_reversion", "Statistical mean reversion", "mean_reversion", "signal", "Model deviations from a statistically estimated mean."),
  define("liquidity_sweep_reversal", "Liquidity-sweep reversal", "mean_reversion", "signal", "Test reversal after a sweep and reclaim of a prior extreme.", orderBook, ["A sweep is not proof of manipulation or reversal."]),
  define("support_resistance_breakout", "Support/resistance breakout", "breakout_volatility", "signal", "Trade confirmed breaks of mapped levels."),
  define("opening_range_breakout", "Opening-range breakout", "breakout_volatility", "signal", "Trade breaks of a defined session opening range."),
  define("donchian_range_breakout", "Donchian breakout", "breakout_volatility", "signal", "Trade breaks of rolling highs and lows."),
  define("bollinger_squeeze", "Bollinger Band squeeze", "breakout_volatility", "signal", "Detect volatility compression before expansion."),
  define("atr_breakout", "ATR volatility breakout", "breakout_volatility", "signal", "Require movement beyond an ATR-scaled threshold."),
  define("consolidation_breakout", "Consolidation breakout", "breakout_volatility", "signal", "Detect breaks from measured consolidation zones."),
  define("volume_expansion_breakout", "Volume expansion breakout", "breakout_volatility", "signal", "Require abnormal volume during a breakout."),
  define("failed_breakout", "Failed-breakout reversal", "breakout_volatility", "signal", "Detect failed acceptance beyond a breakout level."),
  define("volatility_expansion", "Volatility expansion/contraction", "breakout_volatility", "context", "Classify volatility state and transitions."),
  define("orderbook_imbalance", "Order-book imbalance", "order_flow_liquidity", "signal", "Compare bid and ask depth near the mid price.", orderBook),
  define("bid_ask_delta", "Bid/ask volume delta", "order_flow_liquidity", "signal", "Measure aggressive buyer versus seller volume.", ["aggtrades"]),
  define("cumulative_volume_delta", "Cumulative Volume Delta", "order_flow_liquidity", "context", "Accumulate signed aggressive trade volume.", ["aggtrades"]),
  define("absorption", "Absorption detection", "order_flow_liquidity", "signal", "Look for aggressive flow failing to move price.", orderBook),
  define("liquidity_wall", "Liquidity-wall detection", "order_flow_liquidity", "context", "Identify unusually large displayed depth.", orderBook, ["Displayed orders can be cancelled."]),
  define("large_order_flow", "Large-order execution analysis", "order_flow_liquidity", "context", "Track large prints and their price impact.", ["aggtrades"]),
  define("stop_hunt_sweep", "Stop-hunt/liquidity-sweep detection", "order_flow_liquidity", "signal", "Detect fast level sweeps and subsequent acceptance/rejection.", orderBook),
  define("spoofing_risk", "Order-book spoofing-risk detection", "order_flow_liquidity", "risk", "Flag unstable displayed liquidity and rapid cancellations.", ["order_book_updates"], ["Detection is probabilistic; do not label intent as fact."]),
  define("footprint_analysis", "Footprint-chart analysis", "order_flow_liquidity", "context", "Aggregate executed volume by price and aggressor side.", ["aggtrades"]),
  define("market_depth_imbalance", "Market-depth imbalance", "order_flow_liquidity", "context", "Compare depth across multiple book levels.", orderBook),
  define("aggressive_flow_pressure", "Aggressive buyer/seller pressure", "order_flow_liquidity", "signal", "Measure taker-side flow pressure.", ["aggtrades"]),
  define("pairs_trading", "Pairs trading", "statistical_relative_value", "signal", "Trade relative spread deviations between paired contracts."),
  define("cointegration", "Cointegration trading", "statistical_relative_value", "signal", "Test stable long-run relationships before spread trading."),
  define("spread_stat_arb", "Statistical spread trading", "statistical_relative_value", "signal", "Trade standardized spread deviations."),
  define("relative_value", "Relative-value trading", "statistical_relative_value", "signal", "Compare related instruments on normalized valuation."),
  define("correlation_divergence", "Correlation divergence", "statistical_relative_value", "context", "Detect unusual divergence in historically related returns."),
  define("cross_exchange_arb", "Cross-exchange price arbitrage", "statistical_relative_value", "signal", "Compare executable prices across venues.", ["multi_exchange_quotes", "fees", "withdrawal_and_transfer_constraints"], ["Not eligible for the Binance-only first release."]),
  define("funding_arbitrage", "Funding-rate arbitrage", "statistical_relative_value", "signal", "Evaluate hedged funding capture.", ["funding_rates", "spot_and_perpetual_prices"], ["Funding can change and hedges can diverge."]),
  define("basis_trading", "Spot/perpetual basis trading", "statistical_relative_value", "signal", "Evaluate basis convergence and carry.", ["spot_and_perpetual_prices", "funding_rates"]),
  define("funding_carry", "Perpetual-futures funding carry", "statistical_relative_value", "signal", "Evaluate funding-adjusted directional or hedged carry.", ["funding_rates", "mark_prices"]),
  define("market_neutral_basket", "Market-neutral long/short baskets", "statistical_relative_value", "signal", "Construct hedged baskets using measured exposures."),
  define("market_making", "Market making", "execution", "execution", "Quote both sides while managing inventory and adverse selection.", orderBook, ["Requires dedicated inventory, queue and adverse-selection controls."]),
  define("passive_limit", "Passive limit-order execution", "execution", "execution", "Seek maker fills subject to price and timeout constraints.", orderBook, ["Non-fill and adverse-selection risk."]),
  define("vwap_execution", "VWAP execution", "execution", "execution", "Schedule execution to track volume-weighted market volume.", ["intraday_volume_profile", "live_quotes"]),
  define("twap_execution", "TWAP execution", "execution", "execution", "Schedule execution evenly over a defined interval.", ["live_quotes"]),
  define("iceberg_execution", "Iceberg-order execution", "execution", "execution", "Split displayed size into smaller child orders.", ["exchange_order_capabilities"], ["Exchange support and order-state reconciliation required."]),
  define("queue_position", "Queue-position optimisation", "execution", "execution", "Estimate passive order queue priority.", orderBook, ["Public depth does not reveal exact queue position."]),
  define("spread_capture", "Spread capture", "execution", "execution", "Seek spread capture while controlling inventory risk.", orderBook),
  define("microstructure", "Short-term microstructure trading", "execution", "signal", "Model very short-horizon price formation.", ["trades", "order_book_updates"], ["Latency and data quality are critical."]),
  define("slippage_aware_execution", "Slippage-aware execution", "execution", "execution", "Choose order style using expected market impact.", ["order_book_updates", "trades", "historical_fill_costs"]),
  define("market_structure", "Market structure (HH/HL/LH/LL)", "price_action", "context", "Classify swing structure and directional transitions."),
  define("break_of_structure", "Break of Structure", "price_action", "signal", "Detect confirmed breaks of swing structure."),
  define("change_of_character", "Change of Character", "price_action", "signal", "Detect potential early structure transitions."),
  define("supply_demand", "Supply and demand zones", "price_action", "context", "Map zones of prior directional imbalance."),
  define("order_blocks", "Order blocks", "price_action", "context", "Identify candidate origin zones for displacement."),
  define("fair_value_gaps", "Fair Value Gaps", "price_action", "context", "Detect three-candle price inefficiencies."),
  define("fibonacci_levels", "Fibonacci retracement/extension", "price_action", "context", "Map proportional retracement and extension levels."),
  define("elliott_wave", "Elliott Wave analysis", "price_action", "context", "Explore wave-count scenarios with explicit ambiguity."),
  define("chart_patterns", "Chart-pattern recognition", "price_action", "context", "Detect measured classical chart formations."),
  define("support_resistance", "Support and resistance", "price_action", "context", "Map repeated reaction levels."),
  define("candlestick_patterns", "Candlestick reversal patterns", "price_action", "signal", "Detect defined candle formations with context filters."),
  define("wyckoff", "Wyckoff accumulation/distribution", "price_action", "context", "Classify candidate accumulation and distribution phases."),
  define("funding_regime", "Funding-rate carry", "macro_carry", "context", "Classify funding conditions and their directional pressure.", ["funding_rates"]),
  define("basis_term_structure", "Futures basis and term structure", "macro_carry", "context", "Measure futures premium/discount across maturities.", ["futures_curve", "spot_prices"]),
  define("volatility_regime", "Volatility-regime trading", "macro_carry", "risk", "Classify volatility and constrain eligible strategies."),
  define("economic_event", "Economic-event reaction", "macro_carry", "context", "Annotate scheduled macro events and event windows.", ["economic_calendar"], ["External calendar feed required; event reactions are not deterministic."]),
  define("news_driven", "News-driven trading", "macro_carry", "context", "Classify verified news and potential market impact.", ["timestamped_news_feed"], ["News latency, source reliability and false headlines."]),
  define("risk_on_off", "Risk-on/risk-off analysis", "macro_carry", "context", "Estimate broad risk appetite from cross-asset proxies.", ["cross_asset_market_data"]),
  define("cross_asset_correlation", "Cross-asset correlation analysis", "macro_carry", "context", "Monitor changing relationships between crypto and macro proxies.", ["cross_asset_market_data"]),
  define("seasonality", "Seasonal patterns", "macro_carry", "context", "Test recurring calendar effects without assuming persistence."),
  define("positioning_sentiment", "Positioning and sentiment analysis", "macro_carry", "context", "Use available positioning and sentiment measures.", ["open_interest", "long_short_ratios", "sentiment_feed"]),
] as const;

export function getProfessionalStrategyCatalog(): readonly StrategyDefinition[] {
  return PROFESSIONAL_STRATEGY_CATALOG;
}

export function getProfessionalStrategyCatalogSummary() {
  const byFamily = Object.fromEntries(
    [...new Set(PROFESSIONAL_STRATEGY_CATALOG.map((strategy) => strategy.family))]
      .map((family) => [family, PROFESSIONAL_STRATEGY_CATALOG.filter((strategy) => strategy.family === family).length]),
  ) as Record<StrategyFamily, number>;
  return {
    total: PROFESSIONAL_STRATEGY_CATALOG.length,
    executable: 0,
    researchOnly: PROFESSIONAL_STRATEGY_CATALOG.length,
    byFamily,
  };
}
