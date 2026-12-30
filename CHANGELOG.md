# Changelog

[简体中文](docs/CHANGELOG.zh.md)

## 1.7.1 - 2026-12-30

- Fix desktop session search missing direct children when searching by parent ID.

## 1.7.0 - 2026-12-30

- Find desktop sessions by project, title or short ID. Inspect costs and tool activity locally or request an explanation with your own model key.
- Share verified project and session names with individual linked dashboards on request.

## 1.6.1 - 2026-12-29

- Keep expanded usage rankings continuous, move Collapse below the list and show the Orca cost total in the footer.

## 1.6.0 - 2026-12-29

- Group equivalent price keys, compare conflicting quotes and review matches across visible devices. Fill missing Kimi K3.2 Flash and Antigravity Claude 5.5 Medium estimates.

## 1.5.3 - 2026-12-29

- Resolve same-provider LiteLLM aliases on refresh and include offline Gemini Helium rates for Antigravity. Allow up to 60 seconds for manual catalog downloads.

## 1.5.2 - 2026-12-29

- Backfill Antigravity usage from Orca on macOS. Copies of the same generation count once.

## 1.5.1 - 2026-12-29

- Select Last 24 hours across Usage, Compare, Sessions, Tools & skills and Tasks on desktop.

## 1.5.0 - 2026-12-29

- Create a usage card on your phone with a QR code linking to Abacat on GitHub. Costs, devices and sessions stay off the image.
- Tap Orca on the mobile overview or breakdown to see model usage and costs, then open matching sessions.
- Show token counts over 10 million in millions (M) on desktop and mobile.

## 1.4.0 - 2026-12-29

- Match Orca sessions from current Codex, Claude Code and Kimi clients, including large Orca databases. The next sync also links historical usage where creation records remain.
- Expand Model breakdown under Orca on the desktop Usage page to see tokens, share and estimated cost per model.

## 1.3.3 - 2026-12-29

- Omit dashboard-only hosts from device lists after the first remote report. Waiting for the first collection no longer exposes the host name.

## 1.3.2 - 2026-12-28

- Open the 2026 recap in a new tab and download its five portrait PNG cards in a single ZIP. The spending image reflects the selected month and breakdown.

## 1.3.1 - 2026-12-28

- Backfill conversation turns and tool, MCP and subagent calls from all readable logs on the first sync after installation or upgrade. Annual reviews now include records older than 90 days.

## 1.3.0 - 2026-12-27

- Administrators can download a standalone 2026 year in review with usage, cache efficiency, coding activity, tools and estimated API costs.
- Refresh the current dashboard view without reloading the page. Projects & sessions now includes estimated USD cost per session.

## 1.2.5 - 2026-12-27

- Switch the Usage token chart in place between Daily/Hourly bars and a Cumulative area curve (preference saved locally). Usage comparison trends and the mobile trend chart also support a Cumulative mode.
- Scheduled ledger backups now default to weekly (every 7 days) and keep at most 1 automatic backup. Configure retention and interval via `backup.json` next to the ledger or `AIUSAGE_BACKUP_INTERVAL_DAYS` and `AIUSAGE_BACKUP_KEEP`.
- Show a Tailscale setup hint and a direct link to the connection guide in Scan on phone. Local dashboards show the command with the current port. QR codes and pairing still require HTTPS.

## 1.2.2 - 2026-12-24

- Align Usage and Compare timelines. Today and yesterday show hourly data without comparing a partial day to a full day. Cost accumulates from the selected start and the distribution defaults to the full range.

## 1.2.1 - 2026-12-24

- Connect a second HTTPS dashboard with `enroll --secondary`. Scheduled uploads collect once, send to the primary first and track changes separately for each dashboard.
- Cache analysis and usage rankings now show every entry in lists of up to five, even for small shares. Project charts no longer group a single project under Other.

## 1.2.0 - 2026-12-23

