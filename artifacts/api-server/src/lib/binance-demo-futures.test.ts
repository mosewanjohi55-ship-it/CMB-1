import assert from "node:assert/strict";
import test from "node:test";
import {
  BinanceDemoFuturesClient,
  normalizeDemoOrderParameters,
  roundDownToStep,
  signBinanceDemoQuery,
  type DemoSymbolRules,
} from "./binance-demo-futures.ts";

const rules: DemoSymbolRules = {
  symbol: "BTCUSDT",
  status: "TRADING",
  quantityStep: 0.001,
  minQuantity: 0.001,
  maxQuantity: 100,
  tickSize: 0.1,
  minNotional: 5,
};

test("Binance Demo HMAC signature matches the known SHA-256 vector", () => {
  const params = new URLSearchParams("symbol=BTCUSDT&timestamp=1");
  assert.equal(
    signBinanceDemoQuery(params, "secret"),
    "ef9d3d77a34d9a13a21a4c2d7f3e8cb091888a74ca62b5b62f430e78eded95ba",
  );
});

test("Demo order normalization rounds quantity down and brackets long prices safely", () => {
  const result = normalizeDemoOrderParameters(rules, {
    side: "long",
    quantity: 0.01289,
    stopPrice: 99.04,
    takeProfitPrice: 112.09,
  });
  assert.deepEqual(result, {
    quantity: "0.012",
    stopPrice: "99.1",
    takeProfitPrice: "112.0",
  });
});

test("Demo order normalization rounds short protective prices in the conservative direction", () => {
  const result = normalizeDemoOrderParameters(rules, {
    side: "short",
    quantity: 0.02,
    stopPrice: 111.09,
    takeProfitPrice: 99.01,
  });
  assert.deepEqual(result, {
    quantity: "0.020",
    stopPrice: "111.0",
    takeProfitPrice: "99.1",
  });
});

test("Demo order normalization rejects invalid symbol state, size and protective levels", () => {
  assert.throws(() => normalizeDemoOrderParameters({ ...rules, status: "BREAK" }, {
    side: "long", quantity: 0.01, stopPrice: 99, takeProfitPrice: 110,
  }), /not trading/);
  assert.throws(() => normalizeDemoOrderParameters(rules, {
    side: "long", quantity: 0.0009, stopPrice: 99, takeProfitPrice: 110,
  }), /quantity is outside/);
  assert.throws(() => normalizeDemoOrderParameters(rules, {
    side: "long", quantity: 0.01, stopPrice: 111, takeProfitPrice: 110,
  }), /invalid for the trade direction/);
});

test("quantity rounding rejects non-positive inputs and rounds down to the exchange step", () => {
  assert.equal(roundDownToStep(1.239, 0.01), 1.23);
  assert.throws(() => roundDownToStep(0, 0.01), /positive finite/);
});

test("Demo order placement is disabled unless explicitly opted in", async () => {
  let requests = 0;
  const client = new BinanceDemoFuturesClient({
    apiKey: "demo-key",
    secretKey: "demo-secret",
    enabled: false,
    fetchImpl: async () => {
      requests += 1;
      return new Response("{}", { status: 200 });
    },
  });
  await assert.rejects(client.placeProtectedMarketOrder({
    symbol: "BTCUSDT",
    side: "long",
    quantity: 0.01,
    referencePrice: 100,
    leverage: 2,
    stopPrice: 95,
    takeProfitPrice: 115,
  }), /order placement is disabled/);
  assert.equal(requests, 0);
});

test("Demo client refuses to initialize without both API credentials", () => {
  assert.throws(() => new BinanceDemoFuturesClient({
    apiKey: "demo-key",
    secretKey: "",
    enabled: true,
  }), /credentials are not configured/);
});


test("protected Demo exits use the current Binance Algo Order endpoint", async () => {
  const requests: Array<{ path: string; method: string; body: string }> = [];
  const client = new BinanceDemoFuturesClient({
    apiKey: "demo-key",
    secretKey: "demo-secret",
    enabled: true,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      requests.push({ path: url.pathname, method, body });
      let payload: unknown = {};
      if (url.pathname.endsWith("/positionSide/dual")) {
        payload = { dualSidePosition: false };
      } else if (url.pathname.endsWith("/exchangeInfo")) {
        payload = { symbols: [{
          symbol: "BTCUSDT",
          status: "TRADING",
          filters: [
            { filterType: "PRICE_FILTER", tickSize: "0.1" },
            { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
            { filterType: "MIN_NOTIONAL", notional: "5" },
          ],
        }] };
      } else if (url.pathname.endsWith("/positionRisk")) {
        payload = [];
      } else if (url.pathname.endsWith("/leverage")) {
        payload = { leverage: 2 };
      } else if (url.pathname.endsWith("/order")) {
        payload = { orderId: 101, executedQty: "0.01", avgPrice: "100" };
      } else if (url.pathname.endsWith("/algoOrder")) {
        payload = { algoId: requests.length };
      }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  await client.placeProtectedMarketOrder({
    symbol: "BTCUSDT",
    side: "long",
    quantity: 0.01,
    referencePrice: 100,
    leverage: 2,
    stopPrice: 95,
    takeProfitPrice: 115,
  });

  const algoRequests = requests.filter((request) => request.path.endsWith("/algoOrder"));
  assert.equal(algoRequests.length, 2);
  assert.ok(algoRequests.every((request) => request.method === "POST"));
  const stopParams = new URLSearchParams(algoRequests[0]!.body);
  const targetParams = new URLSearchParams(algoRequests[1]!.body);
  assert.equal(stopParams.get("algoType"), "CONDITIONAL");
  assert.equal(stopParams.get("type"), "STOP_MARKET");
  assert.equal(stopParams.get("triggerPrice"), "95.0");
  assert.equal(stopParams.get("closePosition"), "true");
  assert.equal(targetParams.get("type"), "TAKE_PROFIT_MARKET");
  assert.equal(targetParams.get("triggerPrice"), "115.0");
  assert.equal(targetParams.get("closePosition"), "true");
});
