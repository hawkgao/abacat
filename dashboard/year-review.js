"use strict";

const { addCache, emptyCache } = require("../lib/cache-usage.js");
const { query, dayBounds } = require("../lib/ledger-query.js");
const { sessionId } = require("../lib/session-report.js");
const { validSessionUsage } = require("../lib/snapshot.js");
const { readLocalTasks } = require("../lib/task-history.js");
const { formatOf } = require("../lib/source-config.js");
const { getProvider } = require("../providers");
const { deviceReports, rowCache, summarize, summarizeRowCost } = require("./data.js");
const { createYearSpend } = require("./year-spend.js");
const { cacheHitRate } = require("./public/session-format.mjs");
const { shiftDate } = require("./public/usage-days.mjs");
const { widgetModelName } = require("./public/mobile-usage.mjs");

const year = 2026;
const from = `${year}-01-01`;
const to = `${year}-12-31`;

function usage() {
  return { totalTokens: 0, requests: null, requestsPartial: false, costUSD: null, costPartial: false,
    savedUSD: null, savingsPartial: false };
}

function addAmount(total, row) {
  total.totalTokens += row.totalTokens;
  if (Number.isFinite(row.costUSD)) total.costUSD = (total.costUSD ?? 0) + row.costUSD;
  total.costPartial ||= row.costPartial === true || !Number.isFinite(row.costUSD);
}

function addUsage(total, row) {
  addAmount(total, row);
  if (Number.isSafeInteger(row.requests)) total.requests = (total.requests ?? 0) + row.requests;
  else total.requestsPartial = true;
  if (row.savedUSD != null) total.savedUSD = (total.savedUSD ?? 0) + row.savedUSD;
  total.savingsPartial ||= row.savingsPartial;
}

function addModels(models, row) {
  let assigned = 0;
  for (const [id, totalTokens] of Object.entries(row.modelTokens ?? {})) {
    const name = widgetModelName(id);
    if (!name || !Number.isSafeInteger(totalTokens)) continue;
    if (!models.has(name)) models.set(name, { name, totalTokens: 0, costUSD: null, costPartial: false });
    const cost = row.modelCosts?.[id];
    addAmount(models.get(name), { totalTokens, costUSD: cost?.costUSD, costPartial: cost?.costPartial });
    assigned += totalTokens;
  }
  return assigned !== row.totalTokens;
}

function rank(groups) {
  return [...groups.values()].sort((a, b) => b.totalTokens - a.totalTokens || a.name.localeCompare(b.name));
}

function longestStreak(days) {
  let longest = 0;
  let current = 0;
  let previous;
  for (const { date } of days) {
    current = previous && shiftDate(previous, 1) === date ? current + 1 : 1;
    longest = Math.max(longest, current);
    previous = date;
  }
  return longest;
}

// Observe the existing annual scan. Materializing every 15-minute session bucket,
// usage evidence and diagnostic for a full year can dwarf the daily summaries.
function annualReport(db, deviceId, dateRange) {
  const first = new Map();
  let partial = false;
  const { rows } = query(db, { dateRange, cache: true, observeFact(fact) {
    if (!fact.session || typeof fact.session !== "string" || !Number.isSafeInteger(fact.time)) {
      partial = true;
      return;
    }
    const key = fact.source + "\0" + fact.session;
    const prior = first.get(key);
    if (!prior || fact.time < prior.time) {
      first.set(key, { source: fact.source, session: fact.session, time: fact.time });
    }
  } });
  const starts = new Map();
  for (const { source, session, time } of first.values()) {
    const key = sessionId(deviceId, source, session);
    starts.set(sessionId(deviceId, source, key), time);
  }
  const tasks = new Map();
  if (starts.size && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='task_sessions'").get()) {
    for (const [key, task] of readLocalTasks(db, deviceId, dayBounds(dateRange))) {
      if (starts.has(key) && task.turnsKnown) tasks.set(key, task.turns);
    }
  }
  return { rows, starts, tasks, partial };
}

function peerSessions(device, rows) {
  const starts = new Map();
  const tasks = new Map();
  let partial = false;
  for (const row of rows) {
    let tokens = 0, requests = 0;
    if (validSessionUsage(row.sessionUsage, row.date)) {
      for (const entry of row.sessionUsage) {
        const key = sessionId(device.id, row.source, entry.key);
        starts.set(key, Math.min(starts.get(key) ?? Infinity, entry.lastActive));
        tokens += entry.totalTokens;
        requests += entry.requests;
      }
    }
    partial ||= tokens !== row.totalTokens || (row.requests != null && requests !== row.requests);
  }
  for (const item of device.taskSessions ?? []) {
    if (!item.turnsKnown || !starts.has(item.key)) continue;
    let count = 0;
    for (const [date, turns] of Object.entries(item.turns)) {
      if (date >= from && date <= to) count += turns;
    }
    tasks.set(item.key, count);
  }
  return { starts, tasks, partial };
}

