"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { imageZip } = require("./year-zip.js");
const { installImages } = require("./year-images.js");

// Only the fixed exporter can run. Report values are never interpolated into JS.
const exporter = `(${installImages})(${imageZip});`.replace(/\r\n?/g, "\n");
const digest = createHash("sha256").update(exporter).digest("base64");
const offlinePolicy = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const previewPolicy = `${offlinePolicy}; script-src 'sha256-${digest}'`;
const path = require("node:path");
const css = fs.readFileSync(path.join(__dirname, "year-review.css"), "utf8");
const { shiftDate } = require("./public/usage-days.mjs");

const escape = value => String(value).replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);
const number = n => n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const compact = n => n == null ? "—" : n.toLocaleString("en-US", {
  notation: "compact", maximumFractionDigits: 2,
});
const money = (n, digits = 0) => n == null ? "—" : "$" + n.toLocaleString("en-US", {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
});
const rate = (n, base = 1) => n == null || !base ? "—" : `${(100 * n / base).toFixed(1)}%`;
const part = (value, partial) => value !== "—" && partial ? value + "*" : value;
const peak = (rows, key) => rows.reduce((best, row) =>
  row[key] != null && (!best || row[key] > best[key]) ? row : best, null);
const shortDate = date => date ? date.slice(5).replace("-", ".") : "—";
const ratio = (value, max) => max > 0 ? Math.max(0, Math.min(100, 100 * value / max)) : 0;
const daysOfWeek = date => (new Date(date).getUTCDay() + 6) % 7;

function columns(values, { labels = [], tips = [], colors = [], stacked, max = Math.max(...values), small = false } = {}) {
  return `<div class="columns${small ? " mini" : ""}">${values.map((value, i) => {
    const height = ratio(value, max);
    const fill = stacked ? ratio(stacked[i], value) : 100;
    return `<div class="column" title="${escape(`${labels[i] || i} · ${tips[i] || number(value)}`)}">
      <div class="track"><i style="height:${height}%;--fill:${fill}%;--paint:${colors[i] ?? "var(--orange)"}">
      ${tips[i] ? `<small>${escape(tips[i])}</small>` : ""}</i></div>
      ${labels.length ? `<span>${escape(labels[i] ?? "")}</span>` : ""}</div>`;
  }).join("")}</div>`;
}

function ranking(rows, format = compact) {
  const max = Math.max(...rows.map(x => x.value));
  return `<div class="ranking">${rows.map(({ name, value }) =>
    `<div><span>${escape(name)}</span><i style="width:${ratio(value, max)}%"></i><span>${format(value)}</span></div>`
  ).join("")}</div>`;
}

function heatmap(daily, last) {
  const lookup = new Map(daily.map(row => [row.date, row.totalTokens]));
  const max = Math.max(...lookup.values());
  const start = shiftDate(last, -daysOfWeek(last) - 15 * 7);
  return `<div class="heat">${Array.from({ length: 112 }, (_, i) => {
    const date = shiftDate(start, i);
    const value = lookup.get(date);
    const color = !value ? "#ede7df" : ["#fdc59a", "#f39041", "#db581b", "#a42d0b"][
      Math.min(3, Math.floor(Math.sqrt(value / max) * 4))];
    return `<i title="${date} · ${number(value)}" style="background:${color}"></i>`;
  }).join("")}</div>`;
}

function tile(color, figure, label, chart = "", badge = "") {
  return `<div class="tile ${color}${chart ? " wide" : ""}"><div><strong>${escape(figure)}</strong>
    <span>${escape(label)}</span></div>${chart}${badge ? `<small>${escape(badge)}</small>` : ""}</div>`;
}

function spotlight(label, title, caption, key, plot) {
  return `<div class="hero"><span>${escape(label)}</span><strong${title.length > 18 ? ' class="long"' : ""}>${escape(title)}</strong>
    <p>${escape(caption)}</p><div class="legend">${key.map(k => `<span>${escape(k)}</span>`).join("")}</div>${plot}</div>`;
}

