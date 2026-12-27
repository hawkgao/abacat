"use strict";

const { summarizeRowCost } = require("../lib/ledger-query.js");
const { formatOf } = require("../lib/source-config.js");
const { getProvider } = require("../providers");
const { widgetModelName } = require("./public/mobile-usage.mjs");

function record(groups, name, month, costUSD) {
  if (!groups.has(name)) groups.set(name, { name, costUSD: 0, monthly: Array(12).fill(null) });
  const group = groups.get(name);
  group.costUSD += costUSD;
  group.monthly[month] = (group.monthly[month] ?? 0) + costUSD;
}

function ranked(groups) {
  return [...groups.values()].sort((a, b) => b.costUSD - a.costUSD || a.name.localeCompare(b.name));
}

function createYearSpend() {
  const models = new Map();
  const components = new Map();
  let pricedTokens = 0;
  let unpricedTokens = 0;
  let partial = false;

  function add(row) {
    const month = Number(row.date.slice(5, 7)) - 1;
    const { costUSD, costPartial } = summarizeRowCost(row);
    if (costUSD === null) {
      unpricedTokens += row.totalTokens;
      partial = true;
      return;
    }

    const agent = getProvider(formatOf(row.source))?.label ?? "Other";
    record(components, agent, month, costUSD);

    let attributed = 0;
    let fullyPriced = 0;
    let hasCost = false;
    for (const [id, tokens] of Object.entries(row.modelTokens ?? {})) {
      const cost = Object.hasOwn(row.modelCosts ?? {}, id) ? row.modelCosts[id] : null;
      if (!Number.isFinite(cost?.costUSD)) continue;
      record(models, widgetModelName(id) ?? "Other", month, cost.costUSD);
      hasCost = true;
      attributed += cost.costUSD;
      // A mixed-price model has only one token count for both kinds of request.
      if (cost.costPartial === false) fullyPriced += tokens;
    }
    // Older snapshots and manual corrections can lack a per-model breakdown.
    const remainder = costUSD - attributed;
    const tolerance = 1e-10 * Math.max(Math.abs(costUSD), Math.abs(attributed));
    if (!hasCost || Math.abs(remainder) > tolerance) {
      record(models, "Other", month, remainder);
      partial = true;
    }
    const priced = costPartial ? fullyPriced : row.totalTokens;
    pricedTokens += priced;
    unpricedTokens += row.totalTokens - priced;
    partial ||= costPartial;
  }

  function finish() {
    return { models: ranked(models), components: ranked(components), pricedTokens, unpricedTokens, partial };
  }

  return { add, finish };
}

module.exports = { createYearSpend };
