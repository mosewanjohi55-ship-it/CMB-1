import assert from "node:assert/strict";
import test from "node:test";
import {
  getProfessionalStrategyCatalog,
  getProfessionalStrategyCatalogSummary,
} from "./professional-strategy-catalog.ts";

test("professional strategy catalogue has unique, research-only definitions", () => {
  const catalog = getProfessionalStrategyCatalog();
  const ids = catalog.map((strategy) => strategy.id);
  assert.equal(catalog.length, 84);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(catalog.every((strategy) => strategy.status === "research_only"));
  assert.ok(catalog.every((strategy) =>
    strategy.id.length > 0 && strategy.name.length > 0 &&
    strategy.description.length > 0 && strategy.requiredData.length > 0
  ));
});

test("execution methods are separated from directional signal strategies", () => {
  const catalog = getProfessionalStrategyCatalog();
  assert.ok(catalog.some((strategy) => strategy.role === "execution"));
  assert.ok(catalog.some((strategy) => strategy.role === "signal"));
  assert.ok(catalog.filter((strategy) => strategy.role === "execution")
    .every((strategy) => strategy.family === "execution" ||
      strategy.id === "trailing_stop_trend"));
});

test("catalogue summary reports no unvalidated strategy as executable", () => {
  const summary = getProfessionalStrategyCatalogSummary();
  assert.equal(summary.total, 84);
  assert.equal(summary.executable, 0);
  assert.equal(summary.researchOnly, 84);
});
