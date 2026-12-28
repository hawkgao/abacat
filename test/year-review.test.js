"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { openLedger, put, revision } = require("../lib/ledger-store.js");
const { schema } = require("../lib/task-history.js");
const { sessionId } = require("../lib/session-report.js");
const { readYearReview } = require("../dashboard/year-review.js");

function isolate(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "year-review-"));
  const original = process.env.AIUSAGE_LEDGER_DB;
  process.env.AIUSAGE_LEDGER_DB = path.join(root, "annual.sqlite3");
  const mask = process.umask();
  t.after(() => {
    if (original === undefined) delete process.env.AIUSAGE_LEDGER_DB;
    else process.env.AIUSAGE_LEDGER_DB = original;
    process.umask(mask);
    fs.rmSync(root, { recursive: true, force: true });
  });
}

test("annual review uses local calendar boundaries and counts only visible, distinct devices", t => {
  isolate(t);
  const db = openLedger(true);
  const { ledger_id: local } = db.prepare("SELECT ledger_id FROM identity").get();
  try {
    const rev = revision(db, "fixture", {}, "fixture");
    const insert = db.prepare("INSERT INTO facts(source,key,since_rev,payload) VALUES (?,?,?,?)");
    for (const [date, total] of [["2025-12-31", 900], ["2026-01-01", 10], ["2026-12-31", 20], ["2027-01-01", 800]]) {
      insert.run("codex", date, rev, JSON.stringify({ source: "codex", time: Date.parse(date + "T00:00:00"),
        total, input: total - 4, read: 2, write: 1, output: 1, model: "gpt-5", cost: 1, session: "private-chat" }));
    }
    schema(db);
    db.prepare("INSERT INTO task_sessions(file_id,source,session,turns_known) VALUES (?,?,?,?)")
      .run("f", "codex", "private-chat", 1);
    const add = db.prepare("INSERT INTO task_turns VALUES (?,?,?,?,?)");
    for (const year of [2025, 2026, 2027]) {
      add.run("f", "codex", "private-chat", String(year), Date.parse(year + "-07-01T08:00:00"));
    }
    put(db, "last_sync", Date.parse("2027-01-02"));
  } finally {
    db.close();
  }

  const row = { source: "claude", date: "2026-01-01", totalTokens: 30, requests: 2, costUSD: 3,
    modelTokens: { "openai/gpt-5": 30 }, modelCosts: { "openai/gpt-5": { costUSD: 3, costPartial: false } },
    outputTokens: 10, cache: { input: 5, read: 15, write: 0, savedUSD: 2, partial: false } };
  const key = "8".repeat(32);
  const remote = { ...row, sessionUsage: [{ key, lastActive: Date.parse("2026-01-01T08:10:00"), model: "gpt-5",
    totalTokens: 30, outputTokens: 10, requests: 2, costUSD: 3, costPartial: false, cache: row.cache }] };
  const incoming = range => {
    assert.deepEqual(range, { from: "2026-01-01", to: "2026-12-31" });
    return [
      { ledger_id: local, rows: [row] },
      { ledger_id: "hidden", rows: [row] },
      { ledger_id: "visible", lastSync: "2026-01-02T00:00:00Z", rows: [row] },
      { ledger_id: "visible", lastSync: "2027-01-01T00:00:00Z", rows: [
        remote, { ...row, date: "2026-01-02", sessionUsage: [
          { ...remote.sessionUsage[0], lastActive: Date.parse("2026-01-02T15:00:00") },
        ] }, { ...row, date: "2025-12-31" }, { ...row, date: "2027-01-01" },
      ], taskSessions: [{ key: sessionId("visible", "claude", key), turnsKnown: true,
        turns: { "2025-12-31": 100, "2026-01-01": 3, "2026-01-02": 8, "2027-01-01": 100 } }] },
    ];
  };
  const report = readYearReview({ incoming, prefs: { hidden: { hidden: true } } });
  assert.deepEqual([report.year, report.from, report.to], [2026, "2026-01-01", "2026-12-31"]);
  assert.deepEqual([report.deviceCount, report.activeDays, report.longestStreak], [2, 3, 2]);
  assert.deepEqual([report.totalTokens, report.inputTokens, report.outputTokens, report.requests], [90, 32, 22, 6]);
  assert.deepEqual([report.costUSD, report.costPartial], [8, false]);
  assert.deepEqual(report.cache, { input: 32, read: 34, write: 2, hitRate: 0.5,
    savedUSD: 4, partial: true, countsPartial: false });
  assert.deepEqual(report.daily.map(day => day.totalTokens), [40, 30, 20]);
  assert.deepEqual(report.peakDay, report.daily[0]);
  assert.deepEqual(report.daily.map(day => day.codexTokens), [10, 0, 20]);
  assert.deepEqual(report.daily.map(day => day.savedUSD), [2, 2, null]);
  assert.deepEqual(report.daily.map(day => day.savingsPartial), [true, false, true]);
  assert.deepEqual(report.agents.map(agent => agent.savedUSD), [4, null]);
  assert.equal(report.monthly[0].savedUSD, 4);
  assert.equal(report.monthly[0].savingsPartial, true);
  assert.deepEqual(report.devices.map(d => [d.index, d.local, d.totalTokens]), [[1, false, 60], [2, true, 30]]);
  assert.deepEqual([report.sessions, report.sessionsPartial, report.rounds, report.roundsPartial,
    report.longestSessionRounds], [2, false, 12, false, 11]);
  assert.equal(report.hourlySessions.length, 24);
  assert.equal(report.hourlySessions[0], 1);
  assert.equal(report.hourlySessions[8], 1);
  assert.equal(report.hourlySessions.reduce((sum, n) => sum + n), 2);
  assert.doesNotMatch(JSON.stringify(report), new RegExp([local, key, "private-chat", "visible"].join("|")));
  assert.equal(report.monthly.length, 12);
  assert.deepEqual(report.monthly.map(month => month.totalTokens), [70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 20]);
  assert.deepEqual(report.agents.map(agent => [agent.id, agent.totalTokens, agent.costUSD]),
    [["claude", 60, 6], ["codex", 30, 2]]);
  assert.deepEqual(report.models, [{ name: "GPT-5", totalTokens: 90, costUSD: 8, costPartial: false }]);
  assert.equal(report.modelsPartial, false);
  assert.doesNotMatch(JSON.stringify(report), /private-chat/);
  const hidden = readYearReview({ incoming, prefs: { local: { hidden: true }, hidden: { hidden: true } } });
  assert.equal(hidden.totalTokens, 60);
  assert.equal(hidden.deviceCount, 1);
});

