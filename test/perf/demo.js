"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { contextFor, project, withFixture } = require("./fixture.js");

const usage = `Usage: node test/perf/demo.js [--output DIR] [--og FILE] [--readme DIR]

Test dashboard login, usage and pricing with a synthetic local ledger.
Provide --output to save the tested views as PNG screenshots.

Options:
  --output DIR   Save desktop and mobile screenshots.
  --readme DIR   Save reference PNG screenshots in English and Chinese.
  --og FILE      Save a 1200 × 630 PNG of the usage view for link previews.
  -h, --help     Show this help.`;

async function checkStartup(browser, endpoint) {
  const context = await contextFor(browser, endpoint, { colorScheme: "light", serviceWorkers: "block" });
  const css = Promise.withResolvers();
  const script = Promise.withResolvers();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => localStorage.setItem("aiusage.theme", "dark"));
    await page.goto(endpoint.base);
    await page.locator('[data-ready="dashboard"]').waitFor();
    // Routing disables the HTTP cache. Hold each resource across a reload.
    await page.route("**/usage.css", async route => { await css.promise; await route.continue(); });
    await page.route("**/app.js", async route => { await script.promise; await route.continue(); });
    await page.reload({ waitUntil: "commit" });
    await page.locator("#logout").waitFor({ state: "attached" });
    const exposed = () => page.evaluate(() => [...document.querySelectorAll(".skip-link, .topbar")]
      .some(node => node.getClientRects().length > 0));
    assert.equal(await exposed(), false, "unstyled navigation during reload");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    css.resolve();
    await page.waitForFunction(() => document.querySelector("link[data-view=usage]")?.sheet);
    assert.equal(await exposed(), false, "untranslated navigation before script startup");
    script.resolve();
    await page.locator('[data-ready="dashboard"]').waitFor();
    assert.equal(await page.locator("#logout").isVisible(), true);
    assert.equal(await page.locator("#logout").textContent(), "Sign out");
    await page.route("**/usage.css", route => route.abort());
    await page.reload();
    await page.locator("#boot-error").waitFor();
    assert.equal(await exposed(), false, "navigation exposed after stylesheet failure");
  } finally {
    css.resolve();
    script.resolve();
    await context.close();
  }
}

async function checkLayout(page, name) {
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(fits, name + " overflows the viewport");
}

async function checkPageRefresh(page, view, ...paths) {
  const control = view === "usage" ? "#refresh-usage" : `#${view} [data-page-refresh]`;
  const requests = [];
  function record(request) {
    if (new URL(request.url()).pathname.startsWith("/api/v1/")) requests.push(request);
  }
  page.on("request", record);
  try {
    await page.locator(control).click();
    await page.locator(control + ":enabled").waitFor();
    assert.deepEqual(requests.map(request => request.method() + " " + new URL(request.url()).pathname).sort(),
      paths.map(path => "GET /api/v1/" + path).sort(), view + " refresh must only read its own data");
    return requests.map(request => new URL(request.url()).searchParams);
  } finally {
    page.off("request", record);
  }
}

async function checkReportDates(browser, endpoint) {
  const context = await contextFor(browser, endpoint, { locale: "zh-CN", serviceWorkers: "block" });
  try {
    for (const view of ["tasks", "tools"]) {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const id = suffix => page.locator("#" + view + "-" + suffix);
      const preset = value => page.locator(`[data-${view.slice(0, -1)}-preset="${value}"]`);
      const query = async (action, expected) => {
        const [response] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === "/api/v1/" + view),
          action(),
        ]);
        assert.deepEqual(Object.fromEntries(new URL(response.url()).searchParams), expected);
        const data = await response.json();
        const range = data.range ?? data;
        const selected = expected.preset ? preset(expected.preset).and(page.locator("[aria-pressed=true]"))
          : id("date-custom").and(page.locator("[data-selected]"));
        await selected.waitFor();
        return range;
      };
      const initial = await query(() => page.goto(endpoint.base + "#" + view), { preset: "7d" });
      await id("as-of time").waitFor();
      assert.equal(await id("as-of time").getAttribute("datetime"), initial.lastSync);
      assert.deepEqual(await id("presets button").allTextContents(),
        ["今天", "最近 24 小时", "最近 7 天", "最近 30 天", "最近 90 天", "自定义"]);
      const day = offset => new Date(Date.parse(initial.today) + offset * 86_400_000).toISOString().slice(0, 10);
      assert.equal(initial.from, day(-6));
      for (const [value, start, end] of [["today", 0, 0], ["24h", -1, 0], ["30d", -29, 0], ["90d", -89, 0]]) {
        const { from, to } = await query(() => preset(value).click(), { preset: value });
        if (value === "24h") assert.ok([day(-1), day(0)].includes(from) && to === day(0));
        else assert.deepEqual([from, to], [day(start), day(end)]);
      }
      assert.ok(await id("next").isDisabled());
      await query(() => id("previous").click(), { from: day(-179), to: day(-90) });
      await query(() => id("next").click(), { preset: "90d" });
      await id("date-custom").click();
      const apply = () => id("custom-dates button").click();
      await id("date-end").fill(day(-90));
      await apply();
      await id("date-error").waitFor();
      await id("date-start").fill(day(-180));
      await apply();
      await id("date-error").waitFor();
      assert.match(await id("date-error").textContent(), /90/);
      await id("date-start").fill(day(-179));
      await query(apply, { from: day(-179), to: day(-90) });
      assert.ok(await id("custom-dates").isHidden());
      await page.setViewportSize({ width: 320, height: 780 });
      await checkLayout(page, view + " filters");
      await page.close();
    }
  } finally {
    await context.close();
  }
}

async function checkRankFooters(browser, endpoint, output) {
  const { renderUsagePanel } = require("../../dashboard/usage-panel.js");
  const context = await contextFor(browser, endpoint, { serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const date = "2026-12-20";
    const sources = Array.from({ length: 7 }, (_, i) => {
      const usage = { totalTokens: 80_000_000 - i * 10_000_000, costUSD: 1, costPartial: false };
      const name = ["Codex", "Antigravity", "Claude Code", "DSH", "Kimi Work", "ZCode", "OpenCode"][i];
      const model = "example-model-" + i;
      const tool = { id: "agent-" + i, name, ...usage, modelTokens: { [model]: usage.totalTokens },
        platformTokens: { orca: usage.totalTokens }, platformModels: new Map([["orca", new Map([[model, usage]])]]) };
      return { id: "device-" + i, name: "Device " + i, state: "ready", ...usage, tools: [tool], daily: [{ date, ...usage }] };
    });
    await page.route("**/api/v1/usage?format=panel*", route => {
      const language = new URL(route.request().url()).searchParams.get("lang");
      return route.fulfill({ json: renderUsagePanel({ from: date, to: date, today: date, timezone: "UTC", sources }, { language }) });
    });
    await page.goto(endpoint.base + "#usage");
    const ranks = page.locator("#usage-breakdown");
    await ranks.locator("#model-rank-more summary").waitFor();
    for (const summary of await ranks.locator(".rank-more summary").all()) await summary.click();
    for (const width of [1280, 2560, 390]) {
      await page.setViewportSize({ width, height: width === 2560 ? 1440 : 900 });
      await checkLayout(page, "Expanded rankings at " + width);
      if (output) await ranks.screenshot({ path: path.join(output, "ranks-" + width + ".png") });
      const details = ranks.locator(".rank-more[open]");
      assert.equal(await details.count(), 4);
      for (const detail of await details.all()) {
        const summary = detail.locator("summary");
        const rows = detail.locator("ul, dl");
        const box = await rows.boundingBox();
        assert.ok((await summary.boundingBox()).y >= box.y + box.height - 1, "Collapse follows the last row");
        assert.match(await summary.innerText(), /Collapse/);
        if (await detail.locator("dl").count()) {
          assert.match(await summary.innerText(), /\$7\.00/);
        } else {
          assert.equal((await summary.innerText()).trim(), "Collapse");
          const { arrows, gap } = await detail.evaluate(el => {
            const items = [...el.parentElement.querySelectorAll("li")];
            const arrows = items.map(item => getComputedStyle(item.querySelector(".usage-chevron")).transform);
            const bounds = items.map(item => item.getBoundingClientRect());
            return { arrows, gap: (bounds[4].top - bounds[3].bottom) - (bounds[3].top - bounds[2].bottom) };
          });
          assert.ok(Math.abs(gap) < 1, "No extra gap between the fourth and fifth entries");
          assert.equal(arrows.length, 7);
          assert.equal(new Set(arrows).size, 1, "Expanded session links still point right");
        }
      }
    }
    await ranks.locator("#model-rank-summary").press("Space");
    await ranks.locator("#model-rank-rest").waitFor({ state: "hidden" });
    assert.match(await ranks.locator("#model-rank-summary").innerText(), /Other \(3\)/);
    await ranks.locator("#tool-rank-rest button").first().click();
    await page.locator("#sessions").waitFor();
  } finally {
    await context.close();
  }
}

async function checkOrcaSessions(browser, endpoint, output) {
  const context = await contextFor(browser, endpoint, { serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(endpoint.base);
    const panel = page.locator("#usage-breakdown > #platform-comparison");
    await panel.waitFor();
    assert.equal(await panel.locator("h2").innerText(), "Cross-platform agents");
    assert.equal(await panel.locator("h3").innerText(), "Orca");
    assert.equal(await panel.locator(".rank-item").count(), 1);
    const summary = panel.locator("details summary");
    const models = panel.locator("details dl");
    assert.match(await summary.innerText(), /Model breakdown.*\$/s);
    assert.equal(await models.isVisible(), false);
    await summary.click();
    assert.match(await models.innerText(), /GPT-5.4 mini.*100%.*Token.*\$/s);
    for (const [language, width] of [["zh-CN", 1280], ["en", 2560]]) {
      await page.setViewportSize({ width, height: width === 1280 ? 900 : 1440 });
      await page.locator("#appearance summary").click();
      await page.locator("#language").selectOption(language);
      await page.locator("#language").press("Escape");
      await summary.getByText(language === "en" ? "Collapse" : "收起", { exact: true }).waitFor();
      assert.match(await summary.innerText(), /\$/);
      assert.ok(await models.isVisible());
      await checkLayout(page, "Orca models at " + width);
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (output) await panel.screenshot({ path: path.join(output, "orca-" + width + ".png") });
    }
    await summary.press("Enter");
    assert.equal(await models.isVisible(), false);
    assert.doesNotMatch(await page.locator("#usage-breakdown").innerText(), /Entry points|Other or unknown/);
    await panel.locator('[data-session-platform="orca"][data-session-id="codex"]').click();
    await page.locator("#sessions .session-row .session-entry-badge").first().waitFor();
    const facet = name => page.locator(`#session-facets [data-session-control="${name}"]`);
    assert.equal(await facet("entryPoint").inputValue(), "orca");
    assert.equal(await facet("agent").inputValue(), "codex");
    assert.equal(await page.locator("#sessions .session-row:not(:has(.session-entry-badge))").count(), 0);
    assert.equal(await facet("entryPoint").locator('option[value="other"]').count(), 0);
    await facet("entryPoint").selectOption("");
    await page.locator("#sessions .session-row:not(:has(.session-entry-badge))").first().waitFor();
    assert.ok(await page.locator("#sessions .session-row .session-entry-badge").count() > 0);
    await page.locator('#nav a[href="#usage"]').click();
    await panel.waitFor();
    await page.locator("#usage-device").selectOption({ label: "MacBook Air" });
    await panel.waitFor({ state: "hidden" });
    assert.ok(await page.locator("#tool-comparison").isVisible());
  } finally {
    await context.close();
  }
}

async function checkShareReport(page, endpoint, output) {
  const share = page.locator('[data-action="share"]');
  const sheet = page.locator(".mobile-sheet");
  const canvas = sheet.locator(".share-card");
  const outbound = [];
  page.on("request", req => {
    if (req.method() !== "GET" || new URL(req.url()).origin !== new URL(endpoint.base).origin) outbound.push(req.method());
  });
  await share.tap();
  await canvas.waitFor();
  assert.match(await canvas.getAttribute("aria-label"), /7 days.*65 M Token.*GPT-5.4.*github\.com\/koven2049\/abacat/);
  assert.doesNotMatch(await canvas.getAttribute("aria-label"), /MacBook|Mac mini|Studio|https?:\/\/127|\$/);
  const { encode } = require("../../dashboard/vendor/uqr.cjs");
  const matrix = encode("https://github.com/koven2049/abacat", { ecc: "Q", border: 4 }).data;
  const pixels = await canvas.evaluate((el, size) => {
    const ctx = el.getContext("2d");
    const cell = Math.floor(248 / size);
    return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) =>
      ctx.getImageData(el.width - 70 - (size - col) * cell + 3, el.height - 275 + row * cell + 3, 1, 1).data[0] < 100));
  }, matrix.length);
  assert.deepEqual(pixels, matrix.map(row => row.map(Boolean)));
  const [download] = await Promise.all([page.waitForEvent("download"), sheet.locator("a[download]").tap()]);
  assert.match(download.suggestedFilename(), /^abacat-\d{4}-\d{2}-\d{2}\.png$/);
  if (output) {
    await download.saveAs(path.join(output, "report.png"));
    await page.screenshot({ path: path.join(output, "mobile-share.png") });
  }
  await sheet.locator('[data-action="close-sheet"]').tap();
  await page.evaluate(() => {
    const supported = ({ files }) => files?.length === 1 && files[0].type === "image/png";
    Object.defineProperties(navigator, {
      canShare: { value: supported },
      share: { value: async payload => {
        window.sharedFileOnly = supported(payload) && Object.keys(payload).length === 1;
        throw new DOMException("Cancelled", "AbortError");
      } },
    });
  });
  await page.locator('[data-action="menu"]').tap();
  await page.locator("#language").selectOption("zh-CN");
  await page.locator("html[lang=zh-CN] .mobile-nav").waitFor();
  await share.tap();
  await canvas.waitFor();
  assert.match(await canvas.getAttribute("aria-label"), /近 7 天.*65 M Token/);
  for (const width of [320, 390, 1280, 2560]) {
    await page.setViewportSize({ width, height: width < 390 ? 568 : width < 1280 ? 844 : 1000 });
    assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
    if (output) await sheet.screenshot({ path: path.join(output, "mobile-share-zh-" + width + ".png") });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  if (output) {
    const [zh] = await Promise.all([page.waitForEvent("download"), sheet.locator("a[download]").tap()]);
    await zh.saveAs(path.join(output, "report-zh.png"));
  }
  await sheet.locator(".share-actions button").tap();
  assert.equal(await page.evaluate(() => window.sharedFileOnly), true);
  assert.equal(await sheet.locator("a[download]").isVisible(), true);
  assert.deepEqual(outbound, []);
  await page.keyboard.press("Escape");
}

