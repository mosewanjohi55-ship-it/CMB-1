import { createHmac, randomUUID } from "node:crypto";

const DEMO_REST_BASE_URL = "https://demo-fapi.binance.com";
const RECV_WINDOW_MS = 5_000;

type FetchLike = typeof fetch;
type BinanceRecord = Record<string, unknown>;

export type DemoSymbolRules = {
  symbol: string;
  status: string;
  quantityStep: number;
  minQuantity: number;
  maxQuantity: number;
  tickSize: number;
  minNotional: number;
};

export type ProtectedMarketOrderInput = {
  symbol: string;
  side: "long" | "short";
  quantity: number;
  referencePrice: number;
  leverage: number;
  stopPrice: number;
  takeProfitPrice: number;
  clientOrderId?: string;
};

export type ProtectedMarketOrderResult = {
  symbol: string;
  side: "long" | "short";
  entryOrder: BinanceRecord;
  stopOrder: BinanceRecord;
  takeProfitOrder: BinanceRecord;
  executedQuantity: number;
  averageEntryPrice: number;
};

function asRecord(value: unknown, message: string): BinanceRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(message);
  }
  return value as BinanceRecord;
}

function positiveNumber(value: unknown, label: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Binance returned an invalid ${label}.`);
  }
  return parsed;
}

function decimalPlaces(value: number): number {
  const text = value.toString().toLowerCase();
  if (text.includes("e-")) return Number(text.split("e-")[1]);
  return text.split(".")[1]?.length ?? 0;
}

export function roundDownToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(step) || step <= 0) {
    throw new Error("Quantity and step must be positive finite numbers.");
  }
  const precision = Math.min(12, Math.max(decimalPlaces(value), decimalPlaces(step)));
  const scale = 10 ** precision;
  return Math.floor((value * scale + 1e-8) / (step * scale)) * step;
}

export function normalizeDemoOrderParameters(
  rules: DemoSymbolRules,
  input: Pick<ProtectedMarketOrderInput, "side" | "quantity" | "stopPrice" | "takeProfitPrice">,
): { quantity: string; stopPrice: string; takeProfitPrice: string } {
  if (rules.status !== "TRADING") throw new Error("Symbol is not trading on Binance Demo.");
  const quantity = roundDownToStep(input.quantity, rules.quantityStep);
  if (quantity < rules.minQuantity || quantity > rules.maxQuantity) {
    throw new Error("Order quantity is outside Binance symbol limits.");
  }
  if (quantity * Math.min(input.stopPrice, input.takeProfitPrice) < 0) {
    throw new Error("Invalid order notional.");
  }
  const stopPrice = input.side === "long"
    ? Math.ceil(input.stopPrice / rules.tickSize - 1e-10) * rules.tickSize
    : Math.floor(input.stopPrice / rules.tickSize + 1e-10) * rules.tickSize;
  const takeProfitPrice = input.side === "long"
    ? Math.floor(input.takeProfitPrice / rules.tickSize + 1e-10) * rules.tickSize
    : Math.ceil(input.takeProfitPrice / rules.tickSize - 1e-10) * rules.tickSize;
  if (stopPrice <= 0 || takeProfitPrice <= 0 ||
      (input.side === "long" && stopPrice >= takeProfitPrice) ||
      (input.side === "short" && stopPrice <= takeProfitPrice)) {
    throw new Error("Stop-loss and take-profit prices are invalid for the trade direction.");
  }
  const pricePrecision = Math.min(12, decimalPlaces(rules.tickSize));
  const quantityPrecision = Math.min(12, decimalPlaces(rules.quantityStep));
  return {
    quantity: quantity.toFixed(quantityPrecision),
    stopPrice: stopPrice.toFixed(pricePrecision),
    takeProfitPrice: takeProfitPrice.toFixed(pricePrecision),
  };
}

export function signBinanceDemoQuery(params: URLSearchParams, secretKey: string): string {
  return createHmac("sha256", secretKey).update(params.toString()).digest("hex");
}

export class BinanceDemoFuturesClient {
  private readonly apiKey: string;
  private readonly secretKey: string;
  private readonly enabled: boolean;
  private readonly fetchImpl: FetchLike;

  constructor(options: {
    apiKey?: string;
    secretKey?: string;
    enabled?: boolean;
    fetchImpl?: FetchLike;
  } = {}) {
    this.apiKey = options.apiKey ?? process.env["BINANCE_DEMO_API_KEY"] ?? "";
    this.secretKey = options.secretKey ?? process.env["BINANCE_DEMO_API_SECRET"] ?? "";
    this.enabled = options.enabled ?? process.env["BINANCE_DEMO_TRADING_ENABLED"] === "true";
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (!this.apiKey || !this.secretKey) {
      throw new Error("Binance Demo API credentials are not configured.");
    }
  }

  private async request(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: Record<string, string | number | boolean> = {},
    signed = true,
  ): Promise<unknown> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) query.set(key, String(value));
    if (signed) {
      query.set("timestamp", String(Date.now()));
      query.set("recvWindow", String(RECV_WINDOW_MS));
      query.set("signature", signBinanceDemoQuery(query, this.secretKey));
    }

    const url = new URL(path, DEMO_REST_BASE_URL);
    const init: RequestInit = {
      method,
      headers: { accept: "application/json", "X-MBX-APIKEY": this.apiKey },
      signal: AbortSignal.timeout(12_000),
    };
    if (method === "GET" || method === "DELETE") {
      url.search = query.toString();
    } else {
      init.headers = { ...init.headers, "content-type": "application/x-www-form-urlencoded" };
      init.body = query.toString();
    }

    const response = await this.fetchImpl(url, init);
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const row = payload && typeof payload === "object" ? payload as BinanceRecord : {};
      throw new Error(`Binance Demo ${method} ${path} failed (HTTP ${response.status}): ${String(row.msg ?? "unknown error")}`);
    }
    return payload;
  }

  async getAccount(): Promise<BinanceRecord> {
    return asRecord(await this.request("GET", "/fapi/v2/account"), "Invalid Binance Demo account response.");
  }

  async getPositionMode(): Promise<boolean> {
    const payload = asRecord(
      await this.request("GET", "/fapi/v1/positionSide/dual"),
      "Invalid Binance Demo position-mode response.",
    );
    if (typeof payload.dualSidePosition !== "boolean") {
      throw new Error("Binance Demo did not return the account position mode.");
    }
    return payload.dualSidePosition;
  }

  async getSymbolRules(symbol: string): Promise<DemoSymbolRules> {
    if (!/^[A-Z0-9]{4,20}$/.test(symbol)) throw new Error("Invalid Binance futures symbol.");
    const payload = asRecord(
      await this.request("GET", "/fapi/v1/exchangeInfo", {}, false),
      "Invalid Binance Demo exchange-info response.",
    );
    if (!Array.isArray(payload.symbols)) throw new Error("Binance Demo exchange-info has no symbols.");
    const row = payload.symbols.map((item) => asRecord(item, "Invalid symbol rule."))
      .find((item) => item.symbol === symbol);
    if (!row || !Array.isArray(row.filters)) throw new Error(`Symbol ${symbol} is unavailable on Binance Demo.`);
    const filters = row.filters.map((item) => asRecord(item, "Invalid exchange filter."));
    const price = filters.find((filter) => filter.filterType === "PRICE_FILTER");
    const lot = filters.find((filter) => filter.filterType === "MARKET_LOT_SIZE") ??
      filters.find((filter) => filter.filterType === "LOT_SIZE");
    const notional = filters.find((filter) => filter.filterType === "MIN_NOTIONAL" ||
      filter.filterType === "NOTIONAL");
    if (!price || !lot) throw new Error(`Binance Demo returned incomplete filters for ${symbol}.`);
    return {
      symbol,
      status: String(row.status ?? ""),
      quantityStep: positiveNumber(lot.stepSize, "quantity step"),
      minQuantity: positiveNumber(lot.minQty, "minimum quantity"),
      maxQuantity: positiveNumber(lot.maxQty, "maximum quantity"),
      tickSize: positiveNumber(price.tickSize, "price tick size"),
      minNotional: notional ? positiveNumber(notional.notional ?? notional.minNotional, "minimum notional") : 0,
    };
  }

  async getOpenPositions(): Promise<BinanceRecord[]> {
    const payload = await this.request("GET", "/fapi/v2/positionRisk");
    if (!Array.isArray(payload)) throw new Error("Invalid Binance Demo position-risk response.");
    return payload.map((item) => asRecord(item, "Invalid Binance Demo position row."))
      .filter((row) => Number(row.positionAmt) !== 0);
  }

  async getOpenAlgoOrders(symbol?: string): Promise<BinanceRecord[]> {
    const payload = await this.request("GET", "/fapi/v1/openAlgoOrders", symbol ? { symbol } : {});
    if (!Array.isArray(payload)) throw new Error("Invalid Binance Demo open algo-orders response.");
    return payload.map((item) => asRecord(item, "Invalid Binance Demo algo-order row."));
  }

  async getOrderByClientId(symbol: string, clientOrderId: string): Promise<BinanceRecord> {
    if (!/^[A-Z0-9]{4,20}$/.test(symbol) || !/^[.A-Z:/a-z0-9_-]{1,36}$/.test(clientOrderId)) {
      throw new Error("Invalid symbol or client order ID for reconciliation.");
    }
    return asRecord(
      await this.request("GET", "/fapi/v1/order", { symbol, origClientOrderId: clientOrderId }),
      "Invalid Binance Demo order-query response.",
    );
  }

  async placeProtectedMarketOrder(input: ProtectedMarketOrderInput): Promise<ProtectedMarketOrderResult> {
    if (!this.enabled) throw new Error("Binance Demo order placement is disabled. Set BINANCE_DEMO_TRADING_ENABLED=true to opt in.");
    if (!/^[A-Z0-9]{4,20}$/.test(input.symbol)) throw new Error("Invalid Binance futures symbol.");
    if (!Number.isInteger(input.leverage) || input.leverage < 1 || input.leverage > 10) {
      throw new Error("Demo leverage must be an integer from 1 to 10.");
    }
    positiveNumber(input.quantity, "order quantity");
    const referencePrice = positiveNumber(input.referencePrice, "reference entry price");
    positiveNumber(input.stopPrice, "stop price");
    positiveNumber(input.takeProfitPrice, "take-profit price");

    const [dualSidePosition, rules] = await Promise.all([
      this.getPositionMode(),
      this.getSymbolRules(input.symbol),
    ]);
    if (dualSidePosition) {
      throw new Error("Binance Demo account is in Hedge Mode. Switch to One-way Mode before CMB can submit protected orders.");
    }
    const normalized = normalizeDemoOrderParameters(rules, input);
    if ((input.side === "long" && !(Number(normalized.stopPrice) < referencePrice && Number(normalized.takeProfitPrice) > referencePrice)) ||
        (input.side === "short" && !(Number(normalized.stopPrice) > referencePrice && Number(normalized.takeProfitPrice) < referencePrice))) {
      throw new Error("Stop-loss and take-profit must bracket the expected entry price.");
    }
    if (rules.minNotional > 0 && Number(normalized.quantity) * referencePrice < rules.minNotional) {
      throw new Error("Order notional is below Binance's minimum notional.");
    }

    const positions = await this.request("GET", "/fapi/v2/positionRisk", { symbol: input.symbol });
    if (!Array.isArray(positions) || positions.some((item) => {
      const row = item as BinanceRecord;
      return row.symbol === input.symbol && Number(row.positionAmt) !== 0;
    })) {
      throw new Error("A position already exists for this symbol; refusing to add or reverse exposure.");
    }

    const leverageResponse = asRecord(
      await this.request("POST", "/fapi/v1/leverage", { symbol: input.symbol, leverage: input.leverage }),
      "Invalid Binance Demo leverage response.",
    );
    if (Number(leverageResponse.leverage) !== input.leverage) {
      throw new Error("Binance Demo did not confirm the requested leverage.");
    }

    const entrySide = input.side === "long" ? "BUY" : "SELL";
    const exitSide = input.side === "long" ? "SELL" : "BUY";
    const clientOrderId = input.clientOrderId ?? `ce-${randomUUID().replace(/-/g, "")}`;
    if (!/^[.A-Z:/a-z0-9_-]{1,36}$/.test(clientOrderId)) throw new Error("Invalid Binance client order ID.");
    let entryOrder: BinanceRecord;
    try {
      entryOrder = asRecord(await this.request("POST", "/fapi/v1/order", {
        symbol: input.symbol,
        side: entrySide,
        type: "MARKET",
        quantity: normalized.quantity,
        newOrderRespType: "RESULT",
        newClientOrderId: clientOrderId,
      }), "Invalid Binance Demo entry-order response.");
    } catch (error) {
      // Never retry a timed-out order automatically: its fill state may be unknown.
      throw new Error(`Demo entry outcome may be unknown; reconcile clientOrderId ${clientOrderId} before retrying. ${error instanceof Error ? error.message : "Request failed"}`);
    }

    const executedQuantity = Number(entryOrder.executedQty);
    let averageEntryPrice = 0;
    let stopOrder: BinanceRecord | undefined;
    try {
      if (!Number.isFinite(executedQuantity) || executedQuantity <= 0) {
        throw new Error("Entry response has no confirmed fill quantity; reconcile the client order ID before retrying.");
      }
      averageEntryPrice = positiveNumber(
        entryOrder.avgPrice && Number(entryOrder.avgPrice) > 0
          ? entryOrder.avgPrice
          : Number(entryOrder.cumQuote) / executedQuantity,
        "average entry price",
      );
      if ((input.side === "long" && !(Number(normalized.stopPrice) < averageEntryPrice && Number(normalized.takeProfitPrice) > averageEntryPrice)) ||
          (input.side === "short" && !(Number(normalized.stopPrice) > averageEntryPrice && Number(normalized.takeProfitPrice) < averageEntryPrice))) {
        throw new Error("Filled entry price moved outside the planned protective bracket.");
      }
      stopOrder = asRecord(await this.request("POST", "/fapi/v1/algoOrder", {
        algoType: "CONDITIONAL",
        symbol: input.symbol,
        side: exitSide,
        type: "STOP_MARKET",
        triggerPrice: normalized.stopPrice,
        closePosition: true,
        workingType: "MARK_PRICE",
        clientAlgoId: `csl-${randomUUID().replace(/-/g, "")}`,
      }), "Invalid Binance Demo stop-order response.");
      const takeProfitOrder = asRecord(await this.request("POST", "/fapi/v1/algoOrder", {
        algoType: "CONDITIONAL",
        symbol: input.symbol,
        side: exitSide,
        type: "TAKE_PROFIT_MARKET",
        triggerPrice: normalized.takeProfitPrice,
        closePosition: true,
        workingType: "MARK_PRICE",
        clientAlgoId: `ctp-${randomUUID().replace(/-/g, "")}`,
      }), "Invalid Binance Demo take-profit response.");
      return {
        symbol: input.symbol,
        side: input.side,
        entryOrder,
        stopOrder,
        takeProfitOrder,
        executedQuantity,
        averageEntryPrice,
      };
    } catch (protectionError) {
      // Fail closed: cancel any bracket leg already accepted, then attempt to flatten the entry.
      if (stopOrder && typeof stopOrder.algoId === "number") {
        await this.request("DELETE", "/fapi/v1/algoOrder", {
          symbol: input.symbol,
          algoId: stopOrder.algoId,
        }).catch(() => undefined);
      }
      await this.request("POST", "/fapi/v1/order", {
        symbol: input.symbol,
        side: exitSide,
        type: "MARKET",
        quantity: Number.isFinite(executedQuantity) && executedQuantity > 0 ? executedQuantity : normalized.quantity,
        reduceOnly: true,
        newOrderRespType: "RESULT",
        newClientOrderId: `cem-${randomUUID().replace(/-/g, "")}`,
      }).catch(() => undefined);
      throw new Error(`Protective bracket failed; CMB attempted emergency reduce-only close. Reconcile Binance Demo position and open orders immediately. ${protectionError instanceof Error ? protectionError.message : "Unknown protection error"}`);
    }
  }
}