test("annual review shares only public names and marks partial legacy totals", t => {
  isolate(t);
  const id = "custom-codex-deadbeef1234";
  const rows = [
    { date: "2026-03-31", source: id, totalTokens: 80, requests: 2, costUSD: 1.5, unknownPriceRequests: 1,
      inputTokens: 5, outputTokens: 15, cacheReadTokens: 55, cacheCreationTokens: 5,
      sessionUsage: [{ key: "private-session", title: "private-conversation", directory: "/private/project" }],
      modelTokens: { "claude-opus-4-6": 10, "private-model": 50, "/private/model": 20 } },
    { date: "2026-04-01", source: "codex", totalTokens: 5, costUSD: 0, unknownPriceRequests: 1 },
    { date: "2026-04-02", source: "qoder", totalTokens: 1, requests: 1, costUSD: 0, credits: 3 },
  ];
  const report = readYearReview({ incoming: [{ ledger_id: "private-device", name: "private-host", rows }],
    prefs: { "private-device": { name: "private-owner" } } });
  assert.deepEqual([report.costUSD, report.costPartial, report.requests, report.requestsPartial], [1.5, true, 3, true]);
  assert.deepEqual([report.inputTokens, report.outputTokens, report.tokensPartial], [5, 15, true]);
  assert.equal(report.longestStreak, 3);
  assert.deepEqual([report.sessions, report.sessionsPartial, report.rounds, report.roundsPartial,
    report.longestSessionRounds], [null, true, null, true, null]);
  assert.equal(report.cache.savedUSD, null);
  assert.equal(report.cache.partial, true);
  assert.equal(report.cache.countsPartial, true);
  assert.equal(report.cache.hitRate, 55 / 65);
  assert.equal(report.daily[1].costUSD, null);
  assert.equal(report.daily[1].costPartial, true);
  assert.deepEqual(report.agents.map(agent => [agent.id, agent.totalTokens, agent.costUSD]),
    [["codex", 85, 1.5], ["qoder", 1, null]]);
  assert.deepEqual(report.models, [{ name: "Claude Opus 4.6", totalTokens: 10, costUSD: null, costPartial: true }]);
  assert.equal(report.modelsPartial, true);
  assert.doesNotMatch(JSON.stringify(report), /private|deadbeef|sessionUsage|directory|ledger_id/);
});