function renderYearReview(data, language = "zh-CN", preview = false) {
  const { daily, from, to, cache, peakDay, totalTokens, devices, agents, models, tools, spend } = data;
  const t = language === "en" ? (_, en) => en : zh => zh;
  const months = Array.from({ length: 12 }, (_, m) => t(`${m + 1}月`, new Date(Date.UTC(2026, m))
    .toLocaleString("en", { month: "short", timeZone: "UTC" })));
  const chapters = [t("年度总览", "Overview"), t("缓存效率", "Cache"), t("编码节奏", "Rhythm"),
    t("工具版图", "Tools"), t("年度花费", "Spending")];
  const period = `${from.replaceAll("-", ".")} – ${shortDate(to)}`;
  const cost = part(money(data.costUSD), data.costPartial);
  const hours = data.hourlySessions ?? [];
  const peakHour = Math.max(...hours) > 0 ? hours.indexOf(Math.max(...hours)) : -1;
  const hourTitle = peakHour >= 0 ? part(t(`${peakHour} 时`, `${peakHour}:00`), data.sessionsPartial) : "—";
  const sessionCount = part(number(data.sessions), data.sessionsPartial);
  const top = models[0];
  const miniColors = ["#5835df", ...Array(5).fill("#262d10")];
  const weekly = Array.from({ length: 5 }, (_, i) => {
    const start = shiftDate(to, (i - 4) * 7 - daysOfWeek(to));
    const values = daily.filter(d => d.date >= start && d.date < shiftDate(start, 7));
    return { start, total: values.reduce((s, d) => s + d.totalTokens, 0),
      codex: values.reduce((s, d) => s + d.codexTokens, 0) };
  });
  const overview = spotlight(t("我的主力模型（按已识别 Token 用量）", "Most used model · identified tokens"),
    top ? `✳ ${top.name.replace(/^glm-/, "GLM-")}` : "—", `${part(compact(top?.totalTokens), data.modelsPartial)} Token  ·  ${period}`,
    [t("Codex 占比", "Codex"), t("其他工具（近 5 周）", "Other tools · last 5 weeks")],
    columns(weekly.map(d => d.total ? 1 : 0), { max: 1, stacked: weekly.map(d => d.codex / (d.total || 1)),
      labels: weekly.map(d => shortDate(d.start)) }))
    + tile("blue", compact(totalTokens), t("年度总 Token 消耗", "Total tokens"), "", t(`${devices.length} 台设备`, `${devices.length} devices`))
    + tile("pink", cost, t("按 API 费率估算总费用", "Estimated API cost"))
    + tile("lime", hourTitle, t("会话首次活跃高峰", "Peak first activity"), columns(hours, { small: true,
      colors: hours.map((_, i) => i === peakHour ? "#5a30db" : "#252c12") }))
    + tile("red", part(number(data.requests), data.requestsPartial), t("次模型请求", "Model requests"))
    + tile("mint", sessionCount, t("次 AI 会话", "AI sessions"))
    + tile("paper", number(data.activeDays), t("个活跃日（近 16 周热力图）", "Active days · last 16 weeks"), heatmap(daily, to));

  const savings = cache.savedUSD;
  const baseline = savings != null && data.costUSD != null ? savings + data.costUSD : null;
  const savingFlag = cache.partial || data.costPartial;
  const recent = data.monthly.slice(Math.max(0, Number(to.slice(5, 7)) - 6), Number(to.slice(5, 7)));
  const peakSaving = peak(daily, "savedUSD");
  const peakCost = peak(daily, "costUSD");
  const savedBy = agents.filter(a => a.savedUSD != null).sort((a, b) => b.savedUSD - a.savedUSD).slice(0, 4);
  const cachePage = spotlight(t("输入缓存命中率", "Input cache hit rate"), part(rate(cache.hitRate), cache.countsPartial),
    t(`若无缓存估算 ${part(money(baseline), savingFlag)}  ·  节省 ${part(rate(savings, baseline), savingFlag)}`,
      `Without cache ${part(money(baseline), savingFlag)}  ·  Saved ${part(rate(savings, baseline), savingFlag)}`),
    [t("月度缓存节省", "Cache savings"), t("API 估算费用", "Est. API cost")],
    columns(recent.map(m => (m.savedUSD ?? 0) + (m.costUSD ?? 0)), {
      stacked: recent.map(m => m.savedUSD), labels: recent.map(m => months[+m.month.slice(5) - 1]),
      tips: recent.map(m => m.savedUSD == null ? "—" : "$" + compact(m.savedUSD)) }))
    + tile("blue", part(money(savings), cache.partial), t("缓存累计省下费用", "Estimated savings"))
    + tile("pink", cost, t("API 估算总费用", "Estimated API cost"))
    + tile("lime", part(compact(cache.read), cache.countsPartial), t("缓存读取 Token", "Cache read tokens"),
      ranking([{ name: t("缓存读取", "Read"), value: cache.read }, { name: t("新鲜输入", "Input"), value: cache.input },
        { name: t("缓存写入", "Write"), value: cache.write }]))
    + tile("red", part(money(peakSaving?.savedUSD), peakSaving?.savingsPartial), t("单日最高缓存节省", "Most saved") + ` · ${shortDate(peakSaving?.date)}`)
    + tile("mint", part(money(peakCost?.costUSD), peakCost?.costPartial), t("单日峰值费用", "Highest spend") + ` · ${shortDate(peakCost?.date)}`)
    + tile("paper", part(money(savedBy[0]?.savedUSD), savedBy[0]?.savingsPartial),
      `${savedBy[0]?.name ?? "—"} · ${t("缓存节省第一名", "Top savings")}`,
      ranking(savedBy.map(a => ({ name: a.name, value: a.savedUSD })), n => "$" + compact(n)));

  const weekdays = Array(7).fill(0);
  let run = 0, last, end;
  for (const day of daily) {
    weekdays[daysOfWeek(day.date)] += day.totalTokens;
    run = last && shiftDate(last, 1) === day.date ? run + 1 : 1;
    if (run === data.longestStreak) end = day.date;
    last = day.date;
  }
  const weekend = daily.filter(d => daysOfWeek(d.date) > 4).length;
  const nights = [22, 23, 0, 1, 2, 3];
  const nightCount = nights.reduce((s, h) => s + (hours[h] ?? 0), 0);
  const peakRequests = peak(daily, "requests");
  const streak = `${data.longestStreak} ${t("天", "days")}`;
  const rhythm = spotlight(t("最长连续活跃记录", "Longest streak"), streak,
    `${shortDate(shiftDate(end, 1 - data.longestStreak))} – ${shortDate(end)}  ·  ${t("本年首次活跃时段", "First activity this year")} (${t("看板时间", "dashboard time")})`,
    [`${t("高峰", "Peak")} ${hourTitle}`, `${t("总会话", "Sessions")} ${sessionCount}`],
    columns(hours, { labels: hours.map((_, i) => i % 4 === 0 || i === 23 ? String(i) : ""),
      colors: hours.map((_, i) => i === peakHour ? "var(--orange)" : "var(--ivory)") }))
    + tile("blue", rate(weekdays.slice(0, 5).reduce((s, n) => s + n, 0), totalTokens),
      t("工作日 Token 占比", "Weekday tokens"), "", `${daily.length - weekend} ${t("天", "days")}`)
    + tile("pink", rate(weekdays[5] + weekdays[6], totalTokens), t("周末 Token 占比", "Weekend tokens"), "", `${weekend} ${t("天", "days")}`)
    + tile("lime", part(rate(nightCount, data.sessions), data.sessionsPartial), t("深夜会话占比", "First active at night") + " · 22:00–03:59",
      columns(nights.map(h => hours[h] ?? 0), { small: true, labels: nights.map(String), colors: miniColors }))
    + tile("red", compact(peakDay.totalTokens), t("单日最高 Token", "Most tokens") + ` · ${shortDate(peakDay.date)}`)
    + tile("mint", part(number(peakRequests?.requests), data.requestsPartial), t("单日最高请求", "Most requests") + ` · ${shortDate(peakRequests?.date)}`)
    + tile("paper", part(number(data.longestSessionRounds), data.roundsPartial), t("最长单次会话轮数 · 周一至周日", "Longest session · weekday tokens"),
      columns(weekdays, { small: true, labels: t([..."一二三四五六日"], [..."MTWTFSS"]) }));

  const main = agents.slice(0, 6);
  const best = models.slice(0, 5);
  const deviceTile = (device, index) => tile(index ? "pink" : "blue", rate(device?.totalTokens, totalTokens),
    device ? (device.local ? t("本机", "Local") : t(`同步设备 ${index + 1}`, `Synced ${index + 1}`))
      + ` · ${compact(device.totalTokens)} Token` : t("无其他设备", "No other device"));
  const toolPage = spotlight(t("AI 编程工具版图", "AI coding tools"), t(`${agents.length} 款工具`, `${agents.length} tools`),
    main.slice(0, 3).map(a => `${a.name} ${rate(a.totalTokens, totalTokens)}`).join("  ·  "),
    [t("前三大工具", "Top three"), t("其他常用工具（按 Token）", "Others · tokens")],
    columns(main.map(a => a.totalTokens), { tips: main.map(a => compact(a.totalTokens)),
      labels: main.map(a => a.name.replace("Claude Code", "Claude")),
      colors: ["#f58a4c", "#d77945", "#b86b41", ...Array(3).fill("var(--ivory)")] }))
    + deviceTile(devices[0], 0) + deviceTile(devices[1], 1)
    + tile("lime", part(number(data.rounds), data.roundsPartial), t("轮有效对话 · 前五模型用量", "Rounds · top models"),
      columns(best.map(m => m.totalTokens), { small: true, labels: best.map(m => m.name), colors: miniColors }))
    + tile("red", part(number(tools.builtin), tools.partial), t("次内置工具调用（本机已记录）", "Built-in calls · local"))
    + tile("mint", part(number(tools.mcp), tools.partial), t("次 MCP 调用（本机已记录）", "MCP calls · local"))
    + tile("paper", part(number(tools.subagents), tools.partial), t("次本机子智能体调用 · 高频 MCP", "Local subagents · top MCP servers"),
      ranking(tools.servers.map(s => ({ name: s.name, value: s.count })), number));
  const spending = spendPage({ data, spend, t, period, months, cost });
  const headings = [t("年度总览。", "Your year."), t("缓存效率。", "Cache wins."),
    t(`连用 ${streak}。`, `${streak} in a row.`), t("工具版图。", "Your toolkit."), t("年度花费。", "Your spend.")];
  const pages = [overview, cachePage, rhythm, toolPage, spending];
  const notes = t("* 仅含已知部分　— 暂无记录", "* Partial data  ·  — Unavailable");
  const nav = (i) => chapters.map((name, j) => `<a href="#p${j + 1}"${j === i ? ' aria-current="page"' : ""}>
    <b>0${j + 1}</b><span>${name}</span></a>`).join("");
  return `<!doctype html>
<html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${preview ? previewPolicy : offlinePolicy}">
<title>${t("账房猫 · 2026 年终总结", "Abacat · Wrapped 2026")}</title><style>${css}</style></head><body>
${pages.map((body, i) => `<section id="p${i + 1}" aria-label="${chapters[i]}"><div class="spread">
  <aside><h1>${headings[i]}</h1><nav>${nav(i)}</nav></aside>
  <article class="${i === 4 ? "bill" : "card"}">
  ${i === 4 ? "" : `<header><div><b>账房猫</b> Abacat</div><div>Wrapped 2026　·　0${i + 1}/05</div></header>`}
  ${body}</article><footer>${notes}　·　${t("公开 API 估算，非订阅账单", "API estimates, not subscription bills")}</footer>
  </div></section>`).join("")}
${preview ? `<div class="export"><button id="export-images" type="button"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>${t("下载图片集", "Download images")}</button><span role="status" id="export-status"></span></div>
<script>${exporter}</script>` : ""}</body></html>`;
}