async function checkMobileOrca(browser, endpoint, output) {
  const context = await contextFor(browser, endpoint, { viewport: { width: 390, height: 844 },
    isMobile: true, hasTouch: true, serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(endpoint.base);
    await page.locator('[data-action="period"][data-value="7d"]').tap();
    await checkShareReport(page, endpoint, output);
    const panel = page.locator(".mobile-platforms");
    const summary = panel.locator("summary");
    assert.match(await summary.innerText(), /Orca.*Token.*\$/s);
    await summary.tap();
    assert.match(await panel.locator("tbody").innerText(), /GPT-5.4 mini.*100.*%.*\$/s);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await checkLayout(page, "Mobile Orca at " + width);
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
      if (output) await panel.screenshot({ path: path.join(output, "mobile-orca-" + width + ".png") });
    }
    await page.locator('[data-action="details"]').tap();
    await panel.locator("details[open]").waitFor();
    await panel.locator('[data-action="platform-sessions"]').tap();
    await page.locator(".session-row .session-entry-badge").first().waitFor();
    const facet = page.locator('[data-session-control="entryPoint"]');
    assert.equal(await facet.inputValue(), "orca");
    assert.equal(await page.locator(".session-row:not(:has(.session-entry-badge))").count(), 0);
    await checkLayout(page, "Mobile Orca sessions");
    if (output) await page.screenshot({ path: path.join(output, "mobile-platform-filter.png") });
    await facet.selectOption("");
    await page.locator(".session-row:not(:has(.session-entry-badge))").first().waitFor();
  } finally {
    await context.close();
  }
}

async function checkLinkedDesktopDates(browser, endpoint) {
  const context = await contextFor(browser, endpoint, { serviceWorkers: "block" });
  const endpoints = { usage: "usage", compare: "usage", sessions: "usage/sessions", tools: "tools", tasks: "tasks" };
  const prefixes = { usage: "usage", compare: "compare", sessions: "session", tools: "tools", tasks: "tasks" };
  const attributes = { usage: "data-preset", compare: "data-compare-preset", sessions: "data-session-preset", tools: "data-tool-preset", tasks: "data-task-preset" };
  try {
    // A second click can navigate away before the very first filter's script arrives.
    const fast = await context.newPage();
    fast.setDefaultTimeout(8000);
    const bundle = Promise.withResolvers();
    try {
      await fast.route("**/usage-app.js", async route => { await bundle.promise; await route.continue(); });
      await fast.goto(endpoint.base);
      const loading = fast.waitForRequest("**/usage-app.js");
      await fast.locator('[data-preset="90d"]').click();
      await loading;
      await fast.locator('#nav a[href="#tasks"]').click();
      bundle.resolve();
      await fast.locator('#tasks[data-ready="tasks"] [data-task-preset="90d"][aria-pressed=true]').waitFor();
    } finally {
      bundle.resolve();
      await fast.close();
    }
    for (const entry of ["usage", "tools", "tasks"]) {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const nav = view => () => page.locator(`#nav a[href="#${view}"]`).click();
      const preset = (view, value) => page.locator(`#${view} [${attributes[view]}="${value}"]`);
      const custom = view => page.locator(view === "usage" ? "#date-custom" : `#${prefixes[view]}-date-custom`);
      const requests = [];
      page.on("request", request => requests.push(new URL(request.url())));
      let today;
      const day = offset => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);
      const check = async (view, action, value, start, end = 0, device = null) => {
        const pathname = "/api/v1/" + endpoints[view];
        const requestIndex = requests.length;
        const [request] = await Promise.all([
          page.waitForRequest(request => new URL(request.url()).pathname === pathname),
          action(),
        ]);
        const checkQuery = ({ searchParams: params }) => {
          const expected = value ?? [day(start), day(end)];
          const actual = params.get("preset") ?? [params.get("from"), params.get("to")];
          assert.deepEqual(actual,
            view === "sessions" && Array.isArray(actual) ? [day(start), day(end)] : expected,
            `${entry} entry → ${view} request (expected ${expected})`);
          assert.equal(params.get("device"), device, `${view} request device`);
        };
        if (today) checkQuery(new URL(request.url()));
        const response = await request.response();
        assert.ok(response?.ok(), `${view} date request failed`);
        const data = await response.json();
        const range = data.range ?? data.scope ?? data;
        today ??= range.today;
        const [from, to] = [day(start), day(end)];
        if (value === "24h") assert.ok([day(-1), day(0)].includes(range.from) && range.to === day(0));
        else if (view !== "sessions" || data.scope) assert.deepEqual([range.from, range.to], [from, to]);
        const selected = value ? preset(view, value).and(page.locator("[aria-pressed=true]"))
          : custom(view).and(page.locator("[data-selected]"));
        await selected.waitFor();
        assert.deepEqual(await page.locator(`#${view} [${attributes[view]}][aria-pressed=true]`)
          .evaluateAll((buttons, attr) => buttons.map(button => button.getAttribute(attr)), attributes[view]),
          value ? [value] : []);
        const label = value === "24h" ? "Last 24 hours" : (from === to ? from : `${from} – ${to.slice(from.slice(0, 4) === to.slice(0, 4) ? 5 : 0)}`)
          .replaceAll("-", "/");
        await page.locator(`#${prefixes[view]}-period`).and(page.getByText(label, { exact: true })).waitFor();
        for (const url of requests.slice(requestIndex).filter(url => url.pathname === pathname)) checkQuery(url);
      };
      await check(entry, () => page.goto(endpoint.base + "#" + entry), "7d", -6);
      if (entry !== "usage") {
        await check(entry, () => preset(entry, "30d").click(), "30d", -29);
        if (entry === "tools") {
          await check("tools", () => page.locator("#tools-previous").click(), null, -59, -30);
          await check("sessions", nav("sessions"), null, -59, -30);
        } else await check("sessions", nav("sessions"), "30d", -29);
        assert.ok(requests.every(url => url.pathname !== "/api/v1/usage"), `${entry} entry loaded usage`);
        await page.close();
        continue;
      }
      await check("usage", () => preset("usage", "24h").click(), "24h", -1);
      assert.equal(await page.locator('#usage [data-preset="24h"]').innerText(), "Last 24 hours");
      for (const view of ["compare", "sessions", "tools", "tasks", "usage"]) {
        await check(view, nav(view), "24h", -1);
      }
      await check("usage", () => preset("usage", "90d").click(), "90d", -89);
      await check("sessions", nav("sessions"), "90d", -89);
      const sessionDevice = page.locator("#session-device");
      const device = await sessionDevice.locator("option").filter({ hasText: "Mac mini" }).getAttribute("value");
      await check("sessions", () => sessionDevice.selectOption(device), "90d", -89, 0, device);
      await check("tools", nav("tools"), "90d", -89);
      await check("tasks", nav("tasks"), "90d", -89);
      await custom("tasks").click();
      await page.locator("#tasks-date-start").fill(day(-15));
      await page.locator("#tasks-date-end").fill(day(-9));
      await check("tasks", () => page.locator("#tasks-custom-dates button").click(), null, -15, -9);
      await check("usage", nav("usage"), null, -15, -9);
      await check("tools", nav("tools"), null, -15, -9);
      await check("sessions", nav("sessions"), null, -15, -9, device);
      assert.equal(await sessionDevice.inputValue(), device);
      await check("sessions", () => page.locator("#session-date-previous").click(), null, -22, -16, device);
      await check("tasks", nav("tasks"), null, -22, -16);
      await check("tasks", () => preset("tasks", "30d").click(), "30d", -29);
      await check("sessions", nav("sessions"), "30d", -29, 0, device);
      await page.close();
    }
  } finally {
    await context.close();
  }
}