function addSessions(totals, { starts, tasks, partial }) {
  totals.sessionsPartial ||= partial;
  totals.roundsPartial ||= partial;
  for (const [key, time] of starts) {
    totals.sessions = (totals.sessions ?? 0) + 1;
    totals.hourlySessions[new Date(time).getHours()]++;
    const turns = tasks.get(key);
    if (turns == null) {
      totals.roundsPartial = true;
      continue;
    }
    totals.rounds = (totals.rounds ?? 0) + turns;
    totals.longestSessionRounds = Math.max(totals.longestSessionRounds ?? 0, turns);
  }
}

function readYearReview({ prefs = {}, incoming } = {}) {
  const totals = { ...usage(), inputTokens: null, outputTokens: null, tokensPartial: false };
  const cache = { ...emptyCache(), countsPartial: false };
  const days = new Map();
  const monthly = Array.from({ length: 12 }, (_, index) => ({
    month: `${year}-${String(index + 1).padStart(2, "0")}`, ...usage(),
  }));
  const agents = new Map();
  const models = new Map();
  let modelsPartial = false;
  const devices = [];
  const spend = createYearSpend();
  const sessions = { sessions: null, sessionsPartial: false, hourlySessions: Array(24).fill(0),
    rounds: null, roundsPartial: false, longestSessionRounds: null };
  const now = Date.now();
  for (const device of deviceReports({ from, to, incoming, prefs, annualReport })) {
    if (summarize(device, [], { prefs, now }).hidden) continue;
    const part = { local: device.kind === "local", ...usage() };
    const rows = [];
    for (const row of device.rows ?? []) {
      const { date, totalTokens, requests } = row;
      if (typeof date !== "string" || date < from || date > to || !Number.isSafeInteger(totalTokens)) continue;
      const day = new Date(date);
      if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) continue;
      rows.push(row);
      spend.add(row);
      const counters = rowCache(row);
      const amount = { totalTokens, requests, ...summarizeRowCost(row), savedUSD: counters?.savedUSD ?? null,
        savingsPartial: !counters || counters.partial || counters.savedUSD == null };
      addUsage(totals, amount);
      addUsage(part, amount);
      if (!days.has(date)) days.set(date, { date, codexTokens: 0, ...usage() });
      const daily = days.get(date);
      addUsage(daily, amount);
      addUsage(monthly[day.getUTCMonth()], amount);

      // A custom source's label and ID can identify its owner. Group by the built-in collector.
      const id = formatOf(row.source) ?? "other";
      if (id === "codex") daily.codexTokens += totalTokens;
      if (!agents.has(id)) agents.set(id, { id, name: getProvider(id)?.label ?? "Other", ...usage() });
      addUsage(agents.get(id), amount);
      const incomplete = addModels(models, row);
      modelsPartial ||= incomplete;

      if (counters) {
        addCache(cache, counters);
        cache.partial ||= counters.savedUSD == null;
      } else {
        cache.countsPartial = true;
        cache.partial = true;
      }
      const input = counters?.input ?? row.inputTokens;
      if (Number.isSafeInteger(input)) totals.inputTokens = (totals.inputTokens ?? 0) + input;
      else totals.tokensPartial = true;
      if (Number.isSafeInteger(row.outputTokens)) totals.outputTokens = (totals.outputTokens ?? 0) + row.outputTokens;
      else totals.tokensPartial = true;
    }
    if (!rows.length) continue;
    devices.push(part);
    addSessions(sessions, part.local ? device : peerSessions(device, rows));
  }
  devices.sort((a, b) => b.totalTokens - a.totalTokens);
  devices.forEach((device, i) => { device.index = i + 1; });
  const daily = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const peakDay = daily.reduce((best, day) => !best || day.totalTokens > best.totalTokens ? day : best, null);
  cache.hitRate = cacheHitRate(cache);
  return {
    year, from: daily[0]?.date ?? null, to: daily.at(-1)?.date ?? null,
    activeDays: daily.length, longestStreak: longestStreak(daily), deviceCount: devices.length, devices,
    ...totals, ...sessions, spend: spend.finish(), cache, daily, peakDay, monthly,
    agents: rank(agents), models: rank(models), modelsPartial,
  };
}

module.exports = { readYearReview };
