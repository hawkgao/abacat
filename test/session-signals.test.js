"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openLedger } = require("../lib/ledger-store.js");
const { sessionId } = require("../lib/session-report.js");
const { initToolSchema } = require("../lib/tool-history.js");
const { storePeerTools } = require("../lib/peer-tools.js");
const { sessionSignals } = require("../dashboard/tools.js");

const today = "2026-12-20";
const yesterday = "2026-12-19";
const now = Date.parse(today + "T12:30:00");
const range = { from: today, to: today, now };
const raw = "/private/fixture-session";
const missing = { available: false, partial: false, calls: null, errors: null, retries: null,
  repeatedReads: null, outputBytes: null, cacheRebuilds: null, compactions: null, subagents: null };

function select(deviceId, agentId = "codex", key = raw) {
  const id = sessionId(deviceId, agentId, sessionId(deviceId, agentId, key));
  return { id, agentId, deviceId };
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-signals-"));
  const before = process.env.AIUSAGE_LEDGER_DB;
  process.env.AIUSAGE_LEDGER_DB = path.join(dir, "ledger.sqlite3");
  const db = openLedger(true);
  t.after(() => {
    db.close();
    if (before === undefined) delete process.env.AIUSAGE_LEDGER_DB;
    else process.env.AIUSAGE_LEDGER_DB = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const local = db.prepare("SELECT ledger_id FROM identity").get().ledger_id;
  function add(file, { key = raw, agent = "codex", start = now, end = now, days = [today] } = {}) {
    db.prepare("INSERT INTO tool_sessions VALUES(?,?,?,?,?,100,200,4,1,2,500,0,0,3,NULL)")
      .run(file, agent, key, start, end);
    for (const day of days) {
      db.prepare(`INSERT INTO tool_calls VALUES(?,?,?,?,'builtin',NULL,'private-tool',
        4,2,1,1,1,1024,2048,0,0,1,100,0,0,10,'{}')`).run(file, agent, key, day);
    }
  }
  return { db, local, add };
}

test("single-session counters merge files and exclude other agents, devices and conversations", t => {
  const { db, local, add } = fixture(t);
  const session = select(local);
  assert.deepEqual(sessionSignals(session, range), missing);
  initToolSchema(db);
  add("file-a");
  add("file-b");
  add("file-c", { agent: "claude" });
  add("file-d", { key: "sibling" });
  const stats = sessionSignals(session, range);
  assert.deepEqual(stats, { available: true, partial: false, calls: 8, errors: 4, retries: 2,
    repeatedReads: 2, outputBytes: 4096, cacheRebuilds: 4, compactions: 2, subagents: 6 });
  assert.deepEqual(sessionSignals({ ...session, agentId: "claude" }, range), missing);
  assert.deepEqual(sessionSignals({ ...session, deviceId: "elsewhere" }, range), missing);
  assert.deepEqual(sessionSignals(select(local, "codex", "unknown"), range), missing);
  add("empty", { key: "recorded", days: [] });
  const empty = sessionSignals(select(local, "codex", "recorded"), range);
  assert.equal(empty.available, true);
  assert.equal(empty.calls, 0);
});

test("a calendar slice counts only that day's calls and omits whole-session counters", t => {
  const { db, local, add } = fixture(t);
  initToolSchema(db);
  add("long", { start: Date.parse(yesterday + "T08:00:00"), days: [yesterday, today] });
  const selected = select(local);
  assert.deepEqual(sessionSignals(selected, range), { ...missing, available: true, partial: true,
    calls: 4, errors: 2, retries: 1, repeatedReads: 1, outputBytes: 2048 });
  const full = sessionSignals(selected, { ...range, from: yesterday });
  assert.equal(full.calls, 8);
  assert.equal(full.cacheRebuilds, 2);
  assert.equal(full.partial, false);
});

test("rolling hours ignore ambiguous buckets and preserve an unambiguous next day", t => {
  const { db, local, add } = fixture(t);
  initToolSchema(db);
  const window = { ...range, from: yesterday, rolling: true };
  const start = Date.parse(yesterday + "T08:00:00");
  add("long", { start, days: [yesterday, today] });
  add("edge", { key: "edge", start, days: [yesterday] });
  assert.deepEqual(sessionSignals(select(local), window), { ...missing, available: true, partial: true,
    calls: 4, errors: 2, retries: 1, repeatedReads: 1, outputBytes: 2048 });
  assert.deepEqual(sessionSignals(select(local, "codex", "edge"), window), { ...missing, partial: true });
});

test("peer evidence requires the exact visible snapshot and the sender's selected days", t => {
  const { db, local, add } = fixture(t);
  initToolSchema(db);
  add("same-id");
  const deviceId = "8fc85c6c-a9dd-4f52-bfe7-966dabf35ffd";
  const selected = select(deviceId);
  const lastSync = new Date(now).toISOString();
  const peer = { peer: "fixture@host", deviceId, revision: 1, lastSync };
  const key = sessionId(deviceId, "codex", raw);
  const logs = [["codex", key, Date.parse(yesterday + "T18:00:00"), now, 250, 250, 1, 1, 2, 0, 0, 0, 3, null]];
  const calls = [today, yesterday].map(date => ["codex", key, date, 0, "exec_command",
    2, 1, 0, 0, 0, 0, 600, 0, 0, 1, 250, 0, 0, 50, [[300, 2]], [300, 300]]);
  storePeerTools(db, peer.peer, { ledger_id: deviceId, revision: 1, lastSync }, [1, today, logs, calls, []]);
  assert.deepEqual(sessionSignals(selected, range), missing);
  assert.deepEqual(sessionSignals(selected, { ...range, toolPeers: [{ ...peer, revision: 2 }] }), missing);
  assert.equal(sessionSignals(select(local), { ...range, toolPeers: [peer] }).calls, 4);
  const output = sessionSignals(selected, { ...range, toolPeers: [peer] });
  assert.equal(output.calls, 2);
  assert.equal(output.outputBytes, 600);
  assert.deepEqual(sessionSignals(selected, { ...range, toolPeers: [peer], from: "2026-12-18", to: "2026-12-22" }),
    { available: true, partial: false, calls: 4, errors: 2, retries: 0, repeatedReads: 0,
      outputBytes: 1200, cacheRebuilds: 2, compactions: 1, subagents: 3 });
});