async function checkUsageComparison(browser, endpoint, output) {
  const context = await contextFor(browser, endpoint, { serviceWorkers: "block" });
  const usageRequest = format => request => {
    const { pathname, searchParams } = new URL(request.url());
    return pathname === "/api/v1/usage" && searchParams.get("format") === format;
  };
  const compareReady = '#compare[data-ready="compare"]';
  const bundle = Promise.withResolvers();
  try {
    const direct = await context.newPage();
    direct.setDefaultTimeout(8000);
    const requests = [];
    direct.on("request", request => requests.push(request));
    await direct.goto(endpoint.base + "#compare");
    await direct.locator(compareReady + " .plot svg").first().waitFor();
    const first = requests.filter(usageRequest("compare"));
    assert.equal(first.length, 1);
    assert.equal(new URL(first[0].url()).searchParams.get("preset"), "7d");
    assert.ok(!requests.some(usageRequest("panel")), "Compare entry fetched the usage panel");
    for (const [width, height] of [[1280, 900], [2560, 1440]]) {
      await direct.setViewportSize({ width, height });
      await checkLayout(direct, "Usage comparison at " + width);
      await capture(direct, output, "compare-" + width);
    }
    const compare = direct.locator(compareReady);
    const plot = compare.locator(".plot");
    await plot.focus();
    await plot.press("ArrowLeft");
    await plot.locator(".tip").waitFor();
    assert.ok((await plot.locator(".compare-chart-status").textContent()).includes("GPT-5.4"));
    await plot.press("Escape");
    await plot.locator(".tip").waitFor({ state: "hidden" });
    await compare.locator('[data-do="view"][data-val="share"]').click();
    assert.match(await plot.locator("text").first().textContent(), /Share/);
    const leader = compare.locator("tbody tr").first();
    const share = await leader.locator("td").nth(3).innerText();
    await leader.locator(".name").click();
    assert.equal(await compare.locator(".legend .key").count(), 1);
    assert.equal(await leader.locator("td").nth(3).innerText(), share, "Isolation changed the denominator");
    await compare.locator('[data-do="reset"]').click();
    await compare.locator('[data-do="sort"][data-val="total"]').click();
    assert.equal(await compare.locator('th[aria-sort="ascending"]').count(), 1);
    await compare.locator("#compare-find").fill("Claude");
    assert.equal(await compare.locator("tbody tr").count(), 1);
    const [comparison] = await checkPageRefresh(direct, "compare", "usage");
    assert.equal(comparison.get("format"), "compare");
    assert.equal(await compare.locator("#compare-find").inputValue(), "Claude");
    assert.equal(await compare.locator("tbody tr").count(), 1);
    const [download] = await Promise.all([direct.waitForEvent("download"), compare.locator('[data-do="export"]').click()]);
    const csv = fs.readFileSync(await download.path(), "utf8");
    assert.match(csv, /Claude Opus/);
    assert.doesNotMatch(csv, /GPT-5/);
    await download.delete();
    await compare.locator('[data-do="mode"][data-val="agent"]').click();
    await compare.locator("#compare-metric").selectOption("calls");
    await compare.locator('[data-do="filter"]').click();
    await compare.locator('#compare-choices input[value="GPT-5.4"]').check();
    await compare.locator("#compare-apply").click();
    assert.equal(await compare.locator("#compare-metric").inputValue(), "tokens");
    assert.equal(await compare.locator("tbody tr").count(), 1);
    await compare.locator('[data-do="mode"][data-val="device"]').click();
    await compare.locator("#compare-metric").selectOption("cost");
    await compare.locator('[data-do="clear"]').click();
    await compare.locator('[data-do="mode"][data-val="model"]').click();
    await compare.locator("#compare-by").selectOption("family");
    assert.equal(await compare.locator("tbody tr").count(), 3);
    await compare.locator('[data-do="view"][data-val="amount"]').click();
    await compare.locator("#compare-metric").selectOption("tokens");
    const selectPeriod = async (preset) => {
      await direct.locator(`[data-compare-preset="${preset}"]`).click();
      await compare.locator(`[data-compare-preset="${preset}"][aria-pressed="true"]`).waitFor();
      await plot.locator("svg").first().waitFor();
    };
    for (const preset of ["today", "24h"]) {
      await selectPeriod(preset);
      assert.equal(await compare.locator("thead th").count(), 4, "Single dates must omit full-day growth");
      for (const width of [1280, 2560, 390]) {
        await direct.setViewportSize({ width, height: width === 2560 ? 1440 : 900 });
        await direct.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await checkLayout(direct, "Hourly comparison at " + width);
        const ticks = await plot.locator("text").evaluateAll(nodes =>
          nodes.filter(n => /^\d\d:\d\d$/.test(n.textContent))
            .map(n => ({ label: n.textContent, ...n.getBoundingClientRect().toJSON() })));
        if (preset === "today") assert.deepEqual([ticks[0].label, ticks.at(-1).label], ["00:00", "23:00"]);
        else assert.equal(parseInt(ticks.at(-1).label), (parseInt(ticks[0].label) + 23) % 24);
        assert.ok(ticks.every((tick, i) => !i || tick.left > ticks[i - 1].right), "Comparison labels at " + width);
        if (preset === "today" && width >= 1280) assert.deepEqual(ticks.map(t => t.label), ["00:00", "04:00", "08:00", "12:00", "16:00", "20:00", "23:00"]);
        await capture(direct, output, `compare-${preset}-${width}`);
      }
    }
    await direct.setViewportSize({ width: 1280, height: 900 });
    const [rollingExport] = await Promise.all([direct.waitForEvent("download"), compare.locator('[data-do="export"]').click()]);
    assert.match(rollingExport.suggestedFilename(), /-24h-/);
    assert.match(fs.readFileSync(await rollingExport.path(), "utf8").split("\n")[0], /Last 24 hours/);
    await rollingExport.delete();
    await compare.locator("#compare-metric").selectOption("cost");
    assert.equal(await plot.locator("text").first().textContent(), "Cum. USD");
    await selectPeriod("30d");
    assert.equal(await compare.locator("#compare-window").inputValue(), "full");
    await compare.locator("#compare-window").selectOption("last7");
    await compare.locator("#compare-bucket").selectOption("week");
    await selectPeriod("90d");
    assert.equal(await compare.locator("#compare-window").inputValue(), "full");
    assert.equal(await compare.locator("#compare-bucket").inputValue(), "day");
    await direct.close();

    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.route("**/usage-app.js", async route => { await bundle.promise; await route.continue(); });
    const resources = [];
    page.on("request", request => resources.push(request.url()));
    await page.goto(endpoint.base);
    await page.locator('#usage[data-ready="dashboard"]').waitFor();
    assert.ok(!resources.some(url => /(?:desktop-compare|compare-(?:math|charts))\.mjs|compare\.css|format=compare/.test(url)),
      "Usage entry fetched comparison resources");
    const device = page.locator("#usage-device");
    const id = await device.locator("option").filter({ hasText: /^MacBook Air$/ }).getAttribute("value");
    await page.locator('#usage [data-preset="90d"]').click();
    await device.selectOption(id);
    const comparing = page.waitForRequest(usageRequest("compare"));
    await page.locator('#nav a[href="#compare"]').click();
    bundle.resolve();
    assert.equal(new URL((await comparing).url()).searchParams.get("preset"), "90d");
    const chip = page.locator(compareReady + ' .chip[data-val="device"]').filter({ hasText: "MacBook Air" });
    await chip.waitFor();
    const usageLink = page.locator('#nav a[href="#usage"]');
    const [selected] = await Promise.all([page.waitForRequest(usageRequest("panel")), usageLink.click()]);
    assert.equal(new URL(selected.url()).searchParams.get("device"), id);
    await page.locator("#usage-data").waitFor();
    assert.equal(await device.inputValue(), id);
    await page.locator('#nav a[href="#compare"]').click();
    await chip.click();
    const [cleared] = await Promise.all([page.waitForRequest(usageRequest("panel")), usageLink.click()]);
    assert.equal(new URL(cleared.url()).searchParams.has("device"), false);
    assert.equal(new URL(cleared.url()).searchParams.get("preset"), "90d");
    await page.locator("#usage-data").waitFor();
    assert.equal(await device.inputValue(), "");
  } finally {
    bundle.resolve();
    await context.close();
  }
}

async function checkHeader(page, language, width) {
  const layout = await page.evaluate(() => {
    const bar = document.querySelector(".topbar-inner").getBoundingClientRect();
    const items = document.querySelectorAll(".topbar .brand, #nav a, .topbar-actions .button");
    const boxes = Array.from(items, item => item.getBoundingClientRect()).filter(box => box.width);
    const rows = new Map();
    for (const box of boxes) {
      const y = Math.round(box.top + box.height / 2);
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push(box);
    }
    const lines = Array.from(rows.values());
    return {
      fits: lines.every(line => line.every((box, i) => box.left >= bar.left - 1 && box.right <= bar.right + 1 &&
        (!i || box.left >= line[i - 1].right - 1))),
      counts: lines.map(line => line.length)
    };
  });
  const name = `Header in ${language} at ${width}px`;
  assert.ok(layout.fits, name + " has overlapping or overflowing controls");
  if (width <= 390) assert.deepEqual(layout.counts, [3, 3, 3, 3], name);
  else if (width === 929 && language === "en") assert.deepEqual(layout.counts, [4, 9], name);
  else assert.deepEqual(layout.counts, [13], name);
}

async function checkCacheRing(page, cache) {
  const ring = cache.locator(".cache-view-ring svg");
  const tip = cache.locator(".cache-view-tip");
  const row = cache.locator(".cache-view-row").first();
  const name = await row.locator(".cache-view-name strong").textContent();
  const amount = await row.locator(".cache-view-volume strong").getAttribute("title");
  const share = await row.locator(".cache-view-volume small").textContent();
  const box = await ring.boundingBox();
  await ring.hover({ position: { x: box.width * .6, y: box.height * .115 } });
  await tip.waitFor();
  for (const value of [name, amount, share]) assert.ok((await tip.innerText()).includes(value));
  await page.keyboard.press("Escape");
  await tip.waitFor({ state: "hidden" });
  await page.mouse.move(1, 1);
  await row.focus();
  await tip.waitFor();
  assert.ok((await tip.innerText()).includes(amount));
  await page.keyboard.press("Escape");
  await tip.waitFor({ state: "hidden" });
}

