import assert from "node:assert/strict";
import test from "node:test";
import { isValidDemoExecutionToken } from "./demo-execution-auth.ts";

const token = "cmb-demo-admin-token-for-tests-32chars";

test("accepts an exact bearer token when configured token is strong enough", () => {
  assert.equal(isValidDemoExecutionToken(`Bearer ${token}`, token), true);
});

test("rejects missing, weak, malformed and incorrect credentials", () => {
  assert.equal(isValidDemoExecutionToken(undefined, token), false);
  assert.equal(isValidDemoExecutionToken(`Basic ${token}`, token), false);
  assert.equal(isValidDemoExecutionToken(`Bearer ${token}`, undefined), false);
  assert.equal(isValidDemoExecutionToken(`Bearer ${token}`, "short"), false);
  assert.equal(isValidDemoExecutionToken("Bearer wrong-token", token), false);
  assert.equal(isValidDemoExecutionToken(`Bearer ${token}x`, token), false);
});