test("signed snapshots replace duplicate SSH reports and keep zero separate from unavailable USD", t => {
  isolate(t);
  const remote = "0cdf79d1-8758-4e06-8d49-431b9661f42c";
  const lastSync = "2026-07-01T10:00:00Z";
  const row = { source: "codex", date: "2026-06-30", totalTokens: 21, costUSD: 0, requests: 1,
    outputTokens: 1, cache: { read: 12, write: 2, input: 6, savedUSD: 0, partial: false } };
  const db = openLedger(true);
  try {
    db.exec(`CREATE TABLE peer_reports (
      peer TEXT PRIMARY KEY, last_sync INTEGER NOT NULL, received_at INTEGER NOT NULL, report TEXT NOT NULL
    )`);
    const snapshot = { ledger_id: remote, lastSync, rows: [{ ...row, totalTokens: 900 }] };
    db.prepare("INSERT INTO peer_reports VALUES (?,?,?,?)")
      .run("private@ssh", Date.parse(lastSync), Date.parse(lastSync), JSON.stringify(snapshot));
  } finally {
    db.close();
  }
  const incoming = [{ ledger_id: remote, lastSync, signedAuthorized: true, rows: [row] }];
  const report = readYearReview({ incoming });
  assert.deepEqual([report.totalTokens, report.deviceCount, report.costUSD, report.costPartial], [21, 1, 0, false]);
  assert.deepEqual([report.cache.savedUSD, report.cache.partial, report.cache.hitRate], [0, false, 0.6]);
  const legacy = readYearReview({ incoming: [{ ...incoming[0], signedAuthorized: false }] });
  assert.equal(legacy.totalTokens, 900);
  const hidden = readYearReview({ prefs: { "peer:private@ssh": { hidden: true } } });
  assert.equal(hidden.deviceCount, 0);
  assert.equal(hidden.activeDays, 0);
});

test("an empty year has no inferred dates, rates or spend", t => {
  isolate(t);
  const report = readYearReview();
  assert.deepEqual([report.from, report.to, report.peakDay, report.requests, report.costUSD,
    report.cache.hitRate, report.cache.savedUSD, report.inputTokens, report.outputTokens], Array(9).fill(null));
  assert.deepEqual([report.totalTokens, report.activeDays, report.deviceCount, report.longestStreak], [0, 0, 0, 0]);
  assert.deepEqual([report.daily, report.models, report.agents], [[], [], []]);
  assert.ok(report.monthly.every(row => row.totalTokens === 0 && row.costUSD === null));
});

test("a standalone report uses only aggregate values and escapes shared labels", t => {
  isolate(t);
  const { renderYearReview } = require("../dashboard/year-review-html.js");
  const report = readYearReview({ incoming: [{ ledger_id: "private-device", name: "private-host", rows: [
    { date: "2026-03-31", source: "codex", totalTokens: 250, requests: 1, unknownPriceRequests: 1,
      modelTokens: { "private-model": 250 }, costUSD: 0 },
  ] }] });
  const tools = { servers: [{ name: "<img src=x>", count: 2 }], mcp: 2, builtin: 0, subagents: 3, partial: true };
  for (const language of ["zh-CN", "en"]) {
    const html = renderYearReview({ ...report, tools }, language);
    assert.equal(html.match(/<section /g).length, 5);
    assert.match(html, /&lt;img src=x&gt;/);
    for (const calls of [0, 2, 3]) assert.ok(html.includes(`<strong>${calls}*</strong>`));
    assert.match(html, /default-src 'none'/);
    assert.match(html, /class="amount">—</);
    const preview = renderYearReview({ ...report, tools }, language, true);
    assert.equal(preview.match(/id="export-images"/g).length, 1);
    assert.ok(preview.includes(language === "en" ? "Download images" : "下载图片集"));
    assert.doesNotMatch(preview, /private-(device|host|model)|<img|https?:\/\//);
    const script = preview.match(/<script>([^]*?)<\/script>/)[1];
    const hash = require("node:crypto").createHash("sha256").update(script).digest("base64");
    assert.ok(preview.includes("script-src 'sha256-" + hash + "'"));
    assert.ok(!script.includes("img src=x"));
    assert.doesNotMatch(html, /private-(device|host|model)|undefined|NaN|Infinity|<script|<img|https?:\/\//);
  }
});
