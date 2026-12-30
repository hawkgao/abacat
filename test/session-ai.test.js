"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const dns = require("node:dns");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const { HttpError } = require("../dashboard/http.js");
const { analyzeSession, deleteSettings, readSettings, saveSettings } = require("../dashboard/session-ai.js");

const baseURL = "https://provider.example.test/v1";
const model = "example/insights-1";
const summary = { requests: 8, retries: 2 };
const empty = { baseURL: "", model: "", hasKey: false };
const configured = { baseURL, model, hasKey: true };
const invalid = error => error instanceof HttpError && error.statusCode === 400;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abacat-session-ai-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "session-ai", "settings.json");
  const kek = path.join(dir, "session-ai-secret", "push-secret.key");
  const apiKey = randomBytes(24).toString("hex");
  return { dir, file, kek, apiKey, settings: { baseURL, model, apiKey } };
}

function mockProvider(t) {
  const calls = [];
  const requests = [];
  const state = {
    addresses: ["93.184.216.34"], status: 200, calls, requests,
    reply: JSON.stringify({ choices: [{ message: { content: "Measured 2 retries." } }],
      usage: { prompt_tokens: 235, completion_tokens: 10 } }),
  };
  t.mock.method(dns, "lookup", (host, options, callback) => {
    calls.push({ host, options });
    callback(null, state.addresses.map(address => ({ address, family: address.includes(":") ? 6 : 4 })));
  });
  t.mock.method(https, "request", (target, options, respond) => {
    const req = new EventEmitter();
    req.end = (body) => {
      options.signal.addEventListener("abort", () => req.emit("error", Error("aborted")), { once: true });
      options.lookup(new URL(target).hostname, { all: true }, (error, addresses) => {
        if (error) return req.emit("error", error);
        requests.push({ target, options, body, addresses });
        if (state.stall) return;
        if (state.error) return req.emit("error", state.error);
        const response = Readable.from([Buffer.from(state.reply)]);
        response.statusCode = state.status;
        response.headers = { location: "https://other.example.test" };
        respond(response);
      });
    };
    return req;
  });
  return state;
}

test("session AI stores randomized ciphertext, retains a blank key only at the same endpoint and deletes both files", (t) => {
  const { dir, file, kek, settings, apiKey } = fixture(t);
  assert.deepEqual(readSettings(dir), empty);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.throws(() => saveSettings(dir, { baseURL, model }), invalid);
  assert.deepEqual(saveSettings(dir, { ...settings, baseURL: baseURL + "/" }), configured);
  const first = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(first.apiKey, /^enc:v1:/);
  assert.ok(!JSON.stringify(first).includes(apiKey));
  assert.equal(fs.statSync(kek).size, 32);
  assert.deepEqual(readSettings(dir), configured);
  assert.deepEqual(saveSettings(dir, settings), configured);
  assert.notEqual(JSON.parse(fs.readFileSync(file, "utf8")).apiKey, first.apiKey);
  assert.throws(() => saveSettings(dir, { model, baseURL: baseURL + "/other", apiKey: "" }), invalid);
  assert.deepEqual(saveSettings(dir, { baseURL, model: "second", apiKey: "" }), { ...configured, model: "second" });
  assert.deepEqual(deleteSettings(dir), empty);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(kek), false);
  assert.deepEqual(deleteSettings(dir), empty);
});

