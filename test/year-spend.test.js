"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createYearSpend } = require("../dashboard/year-spend.js");

test("annual spend groups visible daily charges by public model and built-in Agent", () => {
  const spend = createYearSpend();
  spend.add({ date: "2026-01-01", source: "custom-codex-deadbeef1234", totalTokens: 100, costUSD: 7,
    modelTokens: { "openai/gpt-5": 10, "private-model": 90 },
    modelCosts: { "openai/gpt-5": { costUSD: 6, costPartial: false }, "private-model": { costUSD: 1, costPartial: false } } });
  spend.add({ date: "2026-12-31", source: "codex", totalTokens: 9, costUSD: 2,
    modelTokens: { "gpt-5": 9 }, modelCosts: { "gpt-5": { costUSD: 2, costPartial: false } } });
  spend.add({ date: "2026-01-01", source: "claude", totalTokens: 1, costUSD: 3,
    modelTokens: { "claude-opus-4-6": 1 }, modelCosts: { "claude-opus-4-6": { costUSD: 3, costPartial: false } } });
  const report = spend.finish();
  assert.deepEqual(report.models.map(m => [m.name, m.costUSD]), [["GPT-5", 8], ["Claude Opus 4.6", 3], ["Other", 1]]);
  assert.deepEqual(report.components.map(c => [c.name, c.costUSD]), [["Codex", 9], ["Claude Code", 3]]);
  assert.deepEqual(report.models[0].monthly, [6, ...Array(10).fill(null), 2]);
  assert.deepEqual(report.components[0].monthly, [7, ...Array(10).fill(null), 2]);
  assert.deepEqual([report.pricedTokens, report.unpricedTokens, report.partial], [110, 0, false]);
  assert.doesNotMatch(JSON.stringify(report), /private|custom|deadbeef/);
});

test("partial prices retain known charges without assigning mixed tokens a unit rate", () => {
  const spend = createYearSpend();
  spend.add({ date: "2026-02-03", source: "codex", totalTokens: 70, costUSD: 0.3, unknownPriceRequests: 2,
    modelTokens: { "gpt-5": 10, "gpt-5-mini": 50, "unknown-model": 10 },
    modelCosts: { "gpt-5": { costUSD: 0.2, costPartial: false }, "gpt-5-mini": { costUSD: 0.1, costPartial: true },
      "unknown-model": { costUSD: null, costPartial: true } } });
  spend.add({ date: "2026-02-04", source: "qoder", totalTokens: 45, costUSD: 0, credits: 12 });
  spend.add({ date: "2026-02-05", source: "codex", totalTokens: 35, costUSD: 0, requests: 1, unknownPriceRequests: 1 });
  const report = spend.finish();
  assert.deepEqual(report.models.map(m => m.costUSD), [0.2, 0.1]);
  assert.deepEqual(report.components.map(c => c.costUSD), [0.3]);
  assert.deepEqual([report.pricedTokens, report.unpricedTokens, report.partial], [10, 140, true]);
});

test("legacy rows, zero-dollar usage, and signed adjustments reconcile to recorded dollars", () => {
  const spend = createYearSpend();
  spend.add({ date: "2026-03-08", source: "codex", totalTokens: 10, costUSD: 0,
    modelTokens: { "gpt-5": 10 }, modelCosts: { "gpt-5": { costUSD: 0, costPartial: false } } });
  spend.add({ date: "2026-04-30", source: "codex", totalTokens: 15, costUSD: 4,
    modelTokens: { "gpt-5": 15 } });
  spend.add({ date: "2026-04-30", source: "private-agent", totalTokens: 6, costUSD: 2,
    modelTokens: { "gpt-5": 7 }, modelCosts: { "gpt-5": { costUSD: 2.5, costPartial: false } } });
  const report = spend.finish();
  assert.deepEqual(report.models.map(m => [m.name, m.costUSD]), [["Other", 3.5], ["GPT-5", 2.5]]);
  assert.deepEqual(report.models[1].monthly.slice(0, 4), [null, null, 0, 2.5]);
  assert.deepEqual(report.components.map(c => [c.name, c.costUSD]), [["Codex", 4], ["Other", 2]]);
  assert.deepEqual([report.pricedTokens, report.unpricedTokens, report.partial], [31, 0, true]);
});

test("an empty spend report has no estimated charges", () => {
  assert.deepEqual(createYearSpend().finish(),
    { models: [], components: [], pricedTokens: 0, unpricedTokens: 0, partial: false });
});
