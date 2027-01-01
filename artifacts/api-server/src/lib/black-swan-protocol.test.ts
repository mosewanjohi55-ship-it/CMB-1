import assert from "node:assert/strict";
import test from "node:test";
import { getBlackSwanStatus, observeBlackSwanBtcPrice } from "./black-swan-protocol.ts";

test("Black Swan protocol blocks new entries when BTC drops 2.5% in one minute", () => {
  const start = 1_800_000_000_000;
  observeBlackSwanBtcPrice(100_000, -1, start);
  observeBlackSwanBtcPrice(97_400, -1, start + 60_000);
  const status = getBlackSwanStatus(start + 60_000);
  assert.equal(status.mode, "EMERGENCY");
  assert.equal(status.allowNewEntries, false);
  assert.match(status.reason, /2.5% within 1 minute/);
});

test("Black Swan protocol blocks new entries on a severe 24-hour decline", () => {
  const at = 1_800_000_100_000;
  observeBlackSwanBtcPrice(90_000, -8, at);
  const status = getBlackSwanStatus(at);
  assert.equal(status.mode, "EMERGENCY");
  assert.equal(status.allowNewEntries, false);
});

test("Black Swan protocol fails closed when BTC feed is stale", () => {
  const at = 1_800_001_100_000;
  observeBlackSwanBtcPrice(90_000, -1, at);
  assert.equal(getBlackSwanStatus(at + 16_000).mode, "CAUTION");
  assert.equal(getBlackSwanStatus(at + 16_000).allowNewEntries, false);
});
