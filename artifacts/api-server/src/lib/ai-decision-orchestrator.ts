import type { AiSignal } from "./ai-signal-engine.ts";
import { isOrderBookConfirmedSignal } from "./ai-signal-engine.ts";
import type { OrderBookIntelligence } from "./binance-order-book.ts";
import type { BlackSwanStatus } from "./black-swan-protocol.ts";
import type { MarketRegime } from "./market-regime-engine.ts";

export type DecisionAction = "long" | "short" | "abstain";
export type DecisionGate = {
  name: "signal" | "market_regime" | "order_book" | "black_swan" | "data_freshness";
  passed: boolean;
  reason: string;
};

export type AiDecision = {
  symbol: string;
  action: DecisionAction;
  confidenceScore: number | null;
  confidenceMeaning: "six_check_technical_score_not_win_probability";
  marketRegime: MarketRegime;
  strategyIds: string[];
  entryPrice: number | null;
  stopPrice: number | null;
  targetPrice: number | null;
  targetRR: number | null;
  evidence: string[];
  rejectionReasons: string[];
  gates: DecisionGate[];
  evaluatedAt: string;
  executionEnabled: false;
};

/** One deterministic decision contract shared by scanner, research and future execution adapters. */
export function orchestrateAiDecision(input: {
  symbol: string;
  signal: AiSignal | null;
  orderBook: OrderBookIntelligence | null;
  blackSwan: BlackSwanStatus;
  now?: number;
  maxSignalAgeMs?: number;
}): AiDecision {
  const now = input.now ?? Date.now();
  const signal = input.signal;
  const maxSignalAgeMs = input.maxSignalAgeMs ?? 20 * 60 * 1000;
  const evaluatedAt = signal?.evaluatedAt ?? new Date(now).toISOString();
  const signalAge = Date.parse(evaluatedAt);
  const signalFresh = Number.isFinite(signalAge) && signalAge <= now && now - signalAge <= maxSignalAgeMs;
  const regime: MarketRegime = signal?.marketRegime ?? "insufficient_data";
  const regimePass = regime === "bull_trend" || regime === "bear_trend";
  const book = input.orderBook;
  const bookFresh = Boolean(book && Number.isFinite(Date.parse(book.observedAt)) &&
    Date.parse(book.observedAt) <= now && now - Date.parse(book.observedAt) <= 15_000);
  const bookPass = Boolean(signal && bookFresh && isOrderBookConfirmedSignal(signal, book));
  const gates: DecisionGate[] = [
    { name: "signal", passed: signal !== null, reason: signal ? "A directional six-check technical signal was produced." : "No directional signal; technical evidence is insufficient or conflicting." },
    { name: "market_regime", passed: regimePass, reason: signal ? regimePass ? `Directional regime confirmed: ${regime}.` : `Regime ${regime} does not authorize a directional entry.` : "No valid signal regime available." },
    { name: "data_freshness", passed: signal !== null && signalFresh, reason: signalFresh ? "Signal is based on a recently closed candle." : "Signal timestamp is stale, future-dated, or unavailable." },
    { name: "order_book", passed: bookPass, reason: !bookFresh ? "Fresh order-book snapshot unavailable; entry rejected." : bookPass ? "Order-book pressure agrees with signal and spread is within 10 bps." : "Order-book pressure conflicts with signal or spread exceeds 10 bps." },
    { name: "black_swan", passed: input.blackSwan.mode === "NORMAL" && input.blackSwan.allowNewEntries, reason: input.blackSwan.allowNewEntries ? "Black Swan protection permits new entries." : input.blackSwan.reason },
  ];
  const rejectionReasons = gates.filter(gate => !gate.passed).map(gate => gate.reason);
  const accepted = rejectionReasons.length === 0 && signal !== null;
  return {
    symbol: input.symbol,
    action: accepted ? signal.side : "abstain",
    confidenceScore: signal?.confidence ?? null,
    confidenceMeaning: "six_check_technical_score_not_win_probability",
    marketRegime: regime,
    strategyIds: signal?.selectedStrategyIds ?? [],
    entryPrice: accepted ? signal.entryPrice : null,
    stopPrice: accepted ? signal.stopPrice : null,
    targetPrice: accepted ? signal.targetPrice : null,
    targetRR: accepted ? signal.targetRR : null,
    evidence: signal?.reasons ?? [],
    rejectionReasons,
    gates,
    evaluatedAt: new Date(now).toISOString(),
    executionEnabled: false,
  };
}


/** Only a fully-confirmed 6/6 technical score may enter the private AI awaiting-entry queue. */
export const MIN_AI_AWAITING_ENTRY_CONFIDENCE = 100;

export function isHighestConfidenceAwaitingEntry(decision: AiDecision): boolean {
  return decision.action !== "abstain" &&
    decision.confidenceScore != null &&
    decision.confidenceScore >= MIN_AI_AWAITING_ENTRY_CONFIDENCE &&
    decision.gates.every(gate => gate.passed);
}