- Compare usage trends and shares by model, agent or device, filter the breakdown and export daily values.

## 1.1.7 - 2026-12-22

- Fixed a blank dashboard after sign-in when the startup script uses Windows line endings.

## 1.1.6 - 2026-12-22

- Scheduled uploads, collection and the dashboard no longer inspect project Git files. Project grouping uses session metadata.

## 1.1.5 - 2026-12-22

- New installations include 181 offline pricing entries. Use **Prices → Refresh all** to add bundled rates to an existing cache.
- Looking up a linked price offline also loads its target if the cache lacks it.
- Widget rankings recognize the newly bundled model names.

## 1.1.4 - 2026-12-22

- Scheduled uploads no longer report that automatic sync is off when the device's schedule is active.
- The Mac dashboard now recognizes a stopped boot service even when the service helper misses the system's disabled setting.

## 1.1.3 - 2026-12-21

- Public demo operators can enable local traffic logs and measure how long pages stay visible. Both features are off by default.

## 1.1.2 - 2026-12-21

- The desktop **Cross-platform agents** panel lists token counts for each agent used through Orca. Select an agent to open matching sessions.
- Demo dashboards can display tool and skill rankings from another dashboard with guest access enabled.

## 1.1.1 - 2026-12-21

- Guests can view tool and skill rankings on desktop and mobile, including original tool, MCP server and skill names.
- Set `AIUSAGE_DASHBOARD_ALLOW_ANONYMOUS=true` to enable read-only guest access on a managed dashboard. It is off by default.

## 1.1.0 - 2026-12-21

- Compare token use by task and project. Review sessions, correct categories, merge projects and hide private titles. Project names and session titles can be synced separately over trusted SSH.
- Rank built-in tools, skills and MCP servers by calls, retries and response size. Open related sessions, review 12 token-saving tips and compare similar tasks. Sharing tool statistics over SSH is opt-in.
- Keep the same date range across desktop views. On macOS, filter sessions launched from Orca without counting their usage twice.
- Browse sessions and tool rankings on mobile. Use Display mode to turn a spare phone into a usage monitor.
- Sync pricing caches from the dashboard host to collectors over signed HTTPS or trusted SSH.
- Watch the [20-second demo](docs/media/abacat-demo.mp4) or download the [bilingual highlights page](docs/highlights.html) and open it in your browser.

## 1.0.2 - 2026-12-17

- Shorten both quick starts and link directly to illustrated device setup and Mac hosting instructions.

## 1.0.1 - 2026-12-17

- Both READMEs lead with the local-first pitch, add release, license, Node and platform badges, and a when-to-choose section, and play the demo video inline.
- The dashboard stays in local-fallback mode until its own background collection is observed, instead of briefly reporting the launchd schedule.
- Explore a week of usage in the [English](docs/product.html) or [Chinese](docs/product.zh.html) product guide. Download the HTML file and open it in a browser to try the charts offline.
- Check hourly usage for today and yesterday. Hover over or tap a slice in session and cache charts to see the figures.
- See totals for all matching sessions alongside the filters. Desktop controls take less space.
- Compare cache reads and hit rates by model and agent. Expand smaller groups or open matching sessions.
- Open sessions directly and reuse ledger calculations when switching between sessions or checking cache usage.
- Open Sessions from desktop navigation or mobile Details. Updated collectors backfill available timing and context counts for the past 90 days and sync them without conversation text.
- Use the interactive mobile preview without leaving the desktop navigation.

- Add an AI assistant guide that starts with the ZIP for everyday use. Use `status --json` to check dashboard health and usage collection separately.
- Keep background collection running with an existing HTTPS proxy using `start --origin`. Enabling startup at login saves the current address and port.
- Attempt to restore the previous managed Mac dashboard if an upgrade fails. Intentionally stopped dashboards stay stopped after upgrades.

