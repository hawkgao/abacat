"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { openLedger } = require("../lib/ledger-store.js");
const { initToolSchema } = require("../lib/tool-history.js");
const { readYearTools } = require("../dashboard/year-tools.js");

function isolate(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "year-tools-"));
  const original = process.env.AIUSAGE_LEDGER_DB;
  const mask = process.umask();
  const file = path.join(root, "ledger.sqlite3");
  process.env.AIUSAGE_LEDGER_DB = file;
  t.after(() => {
    if (original === undefined) delete process.env.AIUSAGE_LEDGER_DB;
    else process.env.AIUSAGE_LEDGER_DB = original;
    process.umask(mask);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return file;
}

test("annual tools distinguish unavailable telemetry from an observed zero without creating a ledger", t => {
  const file = isolate(t);
  const missing = { builtin: null, mcp: null, subagents: null, servers: [], partial: true };
  assert.deepEqual(readYearTools(), missing);
  assert.equal(fs.existsSync(file), false);
  const db = openLedger(true);
  try {
    assert.deepEqual(readYearTools(), missing);
    initToolSchema(db);
    db.prepare("INSERT INTO tool_sessions VALUES('f','codex','s',?,?,0,0,1,0,0,0,0,0,0,NULL)")
      .run(new Date(2025, 11, 30).getTime(), new Date(2025, 11, 31).getTime());
    assert.deepEqual(readYearTools(), missing);
    assert.deepEqual(readYearTools(2025), { builtin: 0, mcp: 0, subagents: 0, servers: [], partial: true });
  } finally {
    db.close();
  }
});

test("annual calls use local call dates, count launches and expose only four safe MCP labels", t => {
  const file = isolate(t);
  const db = openLedger(true);
  try {
    initToolSchema(db);
    const insert = db.prepare(`INSERT INTO tool_calls VALUES
      ('f','codex','private-session',?,?,?,?,?,0,0,0,0,0,0,0,0,0,0,0,0,0,'{}')`);
    insert.run("2025-12-31", "builtin", null, "Read", 500);
    insert.run("2026-01-01", "builtin", null, "Read", 5);
    insert.run("2026-12-31", "builtin", null, "Read", 6);
    insert.run("2027-01-01", "mcp", "private", "private/read", 700);
    const day = "2026-05-03";
    insert.run(day, "skill", null, "private-skill", 99);
    insert.run(day, "subagent", null, "spawn_agent", 2);
    insert.run(day, "subagent", null, "Task", 3);
    insert.run(day, "subagent", null, "wait_agent", 55);
    insert.run(day, "mcp", "github", "github/read", 5);
    insert.run(day, "mcp", "github", "github/write", 4);
    insert.run(day, "mcp", "github-private", "github-private/read", 8);
    insert.run(day, "mcp", "private-project", "private-project/search", 7);
    insert.run(day, "mcp", "playwright", "playwright/run", 6);
    insert.run(day, "mcp", "private-client", "private-client/secret", 1);
    insert.run(day, "mcp", "schema", "schema/read", 0);
  } finally {
    db.close();
  }
  const before = fs.readFileSync(file);
  assert.deepEqual(readYearTools(), {
    builtin: 11, mcp: 31, subagents: 5, partial: true,
    servers: [
      { name: "GitHub", count: 9 }, { name: "MCP 1", count: 8 },
      { name: "MCP 2", count: 7 }, { name: "Playwright", count: 6 },
    ],
  });
  assert.deepEqual(fs.readFileSync(file), before);
});