test("session AI repairs permissions, upgrades legacy plaintext and fails closed on tampering or missing KEK", async (t) => {
  const { dir, file, kek, settings, apiKey } = fixture(t);
  const net = mockProvider(t);
  saveSettings(dir, settings);
  fs.writeFileSync(file, JSON.stringify(settings));
  if (process.platform !== "win32") {
    for (const name of [file, kek]) {
      fs.chmodSync(name, 0o644);
      fs.chmodSync(path.dirname(name), 0o755);
    }
  }
  assert.deepEqual(readSettings(dir), configured);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(stored.apiKey, /^enc:v1:/);
  assert.ok(!JSON.stringify(stored).includes(apiKey));
  if (process.platform !== "win32") {
    for (const name of [file, kek]) {
      assert.equal(fs.statSync(name).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(name)).mode & 0o777, 0o700);
    }
  }
  fs.writeFileSync(file, JSON.stringify({ ...stored, baseURL: "https://other.example.test" }));
  assert.deepEqual(readSettings(dir), empty);
  await assert.rejects(analyzeSession(dir, summary, "zh"), invalid);
  assert.equal(net.requests.length, 0);
  fs.writeFileSync(file, JSON.stringify({ ...stored, apiKey: stored.apiKey.slice(0, -4) }));
  assert.deepEqual(readSettings(dir), empty);
  fs.writeFileSync(file, JSON.stringify({ ...stored, apiKey: "x" + stored.apiKey.slice(1) }));
  assert.deepEqual(readSettings(dir), empty);
  fs.writeFileSync(file, JSON.stringify(stored));
  fs.unlinkSync(kek);
  assert.deepEqual(readSettings(dir), empty);
  assert.equal(fs.existsSync(kek), false);
  saveSettings(dir, settings);
  assert.deepEqual(readSettings(dir), configured);
});

test("session AI refuses links to foreign settings and key files", { skip: process.platform === "win32" }, (t) => {
  const { dir, file, kek, settings } = fixture(t);
  saveSettings(dir, settings);
  const foreign = path.join(dir, "foreign");
  fs.writeFileSync(foreign, "unrelated", { mode: 0o644 });
  for (const name of [file, kek]) {
    fs.renameSync(name, name + ".original");
    fs.symlinkSync(foreign, name);
    assert.throws(() => readSettings(dir), { statusCode: 503 });
    assert.throws(() => saveSettings(dir, settings), { statusCode: 503 });
    fs.unlinkSync(name);
    fs.renameSync(name + ".original", name);
  }
  assert.equal(fs.readFileSync(foreign, "utf8"), "unrelated");
  assert.equal(fs.statSync(foreign).mode & 0o777, 0o644);
});

test("session AI validates HTTPS, credentials and normalized literal IPs before storage", (t) => {
  const { dir, settings, apiKey } = fixture(t);
  for (const address of [
    "http://provider.example.test", "https://name:password@provider.example.test", baseURL + "?key=anything",
    baseURL + "#other", "https://localhost", "https://service.local", "https://127.1", "https://0x7f000001",
    "https://10.1.2.3", "https://192.168.1.1", "https://[::1]", "https://[::ffff:127.0.0.1]",
    "https://[fd00::1]", "https://[2001:db8::1]", "https://[fe80::1]", baseURL + "/" + apiKey,
  ]) assert.throws(() => saveSettings(dir, { ...settings, baseURL: address }), invalid);
  for (const bad of [{ model: apiKey }, { model: "bad model" }, { apiKey: "invalid\r\nkey" }, { apiKey: 42 }]) {
    assert.throws(() => saveSettings(dir, { ...settings, ...bad }), invalid);
  }
  assert.deepEqual(readSettings(dir), empty);
});