- Add OpenCode usage collection, per-model cost breakdowns in daily and mobile views, a language globe icon on Appearance, and automatic SSH discovery of standard CLI and managed dashboard paths.
- Limit concurrent snapshot uploads, authentication attempts and collection time. Incorrect widget pairing attempts leave the code usable until it expires.
- Bound log and pricing downloads, check external SQLite sources and restrict local cache and log permissions. Reports filter unsafe terminal text and private model paths without changing aggregate usage.

- Run `node bin/abacat.js start` on macOS, Windows or Ubuntu for a local background dashboard, API and collection. Check it with `status`, stop it with `stop`, or opt in to desktop login startup with `autostart enable`.
- Long SQLite scans on Node.js 22.15 keep their statement alive during garbage collection. Node.js 24 is recommended.

- **Abacat** (账房猫) now installs only the `abacat` command. [Rerun the installer](docs/maintenance.md#updates-and-removal) to migrate recognized launchers and repair a renamed macOS collector path. Existing data and pairings stay in place. Routine upgrades reuse valid shared launchers without `sudo`. Standard SSH installation paths are recognized automatically.

- The mobile dashboard loads the chart and totals in parallel. After midnight it labels an older snapshot with its actual date and waits for a device's first sync before reporting zero. Returning from Scriptable checks whether pairing succeeded even after the code expires.

- Installation checks the actual CLI, dashboard and PWA files and reports conflicting commands on PATH. The first dashboard preview works before its directory exists. `abacat ui init` and `./manage.sh init` preserve existing passwords, sessions and widget pairing.

- Theme and language changes now apply while usage is loading. Click outside Appearance or press Esc to dismiss it. Switching languages reuses the data already displayed in Prices, Manage and Sources.

- Install the dashboard on a phone, filter usage by device, and compare token shares by agent or model. The optional always-on view works in portrait and landscape.
- On desktops with an HTTPS dashboard address, **Scan on phone** generates a link and QR code valid for 5 minutes. Phones without an active session still require sign-in.
- Overview, Details and Always on now share one time range for totals, costs, devices, rankings, breakdowns and charts. Today is the default unless a range was saved. Today and 24 hours plot hourly usage. The 7-day and 30-day views plot daily usage and compare equal periods. Picker choices apply immediately. Tap outside or press Esc to dismiss.
- The 24-hour view sums reported hours, marks gaps and omits period comparisons. SSH and signed HTTPS snapshots can include hourly agent and model counts in `hourlyTools`. Older hourly totals remain usable without substituting daily breakdowns. The external API is unchanged.
- The [iPhone Lock Screen widget](docs/iphone-widget.md) replaces hourly Web Push alerts. It shows today's tokens, the latest sync time, the top agent and its leading model. Desktop QR pairing enables rankings by default; on an older paired phone, choose **More → Lock Screen widget → Show rankings** and update the existing Scriptable script. iOS schedules refreshes.
- Dashboard sessions expire after 7 days of inactivity or 30 days from sign-in, whichever comes first. Refreshes count as activity. Keeping the screen awake alone does not.
- If a refresh fails, the open mobile view keeps the last successful snapshot and shows a small yellow notice below the sync time. Starting offline shows a reconnect page without saved usage or account data.

## 0.1.0

- Manage read-only tokens and view API examples in the dashboard. Test source paths, scan on demand and add agents that use a supported log format.
- The dashboard renders usage totals and charts on the server and loads interactive controls on demand.
- Dependency-free CLI, initial package and installation tooling for macOS and Linux, and an experimental Windows entry.
- English and Chinese dashboard with dark mode, first-run guidance, stale device status, model detail and data-source discovery.
- Signed device enrollment and scoped read-only API access. Both SSH and HTTPS snapshot receivers accept windowed updates and keep older dates.
- Nine collectors share a provider registry. The ledger tracks partial collection and retries incomplete files.
- Local catalog overrides, cancelable price refresh, and an action to import updated rates.
- MIT licensing, a bilingual usage guide, and synthetic smoke and benchmarking tools.
