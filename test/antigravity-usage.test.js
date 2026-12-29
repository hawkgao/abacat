"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");
const { readAntigravity } = require("../lib/antigravity-usage.js");
const { calculate } = require("../lib/ledger-calc.js");
const { getProvider, readProvider } = require("../providers");
const { fileSignature } = require("../providers/provider.js");

function varint(value) {
  const chunks = [];
  while (value >= 128) {
    chunks.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }
  chunks.push(value);
  return Buffer.from(chunks);
}

function field(id, value) {
  return typeof value === "number"
    ? Buffer.concat([varint(id * 8), varint(value)])
    : Buffer.concat([varint(id * 8 + 2), varint(value.length), Buffer.from(value)]);
}

function proto(...fields) {
  return Buffer.concat(fields.map(([id, value]) => field(id, value)));
}

const seconds = 1_795_000_000;
const time = seconds * 1000 + 234;
const timestamp = proto([1, seconds], [2, 234_567_891]);
const usage = proto([1, 1437], [2, 12], [3, 100], [4, 40], [5, 30], [9, 60], [10, 40]);

function generation(idx, { responseId, model, displayName, use = usage, altTime, error } = {}) {
  const counters = responseId ? Buffer.concat([use, field(11, responseId)]) : use;
  const chat = [[4, counters], [1, "synthetic private prompt"]];
  if (altTime) chat.push([9, proto([4, timestamp])]);
  if (model) chat.push([19, model]);
  if (displayName) chat.push([21, displayName]);
  const fields = [[1, proto(...chat)]];
  if (idx != null) fields.push([2, Buffer.concat([varint(idx), varint(idx + 1)])]);
  if (error) fields.push([5, "synthetic private error"]);
  return proto(...fields);
}

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiusage-antigravity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.method(os, "homedir", () => root);
  return (app) => {
    const dir = path.join(root, ".gemini", app, "conversations");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
}

