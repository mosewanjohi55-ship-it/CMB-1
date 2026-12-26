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