async function checkBrand(page, dark = false) {
  // A wake-lock response can replace the mobile header. Read its styles in one turn.
  const mark = await page.evaluate(async () => {
    const visible = [...document.querySelectorAll(".brand")].filter(el => el.checkVisibility({ visibilityProperty: true }));
    if (visible.length !== 1) throw Error("Expected one visible dashboard brand");
    const [brand] = visible;
    const style = getComputedStyle(brand, "::before");
    const size = Math.min(parseFloat(style.width), parseFloat(style.height));
    const image = new Image();
    const url = style.backgroundImage.match(/^url\("(.+)"\)$/);
    if (!url) throw Error("Missing dashboard logo");
    image.src = url[1];
    await image.decode();
    return { file: new URL(image.src).pathname.split("/").at(-1), size };
  });
  assert.equal(mark.file, dark ? "favicon-dark.svg" : "favicon.svg");
  assert.ok(mark.size >= 28, "The cat logo must remain visible on narrow screens");
}

async function checkUsageCharts(page, minWidth) {
  await page.waitForFunction(({ minWidth }) => ["cost", "token"].every((name) => {
    const plot = document.getElementById(`${name}-chart`);
    const label = document.getElementById(`${name}-chart-value`);
    if (!plot || plot.getBoundingClientRect().width <= minWidth || !label?.textContent?.trim()) return false;
    if (plot.localName === "canvas") {
      const { width, height } = plot;
      if (width <= minWidth || height <= 0) return false;
      const pixels = plot.getContext("2d").getImageData(0, 0, width, height).data;
      for (let alpha = 3; alpha < pixels.length; alpha += 4) {
        if (pixels[alpha]) return true;
      }
      return false;
    }
    if (plot.localName !== "svg") return false;
    return Array.from(plot.querySelectorAll("[data-chart-series], .chart-token-bar, .chart-cost-line")).some((series) => {
      const { width, height } = series.getBBox();
      return width > 0 && height > 0 && series.getBoundingClientRect().width > 0 &&
        getComputedStyle(series).visibility === "visible";
    });
  }), { minWidth });
  for (const [id, title] of [["#token-chart", "Daily tokens"], ["#cost-chart", "Cumulative estimate"]]) {
    const chart = page.locator(id);
    assert.equal(await chart.getAttribute("tabindex"), "0");
    assert.equal(await page.getByRole("img", { name: title, exact: true }).count(), 1);
  }
}

