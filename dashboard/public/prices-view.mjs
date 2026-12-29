export function createPricesView(deps) {
  const { byId, api, issue, button, node, notify, setCallout, showMessage, t, formatRate, generation, mountMarkup, startCollection } = deps;
  const readonly = deps.isGuest?.() === true;
  mountMarkup("prices", pricesMarkup);
  if (readonly) {
    byId("refresh-all").hidden = true;
    byId("add-price").hidden = true;
    byId("refresh-feedback").hidden = true;
    byId("reprice-feedback").hidden = true;
    byId("prices").querySelector(".prices-table thead th:last-child")?.remove();
  }
  const rateFields = [
    ["input", "输入", "Input"],
    ["output", "输出", "Output"],
    ["cacheRead", "缓存读取", "Cache read"],
    ["cacheWrite", "缓存写入", "Cache write"],
    ["cacheWrite1h", "1h 缓存写", "1h write"],
  ];
  const pageSize = 40;
  const pricesView = byId("prices");
  const priceSearch = byId("price-search");
  const filter = byId("price-filter");
  const filters = { all: byId("price-all"), pending: filter, conflicts: byId("price-conflicts"), matches: byId("price-matches") };
  let active = "all";
  let pricesRequest;
  let priceOffset = 0;
  let priceSearchTimer;
  let priceRefreshTimer;
  let priceRefreshBusy = false;
  let refreshFetched = false;
  let refreshVersion = 0;
  let dialogs;
  let displayed, refreshState;

  function updatePriceActions() {
    byId("refresh-all").disabled = priceRefreshBusy;
    for (const element of pricesView.querySelectorAll("[data-price-refresh]")) {
      element.disabled = priceRefreshBusy;
    }
  }

  async function loadPrices({ retainData = false, includeRefresh = !readonly && !refreshFetched && !priceRefreshBusy } = {}) {
    if (readonly) includeRefresh = false;
    pricesRequest?.abort();
    const request = new AbortController();
    pricesRequest = request;
    clearTimeout(priceSearchTimer);
    if (!retainData) {
      delete pricesView.dataset.ready;
      byId("prices-data").hidden = true;
      byId("prices-loading").hidden = false;
    }
    setCallout("prices-error", "");
    const q = priceSearch.value.trim();
    const offset = priceOffset;
    const query = new URLSearchParams({ q, limit: String(pageSize), offset: String(offset) });
    const version = refreshVersion;
    if (includeRefresh) query.set("includeRefresh", "1");
    query.set("review", active);
    try {
      const { items, total, refresh, review } = await api(`/prices?${query}`, { signal: request.signal });
      if (request.signal.aborted) return;
      if (offset && offset >= total) {
        priceOffset = Math.max(0, Math.floor((total - 1) / pageSize) * pageSize);
        return loadPrices({ includeRefresh });
      }
      if (refresh && version === refreshVersion) {
        refreshFetched = true;
        showRefresh(refresh);
        if (refresh.status === "running") schedulePriceRefresh();
      }
      renderPrices(items, total, offset, q, review);
      byId("prices-data").hidden = false;
      pricesView.dataset.ready = "prices";
      return true;
    } catch (error) {
      if (request.signal.aborted || error.status === 401) return;
      setCallout("prices-error", issue(error, t("无法加载价格。", "Couldn't load prices.")));
      return false;
    } finally {
      if (pricesRequest === request) byId("prices-loading").hidden = true;
    }
  }

  function renderPrices(items, total, offset, query, review) {
    displayed = [items, total, offset, query, review];
    for (const [name, control] of Object.entries(filters)) {
      control.hidden = name !== "all" && !review[name] && active !== name;
      control.setAttribute("aria-pressed", String(active === name));
    }
    filter.textContent = t(`待处理 ${review.pending}`, `Pending (${review.pending})`);
    filters.conflicts.textContent = t(`价格冲突 ${review.conflicts}`, `Conflicts (${review.conflicts})`);
    filters.matches.textContent = t(`自动匹配 ${review.matches}`, `Auto-matched (${review.matches})`);
    byId("price-detected").textContent = t(`可见设备共用过 ${review.detected} 个模型`, `${review.detected} models used across visible devices`);
    byId("price-rows").replaceChildren(...items.flatMap(item =>
      item.choices && active === "conflicts" ? item.choices.map(choice => renderPrice(choice, item)) : [renderPrice(item)]));
    byId("price-rows").closest("table").hidden = !items.length;
    showMessage(byId("no-prices"), items.length ? "" : query ? t("没有匹配的模型。", "No matching models.")
      : active === "pending" ? t("没有待处理的模型。", "No pending models.")
      : active === "conflicts" ? t("没有价格冲突。", "No conflicting prices.")
      : active === "matches" ? t("暂无自动匹配记录。", "No automatic matches yet.")
      : readonly ? t("暂无模型价格。", "No model prices yet.")
      : t("点击「刷新全部」扫描本机记录并获取价格。", "Select Refresh all to scan local records and fetch prices."));
    byId("price-pagination").hidden = total <= pageSize;
    byId("price-previous").disabled = offset === 0;
    byId("price-next").disabled = offset + items.length >= total;
    byId("price-range").textContent = `${offset + 1}–${offset + items.length} / ${total}`;
    updatePriceActions();
  }

  function renderPrice(item, conflict) {
    const row = node("tr");
    row.setAttribute("role", "row");
    const model = node("th", null, item.model);
    model.scope = "row";
    model.setAttribute("role", "rowheader");
    const meta = [item.needsPrice ? (item.source?.startsWith("回落自 ") ? t("估价待确认", "Check estimate") : t("待定价", "Needs pricing"))
      : item.aliasOf ? t(`跟随 ${item.aliasOf}`, `Linked to ${item.aliasOf}`)
      : item.manual ? t("手动定价", "Manual price") : item.estimatedModel ? t(`估算（${item.estimatedModel}）`, `Estimate (${item.estimatedModel})`) : "", item.provider]
      .filter(Boolean).join(" · ");
    if (meta) model.append(node("span", item.needsPrice ? "model-meta price-pending" : "model-meta", meta));
    if (conflict || item.choices) {
      const label = conflict ? item.model === conflict.model ? t("当前采用", "In use") : t("备选报价", "Alternative")
        : t("价格冲突", "Conflicting prices");
      model.append(node("span", "model-meta price-pending", label));
      if (conflict && item.source) model.append(node("span", "model-meta", item.source));
    }
    if (item.matches) {
      const details = node("details", "price-matches model-meta");
      details.open = active === "matches" || !!priceSearch.value.trim();
      details.append(node("summary", null, t(`匹配记录 ${item.matches.length}`, `Matches (${item.matches.length})`)));
      const reasons = { case: t("大小写", "Letter case"), provider: t("提供商", "Provider"), verified: t("已核实别名", "Verified alias") };
      for (const match of item.matches) details.append(node("p", null, match.name + " · " + reasons[match.reason]));
      model.append(details);
    }
    row.append(model);
    for (const [key, chinese, english] of rateFields) {
      const cell = node("td", "rate-cell");
      const rate = item.rates[key];
      cell.setAttribute("role", "cell");
      const rateLabel = node("span", "rate-label", t(chinese, english));
      rateLabel.setAttribute("aria-hidden", "true");
      cell.append(rateLabel, document.createTextNode(rate == null ? "—" : formatRate(rate)));
      row.append(cell);
    }
    if (!readonly && (conflict || item.choices)) {
      const cell = node("td");
      cell.setAttribute("role", "cell");
      const choose = conflict && item.rates.input != null && item.rates.output != null && !item.source?.startsWith("回落自 ");
      const action = item.choices ? button(t("比较价格", "Compare"), () => selectFilter("conflicts", item.model))
        : choose ? button(t("保留此价", "Keep price"), element => keepPrice(item, conflict, element),
          t(`保留 ${item.model} 的报价`, `Keep quote for ${item.model}`))
        : button(t("填价格", "Set price"), element => openDialog("edit", item, element));
      cell.append(action);
      row.append(cell);
    } else if (!readonly) {
      const actions = node("td");
      actions.setAttribute("role", "cell");
      const group = node("div", "price-actions");
      const edit = button(item.needsPrice ? t("填价格", "Set price") : t("编辑", "Edit"), (element) => openDialog("edit", item, element), t(`编辑 ${item.model} 的价格`, `Edit price for ${item.model}`));
      edit.dataset.priceEdit = item.model;
      group.append(edit);
      if (item.needsPrice || item.aliasOf) {
        const link = button(item.aliasOf ? t("更改关联", "Relink") : t("关联价格", "Link"),
          (element) => openDialog("link", item, element), t(`为 ${item.model} 关联价格`, `Link pricing for ${item.model}`));
        link.dataset.priceLink = item.model;
        group.append(link);
      }
      if (!item.manual) {
        const refresh = button(t("刷新", "Refresh"), () => refreshPrices(item.model), t(`刷新 ${item.model} 的价格`, `Refresh price for ${item.model}`));
        refresh.dataset.priceRefresh = item.model;
        group.append(refresh);
      }
      actions.append(group);
      row.append(actions);
    }
    return row;
  }

  async function keepPrice(item, conflict, element) {
    if (readonly) return;
    element.disabled = true;
    try {
      const saved = await api(`/prices/${encodeURIComponent(conflict.model)}`, {
        method: "PUT", body: { keepKey: item.model, version: conflict.version },
      });
      await savedPrice(saved);
    } catch (error) {
      element.disabled = false;
      notify(error.status === 409 ? t("报价已变，请重新比较。", "Quotes changed. Compare them again.")
        : issue(error, t("未能保存价格。", "Couldn't save price.")), true);
      if (error.status === 409) await loadPrices({ retainData: true });
    }
  }

  function selectFilter(name, query) {
    active = active === name ? "all" : name;
    if (query) priceSearch.value = query;
    priceOffset = 0;
    loadPrices({ retainData: true });
  }
  for (const [name, control] of Object.entries(filters)) {
    control.addEventListener("click", () => selectFilter(name));
  }
  priceSearch.addEventListener("input", () => {
    priceOffset = 0;
    clearTimeout(priceSearchTimer);
    pricesRequest?.abort();
    priceSearchTimer = setTimeout(loadPrices, 180);
  });
  byId("prices-retry").addEventListener("click", () => loadPrices({ includeRefresh: !priceRefreshBusy }));
  byId("price-previous").addEventListener("click", () => {
    priceOffset -= pageSize;
    loadPrices().then(() => (byId("price-previous").disabled ? byId("price-next") : byId("price-previous")).focus());
  });
  byId("price-next").addEventListener("click", () => {
    priceOffset += pageSize;
    loadPrices().then(() => (byId("price-next").disabled ? byId("price-previous") : byId("price-next")).focus());
  });
  byId("add-price").addEventListener("click", (event) => openDialog("edit", null, event.currentTarget));
  byId("refresh-all").addEventListener("click", () => refreshPrices());

  async function openDialog(action, item, anchor) {
    if (readonly) return;
    try {
      const { createPriceDialogs } = await import("./price-dialogs.mjs");
      if (pricesView.hidden || !anchor.isConnected) return;
      dialogs ??= createPriceDialogs(deps, rateFields, savedPrice);
      dialogs[action](item, anchor);
    } catch {
      notify(t("无法打开价格窗口，请重试。", "Couldn't open the pricing dialog. Try again."), true);
    }
  }

  async function savedPrice(saved) {
    const session = generation();
    notify(saved.aliasOf ? t("已关联价格。", "Pricing linked.") : t("价格已保存。", "Price saved."));
    byId("reprice-feedback").hidden = !saved.repriceNeeded;
    await loadPrices({ retainData: true });
    if (pricesView.hidden || session !== generation()) return;
    const edits = [...pricesView.querySelectorAll("[data-price-edit]")];
    const edited = edits.find(element => element.dataset.priceEdit === saved.model);
    (edited ?? edits[0] ?? (filter.hidden ? priceSearch : filter)).focus({ preventScroll: true });
  }

  function setRefreshStatus(message, error = false) {
    const feedback = byId("refresh-feedback");
    feedback.toggleAttribute("data-error", error);
    feedback.hidden = !message;
    byId("refresh-status").textContent = message;
  }

  function showRefresh(state) {
    refreshState = state;
    const { status, model, error, repriceNeeded, result } = state;
    priceRefreshBusy = status === "running";
    byId("cancel-refresh").hidden = !priceRefreshBusy;
    if (typeof repriceNeeded === "boolean") byId("reprice-feedback").hidden = !repriceNeeded;
    updatePriceActions();
    if (result?.fetchFailed) return setRefreshStatus(t("无法获取最新价格，已保留本地价格。", "Couldn't fetch the latest prices. Local rates were kept."), true);
    if (result?.unmatched?.length) {
      const count = result.unmatched.length;
      return setRefreshStatus(model ? t(`${model} 没有匹配的新报价。`, `No matching quote for ${model}.`)
        : t(`已查询最新目录。${count} 项没有匹配报价，已保留本地价格。`, `Checked the latest catalog. No match for ${count} entries. Local rates were kept.`));
    }
    switch (status) {
      case "running": setRefreshStatus(model ? t(`正在刷新 ${model}…`, `Refreshing ${model}…`) : t("正在刷新价格…", "Refreshing prices…")); break;
      case "succeeded": setRefreshStatus(model ? t(`${model} 的价格已刷新。`, `${model} prices refreshed.`) : t("价格已刷新。", "Prices refreshed.")); break;
      case "failed": setRefreshStatus(issue(error, t("刷新价格失败，请重试。", "Couldn't refresh prices. Try again.")), true); break;
      case "cancelled": setRefreshStatus(t("刷新已取消。", "Refresh canceled.")); break;
      default: setRefreshStatus("");
    }
  }

  async function checkPriceRefresh({ previousRunning = false } = {}) {
    if (readonly) return;
    clearTimeout(priceRefreshTimer);
    const requestGeneration = generation();
    const version = ++refreshVersion;
    try {
      const result = await api("/prices/refresh");
      if (requestGeneration !== generation() || version !== refreshVersion) return;
      showRefresh(result);
      if (result.status === "running") schedulePriceRefresh();
      else if (previousRunning && (result.status === "succeeded" || result.result?.changed) && !pricesView.hidden) {
        loadPrices({ retainData: true });
      }
    } catch (error) {
      if (error.status === 401 || requestGeneration !== generation() || version !== refreshVersion) return;
      showRefresh({ status: "idle" });
      if (previousRunning) setRefreshStatus(issue(error, t("无法读取刷新状态，请重试。", "Couldn't check refresh status. Try again.")), true);
    }
  }

  function schedulePriceRefresh() {
    clearTimeout(priceRefreshTimer);
    priceRefreshTimer = setTimeout(() => checkPriceRefresh({ previousRunning: true }), 1000);
  }

  async function refreshPrices(model, cancel = false) {
    if (readonly) return;
    if (!cancel && priceRefreshBusy) return;
    const requestGeneration = generation();
    const version = ++refreshVersion;
    clearTimeout(priceRefreshTimer);
    byId("cancel-refresh").disabled = true;
    showRefresh({ status: "running", model });
    try {
      const result = await api("/prices/refresh", cancel
        ? { method: "DELETE" } : { method: "POST", body: model ? { model } : {} });
      if (requestGeneration !== generation() || version !== refreshVersion) return;
      showRefresh(result);
      if (result.status === "running") schedulePriceRefresh();
      else if (result.status === "succeeded" || result.result?.changed) loadPrices({ retainData: true });
    } catch (error) {
      if (error.status === 401 || requestGeneration !== generation() || version !== refreshVersion) return;
      if (error.status === 409) checkPriceRefresh({ previousRunning: true });
      else if (cancel) {
        setRefreshStatus(issue(error, t("无法取消刷新，请重试。", "Couldn't cancel refresh. Try again.")), true);
        schedulePriceRefresh();
      } else showRefresh({ status: "failed", model, error });
    } finally {
      byId("cancel-refresh").disabled = false;
    }
  }

  byId("cancel-refresh").addEventListener("click", () => refreshPrices(undefined, true));
  byId("reprice").addEventListener("click", () => startCollection(true));

  return {
    open: () => loadPrices({ includeRefresh: !priceRefreshBusy }),
    refresh: () => loadPrices({ retainData: true, includeRefresh: !priceRefreshBusy }),
    translate() {
      if (displayed) renderPrices(...displayed);
      if (refreshState) showRefresh(refreshState);
    },
    close: () => {
      byId("price-dialog")?.close();
      byId("price-link-dialog")?.close();
      pricesRequest?.abort();
      clearTimeout(priceSearchTimer);
    },
    checkRefresh: checkPriceRefresh,
  };
}