test("session AI sends only the supplied statistics, uses secure DNS lookup and caches per language and settings", async (t) => {
  const { dir, settings, apiKey } = fixture(t);
  const net = mockProvider(t);
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  saveSettings(dir, settings);
  const result = { model, text: "Measured 2 retries.", inputTokens: 235, outputTokens: 10 };
  assert.deepEqual(await analyzeSession(dir, summary, "en"), { ...result, cached: false });
  const { target, options, body, addresses } = net.requests[0];
  assert.equal(target, baseURL + "/chat/completions");
  assert.equal(options.method, "POST");
  assert.equal(options.agent, false);
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.headers.Authorization, "Bearer " + apiKey);
  assert.equal(net.calls.length, 1);
  assert.deepEqual(addresses, [{ address: "93.184.216.34", family: 4 }]);
  assert.ok(!body.includes(apiKey));
  const request = JSON.parse(body);
  assert.equal(request.model, model);
  assert.deepEqual(JSON.parse(request.messages[1].content), summary);
  assert.match(request.messages[0].content, /English/);
  assert.deepEqual(await analyzeSession(dir, summary, "en"), { ...result, cached: true });
  assert.equal(net.requests.length, 1);
  assert.equal((await analyzeSession(dir, summary, "zh")).cached, false);
  assert.equal((await analyzeSession(dir, { ...summary, retries: 1 }, "zh")).cached, false);
  t.mock.timers.tick(300_000);
  assert.equal((await analyzeSession(dir, summary, "en")).cached, false);
  saveSettings(dir, { ...settings, apiKey: "new-test-value" });
  assert.equal((await analyzeSession(dir, summary, "en")).cached, false);
  assert.equal(net.requests.at(-1).options.headers.Authorization, "Bearer new-test-value");
  assert.equal(net.requests.length, 5);
  deleteSettings(dir);
  await assert.rejects(analyzeSession(dir, summary, "en"), invalid);
});

test("session AI blocks mixed public/private DNS answers and rechecks each outbound connection", async (t) => {
  const { dir, settings } = fixture(t);
  const net = mockProvider(t);
  saveSettings(dir, settings);
  await analyzeSession(dir, summary, "zh");
  for (const address of ["127.0.0.1", "169.254.169.254", "100.64.0.1", "172.20.1.1", "::1",
    "::ffff:10.1.2.3", "fc00::1", "fe80::1", "2002:7f00:1::", "64:ff9b::7f00:1"]) {
    net.addresses = ["93.184.216.34", address];
    await assert.rejects(analyzeSession(dir, summary, "en"), { statusCode: 502 });
  }
  assert.equal(net.requests.length, 1);
});

test("session AI suppresses upstream errors and reflected credentials, bounds replies and does not follow redirects", async (t) => {
  const { dir, settings, apiKey } = fixture(t);
  const net = mockProvider(t);
  saveSettings(dir, settings);
  const check = () => assert.rejects(analyzeSession(dir, summary, "en"), error =>
    error instanceof HttpError && error.statusCode === 502 && !error.message.includes(apiKey));
  net.status = 302;
  await check();
  assert.equal(net.requests.length, 1);
  net.status = 401;
  net.reply = apiKey;
  await check();
  net.status = 200;
  net.error = Error(apiKey);
  await check();
  net.error = null;
  net.reply = JSON.stringify({ choices: [{ message: { content: "echo " + apiKey } }] });
  await check();
  net.reply = JSON.stringify({ choices: [{ message: { content: "x".repeat(128 * 1024) } }] });
  await check();
  net.reply = "{";
  await check();
  net.reply = JSON.stringify({ choices: [{ message: { content: "Retry twice." } }], model: apiKey });
  assert.deepEqual(await analyzeSession(dir, summary, "en"), {
    model, text: "Retry twice.", inputTokens: null, outputTokens: null, cached: false,
  });
});

test("session AI bounds request size, parallel use and duration, then releases the slot on timeout or deletion", async (t) => {
  const { dir, settings } = fixture(t);
  const net = mockProvider(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  saveSettings(dir, settings);
  await assert.rejects(analyzeSession(dir, { huge: Array(17000).fill(1) }, "zh"), { statusCode: 413 });
  await assert.rejects(analyzeSession(dir, { tools: { note: "private" } }, "zh"), invalid);
  assert.equal(net.requests.length, 0);
  net.stall = true;
  const first = analyzeSession(dir, summary, "zh");
  await assert.rejects(analyzeSession(dir, summary, "zh"), { statusCode: 429 });
  t.mock.timers.tick(30_000);
  await assert.rejects(first, { statusCode: 504 });
  const second = analyzeSession(dir, summary, "en");
  deleteSettings(dir);
  await assert.rejects(second, { statusCode: 504 });
  net.stall = false;
  saveSettings(dir, settings);
  assert.equal((await analyzeSession(dir, summary, "en")).cached, false);
  assert.equal(net.requests.length, 3);
});