async function checkUsageTypography(page) {
  const viewport = page.viewportSize();
  await page.locator('[data-preset="90d"]').click();
  await page.locator('[data-preset="90d"][aria-pressed="true"]').waitFor();
  await page.locator("#daily-details summary").click();
  for (const width of [320, 390, 1280, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    await checkLayout(page, "Usage " + width);
    if (width === 320) {
      const table = page.locator("#daily-details .table-scroll");
      if (await table.evaluate(el => el.scrollWidth > el.clientWidth)) {
        await table.press("ArrowRight");
        await page.waitForFunction(() => document.querySelector("#daily-details .table-scroll").scrollLeft > 0);
      }
    }
    const errors = await page.evaluate(() => {
      const errors = [];
      for (const plot of document.querySelectorAll(".plot-body")) {
        const bounds = plot.getBoundingClientRect();
        let right = bounds.left;
        for (const label of plot.querySelectorAll("text")) {
          const box = label.getBoundingClientRect();
          if (!box.width) continue;
          const matrix = label.getScreenCTM();
          if (Math.abs(matrix.a - matrix.d) > 0.01 || box.left < right - 1 ||
              box.right > bounds.right + 1 || box.bottom > bounds.bottom + 1) errors.push(label.textContent);
          right = box.right;
        }
        const ticks = plot.querySelectorAll(".chart-scale span");
        const grid = plot.querySelectorAll(".chart-grid");
        if (!ticks.length || ticks.length !== grid.length || right === bounds.left) errors.push("Missing axis");
        ticks.forEach((tick, index) => {
          const range = document.createRange();
          range.selectNodeContents(tick);
          const box = range.getBoundingClientRect();
          const line = grid[index].getBoundingClientRect();
          if (!box.width || box.left < bounds.left - 1 || box.right > line.left ||
              box.top < bounds.top - 1 || box.bottom > bounds.bottom ||
              Math.abs((box.top + box.bottom) / 2 - line.top) > 3) errors.push(tick.textContent);
        });
      }
      for (const cell of document.querySelectorAll(".source-table td.numeric, .daily-table td, .totals dd")) {
        const range = document.createRange();
        range.selectNodeContents(cell);
        const lines = Array.from(range.getClientRects()).filter(box => box.width > 1 && box.height > 1);
        if (new Set(lines.map(line => Math.round(line.top))).size > 1 && !cell.children.length) {
          errors.push(cell.textContent);
        }
        if (cell.scrollHeight > cell.clientHeight + 1 && cell.matches(".totals dd")) errors.push(cell.id);
      }
      return errors;
    });
    assert.deepEqual(errors, [], "Clipped, stretched or split usage values at " + width);
  }
  await page.setViewportSize(viewport);
  await page.locator("#daily-details summary").click();
  await page.locator('#token-chart [data-chart-index="20"] rect').hover();
  for (const id of ["cost", "token"]) {
    assert.equal(await page.locator(`#${id}-chart .selected-point`).getAttribute("data-chart-index"), "20");
  }
  await page.locator('[data-preset="30d"]').click();
  await page.locator('[data-preset="30d"][aria-pressed="true"]').waitFor();
}

async function checkPriceTypography(page) {
  const viewport = page.viewportSize();
  for (const width of [390, 929, 1280, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    await checkLayout(page, "Prices " + width);
    const contained = await page.locator("#price-pagination .arrow").evaluateAll(buttons =>
      buttons.length === 2 && buttons.every(button => {
        const frame = button.getBoundingClientRect();
        const icon = button.querySelector("span").getBoundingClientRect();
        return icon.width > 0 && icon.left >= frame.left && icon.right <= frame.right &&
          icon.top >= frame.top && icon.bottom <= frame.bottom;
      }));
    assert.ok(contained, "Price arrows must fit their buttons at " + width);
    if (width >= 929) {
      const headers = page.locator(".prices-table thead th");
      assert.ok(await headers.evaluateAll(cells => cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1)),
        "Rate headings overflow at " + width);
      assert.equal(await page.locator(".rate-cell").first().evaluate(cell => getComputedStyle(cell).textAlign), "right");
    }
  }
  await page.setViewportSize(viewport);
  await page.locator("#price-next").click();
  await page.locator("#price-range").filter({ hasText: /^41–/ }).waitFor();
  const [prices] = await checkPageRefresh(page, "prices", "prices");
  assert.equal(prices.get("offset"), "40");
  assert.match(await page.locator("#price-range").innerText(), /^41–/);
  await page.locator("#price-previous").click();
  await page.locator("#price-range").filter({ hasText: /^1–40 / }).waitFor();
}

async function checkChartKeyboard(page) {
  const chart = page.locator("#token-chart");
  const label = page.locator("#token-chart-value");
  const latest = await label.textContent();
  await chart.press("ArrowLeft");
  await page.waitForFunction((last) => document.getElementById("token-chart-value").textContent !== last, latest);
  assert.match(await page.locator("#chart-announcement").textContent(), /\d{4}-\d{2}-\d{2}.*tokens/i);
  if (await chart.evaluate((element) => element.localName === "svg")) {
    assert.equal(await chart.locator(".selected-point").count(), 1);
  }
  await chart.press("End");
  await page.waitForFunction((last) => document.getElementById("token-chart-value").textContent === last, latest);
  await chart.blur();
}

async function checkHourlyCharts(page, output) {
  const viewport = page.viewportSize();
  const chart = page.locator("#token-chart");
  const active = preset => page.locator(`[data-preset="${preset}"][aria-pressed=true]`).waitFor();
  await page.locator('[data-preset="today"]').click();
  await active("today");
  const hour = (await page.locator("#usage-as-of time").getAttribute("datetime")).slice(11, 13);
  assert.equal(await page.locator("#token-chart-title").innerText(), "Hourly tokens");
  assert.equal(await chart.locator(".selected-point").getAttribute("data-hour"), hour + ":00");
  assert.equal(await chart.locator("[data-chart-index]").count(), 24);
  assert.equal(await page.locator("#cost-chart-value").innerText(),
    hour + ":00 · " + await page.locator("#total-cost").innerText());
  assert.equal(await page.locator("#chart-error").isVisible(), false);
  await capture(page, output, "usage-today");
  await page.locator("#date-previous").click();
  await page.locator("#date-custom[data-selected]").waitFor();
  await page.locator("#daily-label").click();
  assert.equal(await page.locator("#daily-rows tr").count(), 24);
  assert.equal(await page.locator("#daily-rows th").last().innerText(), "23:00");
  const total = await page.locator("#daily-rows tr td:first-of-type").evaluateAll(cells =>
    cells.reduce((sum, cell) => sum + Number((cell.title || cell.textContent).replaceAll(",", "")), 0));
  const heading = page.locator("#total-tokens");
  const exact = await heading.locator("[title]").getAttribute("title");
  assert.equal(total, Number(exact.replaceAll(",", "")));
  assert.match(await heading.locator("[title]").innerText(), /^10\.9 M$/);
  await page.locator("#daily-label").click();
  await chart.press("Home");
  await chart.press("ArrowRight");
  assert.match(await page.locator("#chart-announcement").textContent(), /\d{4}-\d{2}-\d{2} 01:00, cumulative/);
  await chart.locator('[data-chart-index="12"] rect').hover();
  for (const key of ["cost", "token"]) {
    assert.match(await page.locator(`#${key}-chart-value`).innerText(), /^12:00 · /);
    assert.equal(await page.locator(`#${key}-chart .selected-point`).count(), 1);
  }
  await chart.press("End");
  await chart.blur();
  for (const language of ["zh-CN", "en"]) {
    await page.locator("#appearance summary").click();
    await page.locator("#language").selectOption(language);
    await page.locator("#language").press("Escape");
    await page.getByRole("img", { name: language === "en" ? "Hourly tokens" : "每小时 Token" }).waitFor();
    for (const width of [320, 390, 929, 1182, 1280, 2560]) {
      await page.setViewportSize({ width, height: width === 2560 ? 1440 : 900 });
      await checkLayout(page, "Hourly usage " + width);
      await checkHeader(page, language, width);
      for (const plot of [chart, page.locator("#cost-chart")]) {
        const ticks = await plot.locator("text:visible").evaluateAll(labels =>
          labels.map(label => ({ label: label.textContent, ...label.getBoundingClientRect().toJSON() })));
        assert.deepEqual([ticks[0].label, ticks.at(-1).label], ["00:00", "23:00"]);
        assert.ok(ticks.every((tick, i) => i === 0 || tick.left > ticks[i - 1].right), "Hourly labels at " + width);
      }
      await capture(page, output, `usage-yesterday-${language}-${width}`);
    }
  }
  await page.setViewportSize(viewport);
  await page.locator("#date-next").click();
  await active("today");
  await page.locator('[data-preset="24h"]').click();
  await active("24h");
  assert.equal(await page.locator("#usage-period").innerText(), "Last 24 hours");
  assert.equal(await chart.locator("[data-chart-index]").count(), 24);
  await capture(page, output, "usage-24h");
  assert.equal(await page.locator("#daily-label").innerText(), "Hourly breakdown");
}

async function capture(page, output, name) {
  if (output) await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
}

async function checkToolsEvidence(page, output) {
  const toolsUrl = new URL("/api/v1/tools?preset=90d", page.url());
  const response = await page.request.get(toolsUrl.href);
  assert.ok(response.ok(), "Tools API must accept the 90-day preset");
  const report = await response.json();
  const date = new Date(report.range.to);
  date.setUTCDate(date.getUTCDate() - 10);
  const day = date.toISOString().slice(0, 10);
  const sessionsUrl = new URL(`/api/v1/usage/sessions?from=${day}&to=${day}&cache=counts`, page.url());
  const { sessions } = await (await page.request.get(sessionsUrl.href)).json();
  const evidence = sessions.find(({ agentId }) => agentId === "codex");
  assert.ok(evidence, "The fixture needs older evidence outside the default 7 days");
  const { deviceId, agentId, id } = evidence;
  const project = { id: "fixture-project", name: "Fixture project" };
  const suggestion = {
    actionKey: "large-tool-output:fixture", ruleId: "large-tool-output", targetName: "fixture",
    priority: "P0", title: { zh: "夹具建议", en: "Fixture suggestion" },
    sessionKeys: [id],
  };
  const ranks = {
    mcpServers: [{ server: "fixture", calls: 3, errors: 0, retryCalls: 0, totalBytes: 36_000,
      p90Bytes: 12_000, top5Share: 1, sessions: 1, tools: [] }],
    skills: [
      { name: "Measured", explicitCalls: 1, inferredCalls: 0, assocRequests: 1, assocTokens: 0, sessions: 1 },
      { name: "Unknown", explicitCalls: 1, inferredCalls: 0, assocRequests: null, assocTokens: null, sessions: 1 },
    ],
    builtins: [],
  };
  const routeTools = /\/api\/v1\/tools\?/;
  await page.route(routeTools, async route => {
    const { searchParams } = new URL(route.request().url());
    const qualified = searchParams.get("device") === deviceId &&
      searchParams.get("agent") === agentId;
    const diagnosed = searchParams.get("diagnose") === "1";
    await route.fulfill({ json: {
      ...report, range: { ...report.range, preset: searchParams.get("preset") },
      diagnosed,
      filters: { ...report.filters, projects: [project] },
      summary: { ...report.summary, totalToolCalls: 3, mcpServers: 1, skills: 2 },
      recommendations: diagnosed ? { top: [
        { ...suggestion, sessionKeys: qualified ? suggestion.sessionKeys : [] },
        { ...suggestion, actionKey: "missing-evidence:fixture", sessionKeys: [] },
      ], additional: [], dismissed: [] } : null,
      rankings: ranks,
    } });
  });
  try {
    await page.locator('#nav a[href="#tools"]').click();
    await page.locator("#tools-rankings tbody tr").waitFor();
    assert.equal(await page.locator("#tools-summary div").first().locator("b").textContent(), "3");
    assert.equal(await page.locator("[data-rec-session]").count(), 0);
    const preset = page.locator('[data-tool-preset="90d"]');
    const pending = page.waitForRequest(request => new URL(request.url()).searchParams.get("preset") === "90d");
    await preset.click();
    await pending;
    await page.locator('[data-tool-preset="90d"][aria-pressed=true]').waitFor();
    await page.locator('[data-rank-tab="skills"]').click();
    const measured = page.locator("#tools-rankings tr").filter({ hasText: "Measured" });
    const unknown = page.locator("#tools-rankings tr").filter({ hasText: "Unknown" });
    assert.deepEqual((await measured.locator("td").allTextContents()).slice(3, 5), ["1", "0"]);
    assert.deepEqual((await unknown.locator("td").allTextContents()).slice(3, 5), ["—", "—"]);
    await page.locator("#tools-device").selectOption(deviceId);
    await page.locator(`[data-tool-agent="${agentId}"]`).click();
    await page.locator("#tools-diagnose").click();
    await page.locator("[data-diag-group].is-hit").first().click();
    const open = page.locator("[data-rec-session]");
    await open.waitFor();
    for (const [language, label] of [["en", "Last 90 days"], ["zh-CN", "最近 90 天"]]) {
      if (language === "zh-CN") {
        await page.locator("#appearance summary").click();
        await page.locator("#language").selectOption(language);
        await page.locator("#language").press("Escape");
      }
      assert.equal(await preset.textContent(), label);
      assert.equal(await page.title(), "账房猫");
      for (const width of [320, 1280, 2560]) {
        await page.setViewportSize({ width, height: width === 2560 ? 1440 : 900 });
        await checkLayout(page, `Tools in ${language} at ${width}`);
        if (width > 320) await capture(page, output, `tools-${language}-${width}`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#appearance summary").click();
    await page.locator("#language").selectOption("en");
    await page.locator("#language").press("Escape");

    const [tools] = await checkPageRefresh(page, "tools", "tools");
    assert.deepEqual([tools.get("preset"), tools.get("device"), tools.get("agent"), tools.get("diagnose")],
      ["90d", deviceId, agentId, "1"]);
    const detailPending = page.waitForResponse(response => new URL(response.url()).searchParams.get("id") === id);
    await open.click();
    const detail = await detailPending;
    assert.ok(detail.ok(), "The recommendation must open the exact evidence");
    const query = new URL(detail.url()).searchParams;
    assert.deepEqual([query.get("from"), query.get("to"), query.get("device"), query.get("agent")],
      [report.range.from, report.range.to, deviceId, agentId]);
    const [, refreshed] = await checkPageRefresh(page, "sessions", "usage/sessions", "usage/sessions");
    assert.equal(refreshed.get("id"), id);
    assert.equal(await page.locator("#session-device").inputValue(), deviceId);
    assert.equal(await page.locator('#sessions [data-session-control="agent"]').inputValue(), agentId);
    assert.deepEqual(await page.locator("#sessions [data-session-id]").evaluateAll(rows =>
      rows.map(row => [row.dataset.sessionId, row.getAttribute("aria-current")])), [[id, "true"]]);
    for (const width of [320, 1280, 2560]) {
      await page.setViewportSize({ width, height: width === 2560 ? 1440 : 900 });
      await checkLayout(page, `Evidence sessions at ${width}`);
      if (width > 320) await capture(page, output, `tools-evidence-${width}`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator("#session-evidence a").click();
    await page.waitForFunction(() => document.activeElement?.matches("[data-rec-session]"));
    assert.equal(await page.locator('[data-tool-preset="90d"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#tools-device").inputValue(), deviceId);
    assert.equal(await page.locator(`[data-tool-agent="${agentId}"]`).getAttribute("aria-pressed"), "true");
    await page.locator('#nav a[href="#sessions"]').click();
    await page.locator('#sessions [data-session-preset="90d"][aria-pressed=true]').waitFor();
    await page.locator("#sessions .session-row").first().waitFor();
    assert.equal(await page.locator("#session-evidence").isHidden(), true);
    assert.ok(await page.locator("#sessions .session-row").count() > 1);
  } finally {
    await page.unroute(routeTools);
  }
}

async function checkPriceReview(page, output) {
  const viewport = page.viewportSize();
  const filter = page.locator("#price-filter");
  assert.match(await filter.innerText(), /2/);
  for (const [width, height] of [[2560, 1440], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await checkLayout(page, "Price review " + width);
    await capture(page, output, "prices-" + width);
  }
  await filter.click();
  await page.locator("#price-filter[aria-pressed=true]").waitFor();
  assert.equal(await page.locator("#price-rows tr").count(), 2);
  await page.locator('[data-price-link="example/preview"]').click();
  const confirm = page.locator('#price-link-dialog button[name="confirm"]');
  const target = page.locator('input[name="aliasOf"][value="glm-5.3"]');
  await page.locator('#price-link-dialog input[type=radio]').first().waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await checkLayout(page, "Price link dialog");
  await capture(page, output, "link-narrow");
  await page.setViewportSize(viewport);
  await page.locator("#price-link-search").fill("glm-5.3");
  await target.check();
  await capture(page, output, "link-selected");
  await confirm.click();
  await page.locator('[data-price-link="example/preview"]').waitFor({ state: "detached" });
  await page.locator("#reprice").waitFor();
  await page.locator('[data-price-edit="example/custom"]').click();
  await page.locator("#price-dialog[open]").waitFor();
  assert.equal(await page.locator("#model-name").inputValue(), "example/custom");
  await page.locator("#price-input").fill("0");
  await page.locator("#price-output").fill("2.5");
  await page.locator('#price-form [type=submit]').click();
  await page.locator("#no-prices").waitFor();
  await filter.click();
  await page.locator("#price-search").fill("example/preview");
  await page.locator('[data-price-link="example/preview"]').waitFor();
  assert.equal(await filter.isHidden(), true);
  const linked = page.locator("#price-rows tr").filter({ hasText: "example/preview" });
  assert.match(await linked.innerText(), /glm-5\.3/);
  await linked.locator("[data-price-edit]").click();
  await page.locator("#unlink-note").waitFor();
  await page.keyboard.press("Escape");
}

async function exercise(browser, endpoint, { output, og } = {}) {
  const { base, password } = endpoint;
  const desktop = await contextFor(browser, { base }, { viewport: { width: 1280, height: 900 } });
  const page = await desktop.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const response = await page.goto(base);
    assert.ok(response?.ok());
    assert.match(await response.headerValue("content-security-policy"), /script-src 'self'/);
    await page.locator('[data-ready="login"] #password').waitFor();
    await checkBrand(page);
    await capture(page, output, "login");
    await page.locator("#password").fill(password);
    await page.locator("#login-button").click();
    await page.locator('[data-ready="dashboard"] #total-tokens').waitFor();
    const qrRequests = [];
    const trackQr = req => {
      if (/\/api\/v1\/(mobile-link|widget\/pairing)$/.test(req.url())) qrRequests.push(req.url());
    };
    page.on("request", trackQr);
    await page.locator("#phone-qr").click();
    const localDialog = page.getByRole("dialog", { name: "Scan on phone" });
    const localHint = localDialog.locator(".mobile-link-hint");
    await localHint.waitFor({ timeout: 2500 });
    assert.equal(await localHint.locator("code").textContent(), "tailscale serve --bg " + new URL(base).port);
    assert.ok(await localHint.evaluate(el => getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)"));
    assert.equal(await localDialog.getByRole("img").count(), 0);
    assert.equal(await localDialog.getByRole("button", { name: "Get pairing code" }).count(), 0);
    await capture(page, output, "phone-local");
    const localHelp = localHint.getByRole("button", { name: "View connection guide" });
    await localHelp.press("Enter");
    await page.getByRole("dialog", { name: "Connection guide" }).waitFor();
    await page.keyboard.press("Escape");
    await localHint.waitFor();
    assert.ok(await localHelp.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Escape");
    await page.locator(".mobile-link").waitFor({ state: "detached" });
    assert.ok(await page.locator("#phone-qr").evaluate(el => el === document.activeElement));
    page.off("request", trackQr);
    assert.deepEqual(qrRequests, []);
    assert.match(await page.locator("#total-tokens").innerText(), /[1-9]/);
    assert.match(await page.locator("#total-cost").innerText(), /\$[0-9]/);
    await checkUsageCharts(page, 300);
    await checkChartKeyboard(page);
    await checkHourlyCharts(page, output);
    await page.locator('[data-preset="today"]').click();
    await page.locator('[data-preset="today"][aria-pressed="true"]').waitFor();
    await page.locator("#usage-cache-summary summary").click();
    await page.locator("#usage-cache-summary[open]").waitFor();
    const cache = page.locator("#usage-cache-analysis");
    const cacheRow = cache.locator('[data-cache-action="open"]').first();
    await cacheRow.waitFor();
    const savings = /net savings|cache savings|without caching|净省|无缓存估算/i;
    assert.doesNotMatch(await page.locator("#usage-cache-summary").innerText(), savings);
    assert.doesNotMatch(await cache.innerText(), savings);
    assert.doesNotMatch(await cache.innerText(), /Cache writes/);
    for (const width of [2560, 1280]) {
      await page.setViewportSize({ width, height: width === 1280 ? 900 : 1440 });
      await cache.evaluate(el => el.scrollIntoView({ block: "center" }));
      await checkLayout(page, "Desktop cache at " + width);
      await capture(page, output, "desktop-cache-" + width);
    }
    await checkCacheRing(page, cache);
    await cache.locator('[data-cache-action="dimension"][data-cache-key="agent"]').click();
    await checkCacheRing(page, cache);
    await cacheRow.click();
    await cache.locator('[data-cache-action="clear"]').waitFor();
    await cacheRow.click();
    const sessionView = page.locator("#sessions");
    await sessionView.locator(".session-row").first().click();
    await sessionView.locator('[data-session-metric="tokens"]').waitFor();
    const firstRow = sessionView.locator(".session-row").first();
    await firstRow.locator(".session-identity").waitFor();
    const shortId = (await firstRow.getAttribute("data-session-id")).slice(0, 6);
    await sessionView.locator("#session-search").fill("#" + shortId);
    assert.equal(await sessionView.locator(".session-row").count(), 1);
    await sessionView.locator("#session-mask").click();
    assert.equal(await sessionView.locator("#session-search").inputValue(), "");
    assert.ok((await firstRow.locator(".session-identity").textContent()).includes(shortId));
    await sessionView.locator("#session-mask").click();
    await sessionView.locator("[data-diagnose=local]").click();
    await sessionView.locator(".session-findings").waitFor();
    await sessionView.locator("[data-diagnose=ai]").click();
    await sessionView.locator("#session-provider[open]").waitFor();
    assert.equal(await sessionView.locator("input[name=apiKey]").inputValue(), "");
    await sessionView.locator("#session-provider [data-cancel]").click();
    const filters = sessionView.locator("#session-scope .session-filters");
    assert.equal(await filters.locator("#session-device").count(), 1);
    assert.ok(await filters.locator('[data-session-control="agent"]').inputValue());
    assert.ok(await filters.locator('[data-session-control="model"]').inputValue());
    const sort = sessionView.getByRole("radiogroup", { name: "Session sort" });
    const radios = sort.locator('input[type="radio"][data-session-control="sort"]');
    const checkedSort = () => sort.locator("input:checked").inputValue();
    assert.equal(await filters.locator(".session-sort").count(), 0);
    assert.deepEqual(await radios.evaluateAll(inputs => inputs.map(input => input.value)), ["latest", "cost", "tokens"]);
    assert.ok(await sort.getByRole("radio", { name: "Recent activity" }).isChecked());
    const totals = sessionView.locator(".session-list-summary");
    const filtered = await totals.innerText();
    assert.equal(await totals.locator("strong").count(), 5);
    assert.equal(parseInt(await totals.locator("strong").first().textContent()), await sessionView.locator(".session-row").count());
    await sort.locator("label").filter({ hasText: "Highest cost" }).click();
    assert.equal(await checkedSort(), "cost");
    await page.keyboard.press("ArrowRight");
    assert.equal(await checkedSort(), "tokens");
    assert.equal(await sort.locator("input:focus").inputValue(), "tokens");
    assert.equal(await totals.innerText(), filtered);
    await page.keyboard.press("ArrowLeft");
    assert.equal(await checkedSort(), "cost");
    assert.equal(await sort.locator("input:focus").inputValue(), "cost");
    const list = await sessionView.locator(".session-list").elementHandle();
    await sessionView.locator(".session-row").first().click();
    await sessionView.locator('[data-session-metric="tokens"]').waitFor();
    assert.equal(await list.evaluate(node => node.isConnected), true);
    assert.equal(await totals.innerText(), filtered);
    assert.doesNotMatch(await sessionView.innerText(), savings);
    assert.equal(await sessionView.locator("[data-session-tab]").count(), 0);
    assert.equal(await page.locator('#nav [aria-current="page"]').getAttribute("href"), "#sessions");
    assert.ok(await page.locator(".session-row").count() > 0);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('#sessions [data-session-preset="7d"]').click();
    await page.locator('#session-device').selectOption({ label: "Mac mini" });
    await sessionView.locator(".session-row").first().click();
    for (const kind of ["tokens", "timing", "context"]) {
      const metric = sessionView.locator('[data-session-metric="' + kind + '"]');
      const chart = metric.locator("svg.session-pie");
      await chart.waitFor();
      assert.ok(await chart.locator("path[data-slice]").count() >= 2, kind + " has proportionate slices");
      assert.equal(await chart.locator("text").count(), 0);
      assert.ok(await metric.locator(".session-parts button").first().isVisible());
      assert.ok(await metric.locator(".session-pie-tip").isHidden());
    }
    const contextMetric = sessionView.locator('[data-session-metric="context"]');
    const contextPie = contextMetric.locator("svg.session-pie");
    const contextTip = contextMetric.locator(".session-pie-tip");
    const pieBox = await contextPie.boundingBox();
    await page.locator("#session-device").focus();
    await contextPie.hover({ position: { x: pieBox.width * .75, y: pieBox.height * .5 } });
    await contextTip.waitFor();
    assert.match(await contextTip.innerText(), /^(Used|Remaining) · [\d,]+ tokens · [\d.]+%$/);
    await page.keyboard.press("Escape");
    await contextTip.waitFor({ state: "hidden" });
    // Both positions can be in the same slice. Re-enter it after Escape.
    await page.mouse.move(2, 2);
    await contextPie.hover({ position: { x: pieBox.width * .25, y: pieBox.height * .5 } });
    await contextTip.waitFor();
    const firstPart = sessionView.locator('[data-session-metric="tokens"] .session-part').first();
    await firstPart.focus();
    await page.mouse.move(2, 2);
    const tokenTip = sessionView.locator('[data-session-metric="tokens"] .session-pie-tip');
    assert.ok(await tokenTip.isVisible());
    assert.equal(await tokenTip.innerText(), await firstPart.getAttribute("aria-label"));
    await contextTip.waitFor({ state: "hidden" });
    const remaining = contextMetric.getByRole("button", { name: /^Remaining · / });
    await remaining.focus();
    await contextTip.waitFor();
    assert.equal(await contextTip.innerText(), await remaining.getAttribute("aria-label"));
    await page.keyboard.press("Escape");
    await contextTip.waitFor({ state: "hidden" });
    assert.ok(await contextPie.isVisible());
    for (const width of [1280, 2560]) {
      await page.setViewportSize({ width, height: width === 1280 ? 900 : 1440 });
      await sessionView.locator(".session-charts").scrollIntoViewIfNeeded();
      await checkLayout(page, "Desktop sessions at " + width);
      await capture(page, output, "sessions-" + width);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    const beforePreview = await totals.innerText();
    const nav = page.locator("#nav a");
    assert.deepEqual(await nav.evaluateAll(links => links.map(a => a.hash)),
      ["#usage", "#compare", "#sessions", "#tools", "#tasks", "#prices", "#sources", "#settings", "#mobile"]);
    const positions = () => nav.evaluateAll(links => links.map(a => Math.round(a.getBoundingClientRect().x)));
    const before = await positions();
    await page.locator('#nav [href="#mobile"]').click();
    await page.locator('#mobile-preview [data-ready="mobile"]').waitFor();
    assert.deepEqual(await positions(), before);
    await checkLayout(page, "Desktop mobile preview");
    await capture(page, output, "desktop-mobile-preview");
    await page.setViewportSize({ width: 2560, height: 1440 });
    await checkLayout(page, "Wide mobile preview");
    await capture(page, output, "desktop-mobile-preview-2560");
    await page.setViewportSize({ width: 1280, height: 900 });
    const preview = page.locator("#mobile-preview");
    await preview.getByRole("button", { name: "View sessions", exact: true }).click();
    await preview.locator(".session-phone .session-row").first().waitFor();
    const previewFilters = preview.locator(".session-filters");
    assert.equal(await preview.locator('[data-action="devices"]').count(), 1);
    assert.equal(await previewFilters.locator('[data-session-control="agent"]').count(), 1);
    assert.equal(await previewFilters.locator('[data-session-control="model"]').count(), 1);
    const previewTotals = preview.locator(".session-list-summary");
    const previewTotal = await previewTotals.innerText();
    await preview.locator(".session-sort label").filter({ hasText: "Most tokens" }).click();
    assert.equal(await preview.locator(".session-sort input:checked").inputValue(), "tokens");
    assert.equal(await previewTotals.innerText(), previewTotal);
    await previewFilters.locator('[data-action="devices"]').click();
    await preview.locator('dialog[open] [data-action="device"]').filter({ hasText: "Mac mini" }).waitFor();
    assert.deepEqual(await positions(), before);
    await page.locator('#nav [href="#sessions"]').click();
    await sessionView.locator(".session-row").first().waitFor();
    assert.equal(await page.locator("#session-device option:checked").textContent(), "Mac mini");
    assert.equal(await totals.innerText(), beforePreview);
    assert.equal(await checkedSort(), "cost");
    assert.equal(await page.locator('#sessions [data-session-preset="7d"]').getAttribute("aria-pressed"), "true");
    const selected = page.locator('#sessions .session-row[aria-current="true"]');
    const sessionId = await selected.getAttribute("data-session-id");
    const [sessions, detail] = await checkPageRefresh(page, "sessions", "usage/sessions", "usage/sessions");
    assert.equal(sessions.get("device"), await page.locator("#session-device").inputValue());
    assert.equal(detail.get("id"), sessionId);
    assert.equal(await selected.getAttribute("data-session-id"), sessionId);
    assert.equal(await checkedSort(), "cost");
    await checkToolsEvidence(page, output);
    await page.locator('#nav [href="#usage"]').click();
    await page.locator('[data-preset="90d"][aria-pressed=true]').waitFor();
    await cacheRow.waitFor();
    await page.locator('[data-preset="30d"]').click();
    await page.locator('[data-ready="dashboard"] [data-preset="30d"][aria-pressed="true"]').waitFor();
    await cacheRow.waitFor();
    const [usage] = await checkPageRefresh(page, "usage", "usage", "usage/cache");
    assert.equal(usage.get("preset"), "30d");
    await checkUsageCharts(page, 300);
    await checkChartKeyboard(page);
    await checkUsageTypography(page);
    await checkLayout(page, "Desktop usage");
    await checkBrand(page);
    await capture(page, output, "usage");
    if (og) {
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 1200, height: 630 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.screenshot({ path: og, animations: "disabled" });
      await page.setViewportSize(viewport);
    }
    await page.locator('#nav a[href="#tasks"]').click();
    await page.locator('#tasks[data-ready="tasks"]').waitFor();
    await page.locator("#tasks-chart .tasks-row").first().waitFor();
    assert.ok(await page.locator("#tasks-chart .tasks-row").count() >= 2);
    for (const width of [320, 1280, 2560]) {
      await page.setViewportSize({ width, height: width === 2560 ? 1440 : 900 });
      await checkLayout(page, "Tasks at " + width);
      await capture(page, output, "tasks-" + width);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('[data-task-mode="panel"]').click();
    await page.locator("#tasks-panel .tasks-table tbody tr").first().waitFor();
    await capture(page, output, "tasks-panel");
    await page.locator('[data-task-mode="explore"]').click();
    await page.locator("#tasks-explore .tasks-project-item").nth(1).click();
    await page.locator("#tasks-explore .tasks-session").first().waitFor();
    const activeProject = page.locator('#tasks-explore [data-task-project][aria-pressed=true]');
    const projectId = await activeProject.getAttribute("data-task-project");
    const firstSession = page.locator(".tasks-session").first();
    const category = await firstSession.locator("[data-session-category]").inputValue();
    await page.locator("#tasks-category-filter").selectOption(category);
    await page.locator(".tasks-project-settings summary").click();
    await page.locator("#tasks-project-name").fill("Draft project name");
    const report = page.waitForResponse("**/api/v1/tasks?*");
    const [tasks] = await checkPageRefresh(page, "tasks", "tasks");
    assert.equal(tasks.get("preset"), "30d");
    assert.equal(await activeProject.getAttribute("data-task-project"), projectId);
    assert.equal(await page.locator("#tasks-category-filter").inputValue(), category);
    assert.ok(await page.locator("#tasks-project-name").isVisible());
    assert.equal(await page.locator("#tasks-project-name").inputValue(), "Draft project name");
    assert.equal(await page.locator(".tasks-session-head span").last().innerText(), "Est. cost");
    const rowId = await firstSession.locator("[data-session-category]").getAttribute("data-session-category");
    const row = (await (await report).json()).sessions.find(item => item.id === rowId);
    assert.ok(row.costUSD >= 0.01, "The demo project needs a priced session");
    const usd = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });
    assert.equal(await firstSession.locator("span:last-child").innerText(), usd.format(row.costUSD) + (row.costPartial ? "*" : ""));
    await page.locator(".tasks-project-settings summary").click();
    await page.locator("#tasks-category-filter").selectOption("-1");
    await checkLayout(page, "Tasks explore");
    await capture(page, output, "tasks-explore");
    await page.setViewportSize({ width: 320, height: 900 });
    await checkLayout(page, "Narrow tasks explore");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator('#nav a[href="#prices"]').click();
    await page.locator('[data-ready="prices"] #price-rows tr').first().waitFor();
    assert.equal(await page.title(), "账房猫");
    await checkPriceTypography(page);
    let priceReads = 0;
    function countPrices(request) {
      if (new URL(request.url()).pathname === "/api/v1/prices") priceReads++;
    }
    page.on("request", countPrices);
    await page.locator("#appearance summary").click();
    for (const language of ["zh-CN", "en", "zh-CN"]) {
      await page.locator("#language").selectOption(language);
      await page.locator('[data-ready="prices"] #price-rows tr').first().waitFor();
      assert.equal(await page.title(), "账房猫");
    }
    await page.locator("#language").press("Escape");
    page.off("request", countPrices);
    assert.equal(priceReads, 0, "A language change must reuse the displayed prices");
    await checkLayout(page, "Desktop prices");
    await capture(page, output, "prices");
    await page.locator("#add-price").click();
    await page.locator("dialog#price-dialog[open]").waitFor();
    await capture(page, output, "price-dialog");
    await page.keyboard.press("Escape");
    await page.locator("dialog#price-dialog").waitFor({ state: "hidden" });
    await checkPriceReview(page, output);
    await page.locator("#appearance summary").click();
    await page.locator("#language").selectOption("en");
    await page.locator("#language").press("Escape");

    await page.locator('#nav a[href="#usage"]').click();
    await page.locator('[data-ready="dashboard"] #total-tokens').waitFor();
    page.setDefaultTimeout(7000);
    for (const view of ["sources", "settings"]) {
      await page.locator(`#nav a[href="#${view}"]`).click();
      await page.locator(`#${view}[data-ready="${view}"]`).waitFor();
      if (view === "sources") await checkPageRefresh(page, view, "sources");
      else await checkPageRefresh(page, view, "tokens", "device-sync");
    }
    await page.locator('#nav a[href="#usage"]').click();
    await page.locator('[data-ready="dashboard"] #total-tokens').waitFor();
    await require("./management.js").checkManagement(page, (name) => capture(page, output, name), checkLayout);

    await require("./mobile.js").checkMobile(browser, endpoint,
      (page, name) => capture(page, output, name), checkLayout, checkBrand);
    await require("./phone.js").checkPhone(browser, endpoint,
      (page, name) => capture(page, output, name), checkLayout);
    assert.deepEqual(errors, [], "dashboard emitted JavaScript errors");
  } finally {
    await desktop.close();
  }
}

async function readmeToolsFixture(page, base) {
  const { buildRankings, buildRecommendations } = require("../../lib/tool-advisor.js");
  const get = async (resource) => {
    const response = await page.request.get(base + "/api/v1/" + resource);
    assert.ok(response.ok(), "Could not read isolated dashboard fixture");
    return response.json();
  };
  const report = await get("tools?preset=7d");
  const { from, to } = report.range;
  // Attach evidence to sessions in the isolated ledger so View sessions can resolve them.
  const { sessions } = await get(`usage/sessions?from=${from}&to=${to}`);
  const codex = sessions.filter(s => s.agentId === "codex").slice(0, 18);
  const claudeDevice = sessions.find(s => s.agentId === "claude")?.deviceId;
  const claude = sessions.filter(s => s.agentId === "claude" && s.deviceId === claudeDevice).slice(0, 18);
  assert.equal(codex.length + claude.length, 36);
  const ledgerSessions = [...codex, ...claude];
  const callRows = [];
  const skillEvents = [];
  function addCalls(targets, kind, server, name, sizes, extra = {}) {
    for (const session of targets) {
      callRows.push({
        kind, server, name: server ? `${server}/${name}` : name,
        sessionKey: session.id, source: session.agentId, deviceId: session.deviceId,
        calls: sizes.length, resultBytes: sizes.reduce((total, size) => total + size, 0),
        sizes: { s: sizes, top5: [...sizes].sort((a, b) => b - a).slice(0, 5) }, ...extra,
      });
    }
  }

  addCalls(codex.slice(0, 5), "mcp", "playwright", "browser_snapshot", [3_600, 6_300, 42_500]);
  addCalls(codex.slice(5, 12), "mcp", "playwright", "browser_snapshot", [3_600, 6_300]);
  addCalls(codex.slice(0, 8), "mcp", "playwright", "browser_console_messages", [1_200, 11_500]);
  addCalls(codex.slice(0, 12), "mcp", "playwright", "browser_navigate", [450, 760]);
  addCalls(codex.slice(12, 13), "mcp", "github", "search_code", [400, 400, 400, 400, 400], { errors: 5, retryCalls: 4 });
  addCalls(codex.slice(13), "mcp", "github", "search_code", [650, 1_100]);
  const workflowSessions = claude.slice(0, 4);
  addCalls(workflowSessions, "mcp", "github", "list_issues", [1_100, 2_200]);
  addCalls(workflowSessions, "builtin", null, "Read", [1_600, 2_400]);
  addCalls(workflowSessions, "builtin", null, "Write", [300]);
  addCalls(claude.slice(4, 12), "mcp", "context7", "query-docs", [1_600, 2_350]);
  addCalls(claude.slice(12), "mcp", "filesystem", "list_directory", [570, 880]);
  addCalls(codex.slice(0, 9), "skill", null, "playwright", [320, 320], { assocRequests: 4, assocInput: 17_600 });
  addCalls(claude.slice(4, 10), "skill", null, "pdf", [320], { assocRequests: 3, assocInput: 12_300 });
  addCalls(claude.slice(10, 15), "skill", null, "docx", [320], { assocRequests: 2, assocInput: 9_200 });
  addCalls(codex.slice(12, 16), "skill", null, "imagegen", [320], { assocRequests: 3, assocInput: 8_400 });
  for (const session of claude.slice(15)) {
    skillEvents.push({ name: "xlsx", inferred: true, count: 1, sessionKey: session.id, source: session.agentId });
  }

  const rankings = buildRankings(callRows, skillEvents);
  const toolSessions = workflowSessions.map(s => ({
    key: s.id, source: s.agentId, deviceId: s.deviceId, lastAt: s.lastActive,
    workflowSig: "demo|builtin:Read>builtin:Write>mcp:github/list_issues",
  }));
  const recommendations = buildRecommendations({
    toolSessions, callRows, skillEvents, rankings, ledgerSessions, taskMeta: new Map(), actions: new Map(),
  });
  assert.deepEqual(recommendations.top.map(item => item.ruleId), ["large-tool-output", "failure-retries", "extract-skill"]);
  return {
    range: report.range,
    filters: { ...report.filters, agents: report.filters.agents.filter(a => a.id === "codex" || a.id === "claude") },
    coverage: { analyzedSessions: ledgerSessions.length, ledgerSessions: ledgerSessions.length },
    summary: {
      totalToolCalls: callRows.reduce((total, row) => total + row.calls, 0),
      totalBytes: callRows.reduce((total, row) => total + row.resultBytes, 0),
      mcpServers: rankings.mcpServers.length, skills: rankings.skills.length,
    },
    rankings, recommendations, impacts: [],
  };
}

async function readmeToolsScreens(page, report, output, file) {
  await page.route("**/api/v1/tools?*", route => {
    const diagnosed = new URL(route.request().url()).searchParams.get("diagnose") === "1";
    return route.fulfill({ json: { ...report, diagnosed, recommendations: diagnosed ? report.recommendations : null } });
  });
  await page.evaluate(() => { document.documentElement.style.removeProperty("zoom"); });
  await page.locator('#nav [href="#tools"]').click();
  await page.locator('[data-expand-server="playwright"]').click();
  await page.locator('[data-expand-server="github"]').click();
  await page.locator(".tools-subrow").last().waitFor();

  const rankings = page.locator("#tools-rankings");
  const take = async (name) => {
    await page.evaluate(() => document.fonts.ready);
    const height = await rankings.evaluate(el => Math.ceil(el.getBoundingClientRect().bottom + window.scrollY + 24));
    await page.setViewportSize({ width: 1280, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await capture(page, output, file(name));
  };
  await take("tools-mcp");
  await page.locator('[data-rank-tab="skills"]').click();
  await page.locator("#tools-diagnose").click();
  await page.locator('[data-diag-group="mcp"]').click();
  await page.locator("#tools-recs .tools-card").last().waitFor();
  await take("tools-skills");
}

async function readmeScreens(browser, endpoint, output) {
  fs.mkdirSync(output, { recursive: true });
  let tools;
  for (const locale of ["en-US", "zh-CN"]) {
    const file = name => name + (locale === "zh-CN" ? ".zh" : "");
    const desktop = await contextFor(browser, endpoint, { locale, viewport: { width: 1280, height: 1054 } });
    const phone = await contextFor(browser, endpoint, { locale, viewport: { width: 390, height: 844 },
      isMobile: true, hasTouch: true, deviceScaleFactor: 2, permissions: ["screen-wake-lock"] });
    try {
      const page = await desktop.newPage();
      await page.goto(endpoint.base);
      await page.locator('#usage-cache-analysis [data-cache-action="open"]').first().waitFor();
      // Preserve the published image dimensions while including the cache chart.
      await page.evaluate(() => { document.documentElement.style.zoom = "0.865"; });
      await capture(page, output, file("usage"));
      await page.locator('#nav a[href="#tasks"]').click();
      await page.locator('#tasks[data-ready="tasks"]').waitFor();
      await page.locator("#tasks-chart .tasks-row").first().waitFor();
      await capture(page, output, file("tasks"));
      await page.locator('[data-task-mode="explore"]').click();
      await page.locator("#tasks-device").selectOption({ label: "MacBook Air" });
      await page.waitForFunction(() => document.querySelector("#tasks-explore .tasks-project-item"));
      await page.locator("#tasks-explore .tasks-project-item").nth(1).click();
      await page.locator("#tasks-explore .tasks-session").first().waitFor();
      await capture(page, output, file("task-sessions"));
      tools ??= await readmeToolsFixture(page, endpoint.base);
      await readmeToolsScreens(page, tools, output, file);
      const mobile = await phone.newPage();
      await mobile.goto(endpoint.base);
      await mobile.locator('[data-ready="mobile"]').waitFor();
      await capture(mobile, output, file("usage-mobile"));
      await mobile.locator('[data-action="sessions"]').tap();
      await mobile.locator(".session-row").filter({ hasText: "Mac mini" }).filter({ hasText: "Codex" }).first().tap();
      await mobile.locator('[data-session-metric="context"]').waitFor();
      await mobile.locator('[data-session-metric="timing"]').waitFor();
      await mobile.locator(".session-detail .cache-summary summary").tap();
      await capture(mobile, output, file("usage-details"));
      await mobile.locator('[data-session-command="back"]').tap();
      await mobile.locator('[data-action="overview"]').tap();
      await mobile.locator('[data-action="period"][data-value="7d"]').tap();
      await mobile.locator('[data-action="ambient"]').tap();
      await mobile.setViewportSize({ width: 844, height: 390 });
      await mobile.locator(".trend-chart-line").waitFor();
      await capture(mobile, output, file("usage-display"));
    } finally {
      await Promise.all([desktop.close(), phone.close()]);
    }
  }
}

async function checkYearReview(browser) {
  const time = Date.parse("2026-12-24T10:00:00Z");
  await withFixture(project, { demo: true, time }, async endpoint => {
    const context = await contextFor(browser, endpoint, { serviceWorkers: "block", locale: "zh-CN" });
    try {
      const page = await context.newPage();
      await page.clock.setFixedTime(time);
      const entry = page.locator("abacat-review");
      let reads = 0;
      context.on("request", req => { if (req.url().includes("/usage/year-review")) reads++; });
      const downloads = [];
      page.on("download", file => downloads.push(file.suggestedFilename()));
      await page.goto(endpoint.base + "#usage");
      await entry.waitFor();
      assert.equal(reads, 0);
      const [report, response] = await Promise.all([
        context.waitForEvent("page"),
        context.waitForEvent("response", res => res.url().includes("/usage/year-review")),
        entry.getByText("生成 2026 年终总结").click(),
      ]);
      await report.waitForLoadState();
      assert.equal(response.status(), 200);
      assert.match(response.headers()["cache-control"], /no-store/);
      assert.match(response.headers()["content-disposition"], /^inline/);
      assert.match(response.headers()["content-security-policy"], /script-src 'sha256-/);
      assert.equal(reads, 1);
      assert.deepEqual(downloads, []);
      const outbound = [];
      report.on("request", req => outbound.push(req.url()));
      report.on("download", file => downloads.push(file.suggestedFilename()));
      assert.equal(await report.locator("section").count(), 5);
      for (const name of ["年度总览", "缓存效率", "编码节奏", "工具版图", "年度花费"]) {
        assert.ok((await report.locator("body").innerText()).includes(name));
      }
      for (const width of [320, 390, 1280, 2560]) {
        await report.setViewportSize({ width, height: width <= 390 ? 690 : 900 });
        assert.equal(await report.evaluate(() => document.documentElement.scrollWidth), width);
      }
      const images = report.getByRole("button", { name: "下载图片集" });
      assert.equal(await images.count(), 1);
      async function exportImages() {
        const [file] = await Promise.all([report.waitForEvent("download"), images.click()]);
        const zip = fs.readFileSync(await file.path());
        const checksums = [];
        let offset = 0;
        for (const name of ["01-overview", "02-cache", "03-rhythm", "04-tools", "05-spending"]) {
          assert.equal(zip.readUInt32LE(offset), 0x04034b50);
          const start = offset + 30 + zip.readUInt16LE(offset + 26);
          assert.equal(zip.toString("utf8", offset + 30, start), name + ".png");
          const png = zip.subarray(start, start + zip.readUInt32LE(offset + 18));
          assert.equal(png.readUInt32BE(0), 0x89504e47);
          assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 1440]);
          const crc = require("node:zlib").crc32(png);
          assert.equal(crc, zip.readUInt32LE(offset + 14));
          checksums.push(crc);
          offset = start + png.length;
        }
        assert.equal(zip.readUInt32LE(offset), 0x02014b50);
        assert.equal(zip.readUInt16LE(zip.length - 12), 5);
        return checksums;
      }
      const original = await exportImages();
      assert.deepEqual(downloads, ["abacat-2026.zip"]);
      assert.equal(new Set(original).size, 5);
      await report.setViewportSize({ width: 390, height: 844 });
      await report.getByText("按 Agent 看", { exact: true }).click();
      assert.equal(await report.locator("#model").isVisible(), false);
      const agent = report.locator("#agent");
      await agent.locator('label[for="agent10"]').click();
      assert.match(await agent.locator(".month-line:visible").innerText(), /11月/);
      const changed = await exportImages();
      assert.deepEqual(downloads, ["abacat-2026.zip", "abacat-2026.zip"]);
      assert.deepEqual(original.slice(0, 4), changed.slice(0, 4));
      assert.notEqual(original[4], changed[4]);
      assert.equal(reads, 1);
      assert.deepEqual(outbound, []);
      await report.close();
      await entry.getByLabel("关闭年终总结入口").click();
      await entry.getByText("暂时关闭").click();
      await page.reload();
      await page.locator("#usage-dashboard").waitFor();
      assert.equal(await entry.isVisible(), false);

      const phone = await context.newPage();
      await phone.setViewportSize({ width: 390, height: 844 });
      await phone.clock.setFixedTime(time);
      await phone.goto(endpoint.base);
      const mobileEntry = phone.locator("abacat-review");
      await mobileEntry.getByLabel("关闭年终总结入口").click();
      await mobileEntry.getByText("永久关闭").click();
      const later = await context.newPage();
      await later.clock.setFixedTime(time);
      await later.goto(endpoint.base + "#usage");
      await later.locator("#usage-dashboard").waitFor();
      assert.equal(await later.locator("abacat-review").isVisible(), false);
      await later.evaluate(() => localStorage.removeItem("abacat.2026.dismissed"));

      const deadline = await context.newPage();
      const until = Number(await page.locator("#year-entry").getAttribute("data-until"));
      await deadline.clock.install({ time: until - 60_000 });
      await deadline.goto(endpoint.base + "#usage");
      await deadline.locator("abacat-review").waitFor();
      await deadline.clock.fastForward(60_000);
      await deadline.locator("abacat-review").waitFor({ state: "hidden" });
      await deadline.reload();
      await deadline.locator("#usage-dashboard").waitFor();
      assert.equal(await deadline.locator("abacat-review").isVisible(), false);
    } finally {
      await context.close();
    }
  });
}

async function runDemo({ output, og, readme } = {}) {
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  try {
    if (output) fs.mkdirSync(output, { recursive: true });
    if (og) fs.mkdirSync(path.dirname(path.resolve(og)), { recursive: true });
    await checkYearReview(browser);
    await withFixture(project, { demo: true }, async endpoint => {
      await checkStartup(browser, endpoint);
      await checkRankFooters(browser, endpoint, output);
      await checkOrcaSessions(browser, endpoint, output);
      await checkMobileOrca(browser, endpoint, output);
      await checkLinkedDesktopDates(browser, endpoint);
      await checkUsageComparison(browser, endpoint, output);
      await checkReportDates(browser, endpoint);
      if (readme) await readmeScreens(browser, endpoint, readme);
      await exercise(browser, endpoint, { output, og });
    });
    console.log("Dashboard smoke passed: login, usage, comparison, linked desktop dates, tools, prices, source scans, API tokens, mobile usage, always-on display, offline launch and reconnect.");
  } finally {
    await browser.close();
  }
}

if (require.main === module) {
  (async () => {
    const { values } = parseArgs({ options: {
      output: { type: "string" }, readme: { type: "string" }, og: { type: "string" }, help: { type: "boolean", short: "h" },
    } });
    if (values.help) return console.log(usage);
    await runDemo(values);
  })().catch((error) => {
    console.error(error.message);
    if (error.code?.startsWith("ERR_PARSE_ARGS_")) console.error(usage);
    process.exitCode = 1;
  });
}

module.exports = { runDemo };