function database(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);
    INSERT INTO trajectory_meta VALUES ('trajectory', 'conversation');
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER);
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB);
  `);
  return db;
}

test("reads a model call once across desktop and CLI copies, and keeps exact counters", (t) => {
  const setupApp = setup(t);
  const desktop = path.join(setupApp("antigravity"), "desktop.db");
  const cli = path.join(setupApp("antigravity-cli"), "cli.db");
  const db = database(desktop);
  db.prepare("INSERT INTO gen_metadata VALUES (9, ?, 0)").run(
    generation(140, { model: "gemini-fixture", displayName: "Gemini Fixture (High)" }),
  );
  db.prepare("INSERT INTO steps VALUES (140, ?), (141, ?)").run(
    proto([1, timestamp], [9, usage]),
    proto([1, proto([1, seconds + 50])]),
  );
  // An error without billed tokens still contains a model enum.
  db.prepare("INSERT INTO gen_metadata VALUES (10, ?, 0)").run(
    generation(null, { use: proto([1, 1437]), error: true }),
  );
  db.close();

  fs.copyFileSync(desktop, cli);
  const mirror = new DatabaseSync(cli);
  mirror.prepare("UPDATE gen_metadata SET data=? WHERE idx=9").run(
    generation(140, { model: "gemini-fixture", responseId: "reply-1" }),
  );
  mirror.close();

  const rows = [...readAntigravity()];
  assert.equal(rows.length, 2);
  assert.equal(rows[0].eventId, rows[1].eventId);
  assert.deepEqual(JSON.parse(rows[0].eventId), ["conversation", 140]);
  assert.equal(rows[0].position, 9);
  assert.equal(rows[0].time, time);
  assert.equal(rows[0].model, "gemini-fixture");
  assert.deepEqual(rows[0].usage, {
    input: 12,
    output: 100,
    cacheRead: 30,
    cacheWrite: 40,
    reasoning: 60,
    raw: {
      modelEnum: 1437,
      inputTokens: 12,
      outputTokens: 100,
      cacheWriteTokens: 40,
      cacheReadTokens: 30,
      thinkingOutputTokens: 60,
      visibleOutputTokens: 40,
      responseModel: "gemini-fixture",
      modelDisplayName: "Gemini Fixture (High)",
      responseId: undefined,
      stepIndices: [140, 141],
      stepCreatedAt: { seconds, nanos: 234_567_891 },
    },
  });
  assert.equal(rows[1].usage.raw.responseId, "reply-1");
  assert.ok(!JSON.stringify(rows).includes("synthetic private"));
  const [fact, duplicate] = calculate(rows, {});
  assert.equal(duplicate, undefined);
  assert.equal(fact.requests, 1);
  assert.equal(fact.total, 182);
  assert.equal(fact.cost, null);
});

test("handles old request timestamps, missing schema and malformed metadata", (t) => {
  const setupApp = setup(t);
  const dir = setupApp("antigravity-cli");
  const foreign = new DatabaseSync(path.join(dir, "foreign.db"));
  foreign.exec("CREATE TABLE unrelated (id INTEGER)");
  foreign.close();
  const stepsOnly = database(path.join(dir, "steps-only.db"));
  stepsOnly.exec("DROP TABLE gen_metadata");
  stepsOnly.close();
  const db = database(path.join(dir, "old.db"));
  db.exec("DROP TABLE steps; DROP TABLE trajectory_meta");
  const insert = db.prepare("INSERT INTO gen_metadata VALUES (?, ?, 0)");
  insert.run(0, Buffer.from([0x0a, 0x02, 0x80]));
  insert.run(1, generation(9, { altTime: true, error: true }));
  insert.run(2, generation(13));
  db.close();
  const diagnostic = t.mock.method(console, "error", () => {});
  const [row, other] = readAntigravity();
  assert.equal(other, undefined);
  assert.equal(row.time, time);
  assert.equal(row.session, "old");
  assert.equal(row.model, "unknown");
  assert.equal(row.usage.raw.hasError, true);
  assert.equal(row.usage.raw.generationTime.seconds, seconds);
  const messages = diagnostic.mock.calls.map((call) => call.arguments);
  assert.equal(messages.length, 2);
  assert.ok(messages.some(([message]) => message.includes("generation metadata unavailable")));
  assert.ok(messages.some(([message, , count]) => message.includes("invalid") && count === 2));
});

test("a read-only SQLite scan can create an empty WAL without invalidating its checkpoint", async (t) => {
  const file = path.join(setup(t)("antigravity"), "readonly.db");
  const db = database(file);
  db.exec("PRAGMA journal_mode=WAL");
  db.prepare("INSERT INTO gen_metadata VALUES (0, ?, 0)").run(generation(4, { altTime: true }));
  db.close();
  const wal = file + "-wal";
  fs.rmSync(wal, { force: true });
  const issues = [], completed = [];
  const scan = readProvider(getProvider("antigravity"), {
    issue: (issue) => issues.push(issue.code),
    completed: (origin) => completed.push(origin),
    checkpoint: () => { fs.writeFileSync(wal, ""); },
  });
  assert.equal((await Array.fromAsync(scan)).length, 1);
  assert.deepEqual(issues, []);
  assert.equal(completed.length, 1);
});

test("SQLite signatures ignore WAL ctime alone but notice WAL replacement", (t) => {
  const file = path.join(setup(t)("antigravity"), "metadata.db");
  const db = database(file);
  db.exec("PRAGMA journal_mode=WAL; INSERT INTO steps VALUES (1, NULL)");
  const wal = file + "-wal";
  const contents = fs.readFileSync(wal);
  db.close();
  fs.writeFileSync(wal, contents);
  const stat = fs.statSync(wal, { bigint: true });
  const native = fs.statSync;
  let ctimeNs = stat.ctimeNs;
  t.mock.method(fs, "statSync", (name, opts) => name === wal
    ? { ...native(name, opts), mtimeNs: stat.mtimeNs, ctimeNs } : native(name, opts));
  const signature = () => ["zcode", "antigravity"].map((id) => getProvider(id).signature({ file }));
  const before = signature();
  const ordinary = fileSignature(wal);
  ctimeNs++;
  assert.notEqual(fileSignature(wal), ordinary);
  assert.deepEqual(signature(), before);
  fs.renameSync(wal, wal + ".old");
  fs.writeFileSync(wal, contents);
  signature().forEach((value, i) => assert.notEqual(value, before[i]));
});

test("tracks WAL-only commits and reads each conversation in a consistent snapshot", (t) => {
  const setupApp = setup(t);
  const file = path.join(setupApp("antigravity"), "wal.db");
  const db = database(file);
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
    const insert = db.prepare("INSERT INTO gen_metadata VALUES (?, ?, 0)");
    insert.run(0, generation(4, { altTime: true }));
    const originalDb = fs.readFileSync(file);
    const originalWal = fs.readFileSync(file + "-wal");
    const signatures = new Map();
    const unchanged = (origin, signature) => {
      if (signatures.get(origin) === signature) return true;
      signatures.set(origin, signature);
      return false;
    };
    const started = readAntigravity({ unchanged });
    try {
      assert.equal(started.next().value.position, 0);
      insert.run(1, generation(6, { altTime: true }));
      assert.equal(started.next().done, true);
    } finally {
      started.return();
    }
    assert.deepEqual(fs.readFileSync(file), originalDb);
    assert.deepEqual(fs.readFileSync(file + "-wal").subarray(0, originalWal.length), originalWal);
    assert.deepEqual([...readAntigravity({ unchanged })].map((row) => row.position), [0, 1]);
    assert.deepEqual([...readAntigravity({ unchanged })], []);
  } finally {
    db.close();
  }
});

test("Orca isolated databases backfill once across copies, repeated sync and new WAL events",
  { skip: process.platform !== "darwin" }, async t => {
    const setupApp = setup(t);
    const { configuredProviders } = require("../lib/source-config.js");
    const { probe } = require("../lib/source-registry.js");
    const { openLedger, sync } = require("../lib/ledger-store.js");
    const { querySessions } = require("../lib/session-report.js");
    const home = os.homedir();
    const env = { HOME: home, USERPROFILE: home, AIUSAGE_LEDGER_DB: path.join(home, "ledger.sqlite3"),
      AIUSAGE_PRICING_CACHE: path.join(home, "prices.json") };
    const previous = { ...process.env };
    for (const key of Object.keys(process.env)) {
      if (/^(AIUSAGE_|CODEX_HOME|CLAUDE_CONFIG_DIR|KIMI_|XDG_)/.test(key)) delete process.env[key];
    }
    Object.assign(process.env, env);
    t.after(() => {
      for (const key of Object.keys(env)) delete process.env[key];
      Object.assign(process.env, previous);
    });
    fs.writeFileSync(env.AIUSAGE_PRICING_CACHE, JSON.stringify({
      "gemini-fixture": { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6 },
    }));
    const ledger = openLedger(true);
    t.after(() => ledger.close());
    const id = "aaaaaaaa-1234-4567-8123-bbbbbbbbbbbb";
    const orca = path.join(home, "Library", "Application Support", "orca");
    const root = path.join(orca, "agy-sessions");
    const client = path.join(root, "a".repeat(32));
    const dir = path.join(client, "conversations");
    fs.mkdirSync(dir, { recursive: true });
    const index = new DatabaseSync(path.join(orca, "agent-session-domain.db"));
    index.exec("CREATE TABLE agent_session_records(session_id TEXT, record_json TEXT)");
    index.prepare("INSERT INTO agent_session_records VALUES('fixture',?)").run(JSON.stringify({
      provider: "antigravity", location: { executionHostId: "local" },
      providerHandleChain: [{ origin: "created", handle: { agent: "antigravity", transport: "acp", nativeId: id } }],
    }));
    index.close();
    const source = path.join(dir, id + ".db");
    const db = database(source);
    db.prepare("UPDATE trajectory_meta SET cascade_id=?").run(id);
    db.prepare("INSERT INTO gen_metadata VALUES (1, ?, 0)").run(
      generation(1, { altTime: true, model: "gemini-fixture" }));
    db.close();
    const agent = () => configuredProviders().find(p => p.id === "antigravity");
    const totals = () => {
      const row = querySessions(ledger).report.rows.find(row => row.source === "antigravity");
      assert.equal(row.sessionUsage.length, 1);
      assert.equal(row.sessionUsage[0].entryPoint, "orca");
      return [row.requests, row.totalTokens, row.sessionUsage[0].totalTokens, row.costUSD];
    };
    const cli = setupApp("antigravity-cli");
    process.env.AIUSAGE_ANTIGRAVITY_DIR = cli;
    assert.equal((await probe(agent())).ok, false);
    assert.equal([...readAntigravity()].length, 0);
    await sync(ledger);
    delete process.env.AIUSAGE_ANTIGRAVITY_DIR;
    assert.equal((await probe(agent())).ok, true);
    assert.equal((await sync(ledger)).rulesPending, false);
    const baseline = totals();
    assert.deepEqual(baseline.slice(0, 3), [1, 182, 182]);
    assert.ok(baseline[3] > 0);
    fs.copyFileSync(source, path.join(cli, id + ".db"));
    fs.copyFileSync(source, path.join(dir, "unrelated.db"));
    fs.copyFileSync(source, path.join(client, "conversation_summaries.db"));
    fs.symlinkSync(client, path.join(root, "b".repeat(32)));
    fs.symlinkSync(source, path.join(dir, id.replace("aaaa", "cccc") + ".db"));
    assert.equal([...readAntigravity()].length, 2);
    const files = [];
    for await (const input of agent().discover({ discoveryError: assert.fail })) files.push(input.file);
    assert.deepEqual(files.sort(), [source, path.join(cli, id + ".db")].sort());
    await sync(ledger);
    assert.deepEqual(totals(), baseline);
    const live = new DatabaseSync(source);
    t.after(() => live.close());
    live.exec("PRAGMA journal_mode=WAL");
    live.prepare("INSERT INTO gen_metadata VALUES (2, ?, 0)").run(
      generation(2, { altTime: true, model: "gemini-fixture" }));
    await sync(ledger);
    await sync(ledger);
    assert.deepEqual(totals(), [2, 364, 364, 2 * baseline[3]]);
  });