function spendPage({ data, spend, t, period, months }) {
  const highest = peak(data.monthly, "costUSD");
  const maximum = highest?.costUSD;
  const last = Number(data.to.slice(5, 7));
  const mode = (rows, label, id) => {
    const rest = rows.slice(2);
    const items = rows.slice(0, 2);
    if (rest.length) items.push({
      name: t("其余", "Other"), costUSD: rest.reduce((sum, r) => sum + r.costUSD, 0),
      monthly: months.map((_, m) => rest.reduce((sum, r) => sum + (r.monthly[m] ?? 0), 0)),
    });
    const key = items.map(row => `<div>${escape(row.name)}<b>${money(row.costUSD, 2)}</b></div>`).join("");
    const bars = data.monthly.map(({ costUSD, requests, costPartial, requestsPartial }, m) => {
      const lead = peak(rows.map(r => ({ name: r.name, value: r.monthly[m] })), "value");
      const slices = items.map(r => `<i style="height:${ratio(r.monthly[m], maximum)}%"></i>`).join("");
      const text = `${months[m]} · ${part(money(costUSD, 2), costPartial)}`;
      return `<input type="radio" name="${id}" id="${id}${m}"${m + 1 === last ? " checked" : ""}>
        <label for="${id}${m}" title="${text}"><span>${slices}</span><b>${months[m]}</b></label>
        <div class="month-line"><b>${text}</b><span>${part(number(requests), requestsPartial)}
        ${t("次请求", "requests")} · ${escape(lead?.name ?? "—")}</span></div>`;
    }).join("");
    const summary = [
      [t("缓存节省", "Cache savings"), part(money(data.cache.savedUSD, 2), data.cache.partial)],
      [t("花费最高月", "Top month"), highest ? months[Number(highest.month.slice(5)) - 1] : "—"],
      [t("完整计价 Token", "Priced tokens"), compact(spend.pricedTokens)],
    ].map(([k, v]) => `<div>${k}<b>${v}</b></div>`).join("");
    const leaders = rows.slice(0, 5).map((r, i) => `<div>
      <b>0${i + 1}</b><span>${escape(r.name)}</span>
      <i style="--pct:${ratio(r.costUSD, rows[0].costUSD)}%"></i><strong>${money(r.costUSD, 2)}</strong></div>`).join("");
    return `<div class="breakdown" id="${id}"><div class="swatches">${key}</div>
      <div class="bars">${bars}</div><div class="metrics">${summary}</div>
      ${spend.unpricedTokens || spend.partial ? `<p class="notice">${compact(spend.unpricedTokens)} Token · ${t("计价或模型明细不完整，仅合计已知金额。", "Incomplete pricing or model data. Known costs only.")}</p>` : ""}
      <div class="leaders">${label}${leaders || " —"}</div></div>`;
  };
  return `<header><b>● LOCAL　·　2026</b><span>${t("年度花费", "Annual spend")}　·　05/05</span></header>
    <h2>${t("今年，我给 <mark>AI</mark> 花了多少钱？", "How much did I spend on <mark>AI</mark>?")}</h2>
    <strong class="amount">${part(money(data.costUSD, 2), data.costPartial)}</strong>
    <p>${t("美元 · 公开 API 标准价估算，非订阅账单", "USD · API rate estimates, not subscription bills")} · ${period}</p>
    <div class="modes">
      <input type="radio" name="mode" id="by-model" checked><label for="by-model">${t("按模型看", "By model")}</label>
      <input type="radio" name="mode" id="by-agent"><label for="by-agent">${t("按 Agent 看", "By agent")}</label>
      ${mode(spend.models, t("模型花费", "Model costs"), "model")}
      ${mode(spend.components, t("Agent 花费", "Agent costs"), "agent")}
    </div>`;
}

module.exports = { renderYearReview, previewPolicy };
