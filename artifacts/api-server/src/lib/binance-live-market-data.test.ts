import assert from "node:assert/strict";
import test from "node:test";
import {
  getLiveMarketSnapshot,
  ingestBinanceMarketEvent,
  isLiveQuoteFresh,
} from "./binance-live-market-data.ts";

test("ingests Binance all-symbol 24-hour ticker events", () => {
  const symbol = "CMBTESTUSDT";
  const count = ingestBinanceMarketEvent({
    stream: "!ticker@arr",
    data: [{
      e: "24hrTicker",
      s: symbol,
      c: "123.45",
      P: "2.5",
      q: "987654",
    }],
  });
  assert.equal(count, 1);
  const quote = getLiveMarketSnapshot().quotes.find((item) => item.symbol === symbol);
  assert.equal(quote?.lastPrice, 123.45);
  assert.equal(quote?.changePercent24h, 2.5);
  assert.equal(quote?.quoteVolume24h, 987654);
});

test("merges mark-price events into the existing symbol quote", () => {
  const symbol = "CMBMARKUSDT";
  ingestBinanceMarketEvent({
    e: "24hrTicker", s: symbol, c: "10.25", P: "-1.2", q: "1000",
  });
  ingestBinanceMarketEvent({
    stream: "!markPrice@arr@1s",
    data: [{ e: "markPriceUpdate", s: symbol, p: "10.20" }],
  });
  const quote = getLiveMarketSnapshot().quotes.find((item) => item.symbol === symbol);
  assert.equal(quote?.lastPrice, 10.25);
  assert.equal(quote?.markPrice, 10.2);
  assert.equal(quote?.changePercent24h, -1.2);
});

test("ignores malformed and unsupported market events", () => {
  assert.equal(ingestBinanceMarketEvent(null), 0);
  assert.equal(ingestBinanceMarketEvent({ e: "aggTrade", s: "BTCUSDT", p: "10" }), 0);
  assert.equal(ingestBinanceMarketEvent({ e: "24hrTicker", s: "bad symbol", c: "10" }), 0);
});


test("live quote freshness requires independent recent last and mark price updates", () => {
  const now = Date.now();
  const fresh = {
    symbol: "FRESHUSDT", lastPrice: 10, markPrice: 10,
    changePercent24h: 1, quoteVolume24h: 100,
    updatedAt: new Date(now).toISOString(),
    lastPriceUpdatedAt: new Date(now - 1_000).toISOString(),
    markPriceUpdatedAt: new Date(now - 2_000).toISOString(),
  };
  assert.equal(isLiveQuoteFresh(fresh, now), true);
  assert.equal(isLiveQuoteFresh({ ...fresh, lastPriceUpdatedAt: null }, now), false);
  assert.equal(isLiveQuoteFresh({ ...fresh, markPriceUpdatedAt: new Date(now - 16_000).toISOString() }, now), false);
  assert.equal(isLiveQuoteFresh({ ...fresh, lastPriceUpdatedAt: new Date(now + 1_000).toISOString() }, now), false);
});
