"use strict";

const { openLedger } = require("../lib/ledger-store.js");

// Only exact public service names can appear on a shared card.
const publicServers = new Map([
  ["browseros-neo", "BrowserOS Neo"], ["codex_apps", "Codex Apps"],
  ["ai-memory", "AI Memory"], ["code-review-graph", "Code Review Graph"], ["node_repl", "Node REPL"],
  ["browseros", "BrowserOS"], ["context7", "Context7"], ["github", "GitHub"],
  ["playwright", "Playwright"], ["figma", "Figma"], ["notion", "Notion"],
  ["slack", "Slack"], ["filesystem", "Filesystem"], ["fetch", "Fetch"],
  ["memory", "Memory"], ["puppeteer", "Puppeteer"], ["chrome-devtools", "Chrome DevTools"],
]);

function readYearTools(year = 2026) {
  // Initial collection can skip older transcripts, even for an otherwise populated year.
  const missing = { builtin: null, mcp: null, subagents: null, servers: [], partial: true };
  let db;
  try {
    db = openLedger(false);
    // Session totals can cross New Year. Match the launch tools counted by
    // tool-history's subagentCalls, excluding collaboration controls.
    const rows = db.prepare(`
      SELECT kind, CASE WHEN kind='mcp' THEN server END AS service,
        SUM(CASE WHEN kind='subagent' AND name NOT IN
          ('Agent','Task','dispatch_agent','invoke_subagent','spawn_agent') THEN 0 ELSE calls END) AS count
      FROM tool_calls
      WHERE day BETWEEN ? AND ?
      GROUP BY kind, service
      ORDER BY count DESC, service
    `).all(`${year}-01-01`, `${year}-12-31`);
    if (!rows.length && !db.prepare("SELECT 1 FROM tool_sessions WHERE last_at >= ? AND first_at < ? LIMIT 1")
      .get(new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime())) return missing;

    const result = { builtin: 0, mcp: 0, subagents: 0, servers: [], partial: true };
    let anonymous = 0;
    for (const { kind, service, count } of rows) {
      if (kind === "builtin") result.builtin += count;
      if (kind === "subagent") result.subagents += count;
      if (kind === "mcp") {
        result.mcp += count;
        if (count > 0 && result.servers.length < 4) {
          const name = publicServers.get(service) ?? `MCP ${++anonymous}`;
          result.servers.push({ name, count });
        }
      }
    }
    return result;
  } catch {
    // The optional local ledger or tool schema may be unavailable on a dashboard host.
    return missing;
  } finally {
    db?.close();
  }
}

module.exports = { readYearTools };
