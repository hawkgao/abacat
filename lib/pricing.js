"use strict";
const os = require("node:os");
const path = require("node:path");
const { fileJSON } = require("./file-json.js");

const maxCatalogBytes = 16 * 1024 * 1024;
const missingCache = Symbol("missing price cache");
const rateField = /^(?:input_cost_per_token|output_cost_per_token|cache_read_input_token_cost|cache_creation_input_token_cost)(?:_above_\d+hr)?(?:_above_\d{1,9}k_tokens)?(?:_priority|_ultrafast|_flex|_batches)?$/;
const isRecord = (value) => value != null && typeof value === "object" && !Array.isArray(value);
const rateIsValid = (value) => num(value) != null && value >= 0;
const multiplierIsValid = (value) => num(value) != null && value > 0;
const multiplierFields = ["fast", "us"];
const quoteMetadata = ["litellm_provider", "mode", "model_display_name", "source"];
const cacheTextFields = [...quoteMetadata, "estimated_model", "manual_price_reference_source", "price_alias"];
const quoteTextIsValid = (value) => typeof value === "string" && value.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(value);

function validRates(entry) {
  return Object.entries(entry).every(([key, value]) => !rateField.test(key) || value === null || rateIsValid(value));
}

function validPeriod(period, previous) {
  const from = period?.from;
  if (!isRecord(period) || typeof from !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(from) || from <= previous) return false;
  const date = new Date(from);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === from && validRates(period) &&
    validMultipliers(period.provider_specific_entry);
}

function validPeriods(periods) {
  return Array.isArray(periods) && periods.every((period, i) => validPeriod(period, i ? periods[i - 1].from : ""));
}

function validMultipliers(entry) {
  return entry == null || (isRecord(entry) && multiplierFields.every((field) =>
    entry[field] == null || multiplierIsValid(entry[field])));
}

function isPricingEntry(entry) {
  return isRecord(entry) && validRates(entry) && validMultipliers(entry.provider_specific_entry) &&
    (entry.effective_rates == null || validPeriods(entry.effective_rates)) &&
    cacheTextFields.every((field) => entry[field] == null || typeof entry[field] === "string");
}

function validatePricingCache(cache) {
  if (!isRecord(cache)) throw Error("Expected a JSON object.");
  if (Object.values(cache).some((entry) => entry !== null && !isPricingEntry(entry))) {
    throw Error("Invalid pricing cache entry.");
  }
}

function isModelIdentifier(model) {
  if (typeof model !== "string") return false;
  const name = model.trim();
  // Keep provider/model identifiers, but do not publish paths or URLs as model names.
  return !!name && name !== "unknown" && name !== "<synthetic>" &&
    !/[\p{Cc}\\]|:\/\//u.test(model) && !/^(?:~|\.\.?|[a-z]:)?\//i.test(name);
}

function priceFile() {
  const cacheDir = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return process.env.AIUSAGE_PRICING_CACHE || path.join(cacheDir, "aiusage", "pricing-cache.json");
}

function readPricingFile(file, fallback) {
  try {
    const loaded = fileJSON(file, missingCache);
    if (loaded === missingCache && fallback === null) return null;
    const cache = loaded === missingCache ? fallback : loaded;
    validatePricingCache(cache);
    return cache;
  } catch (error) {
    throw Object.assign(new Error("Could not read the pricing cache at " + file + ". Repair it or restore a backup, then refresh prices.", {
      cause: error,
    }), { code: "ERR_AIUSAGE_PRICE_CACHE" });
  }
}

function loadPricingCache() {
  return readPricingFile(priceFile(), require("./pricing-cache.json"));
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

// A cache can contain several spellings in arbitrary order after a signed sync.
// Compare all billing fields (including dated/tiered rates), not provenance.
function quoteSignature(entry) {
  if (!entry) return null;
  const fields = Object.keys(entry).filter(k => rateField.test(k) ||
    ["effective_rates", "provider_specific_entry", "price_alias", "model_display_name"].includes(k));
  return JSON.stringify(Object.fromEntries(fields.map(k => [k, entry[k]])), (_, value) =>
    isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
}

function priceGroups(cache) {
  const groups = new Map();
  for (const [name, entry] of Object.entries(cache ?? {})) {
    const id = name.toLowerCase();
    const group = groups.get(id);
    if (!group) groups.set(id, { name, entry, names: [name], conflict: false });
    else group.names.push(name);
  }
  for (const [id, group] of groups) {
    if (group.names.length === 1) continue;
    const rank = name => {
      const price = cache[name];
      if (!price) return 0;
      if (price.manual_price) return 5;
      if (price.price_alias) return 4;
      if (isFallback(price)) return 1;
      return rateIsValid(price.input_cost_per_token) && rateIsValid(price.output_cost_per_token) ? 3 : 2;
    };
    group.names.sort((a, b) => rank(b) - rank(a) || Number(b === id) - Number(a === id) || (a < b ? -1 : 1));
    group.name = group.names[0];
    group.entry = cache[group.name];
    group.conflict = new Set(group.names.filter(n => cache[n]).map(n => quoteSignature(cache[n]))).size > 1;
  }
  return groups;
}

const priceIndices = new WeakMap();
function lookupPrice(cache, model) {
  if (!priceIndices.has(cache)) priceIndices.set(cache, priceGroups(cache));
  return priceIndices.get(cache).get(String(model).toLowerCase())?.entry ?? null;
}

// LiteLLM 语义：缓存读/写价未单列时按输入价计；输入/输出价缺失按 0（待补）。
function computeCost(entry, t) {
  if (!entry) return 0;
  const inC = num(entry.input_cost_per_token) ?? 0;
  const outC = num(entry.output_cost_per_token) ?? 0;
  const readC = num(entry.cache_read_input_token_cost) ?? inC;
  const createC = num(entry.cache_creation_input_token_cost) ?? inC;
  return (
    (t.input || 0) * inC +
    (t.output || 0) * outC +
    (t.cacheRead || 0) * readC +
    (t.cacheCreation || 0) * createC
  );
}

const isOpenAiModel = (name) => /^(?:openai\/)?gpt-[^/]+$/i.test(name);
const isFallback = (entry) => /^回落自 /.test(entry?.source);

function usableOpenAi(entry) {
  if (isFallback(entry)) return false;
  if (entry?.litellm_provider != null && entry.litellm_provider !== "openai") return false;
  return [entry?.input_cost_per_token, entry?.output_cost_per_token]
    .every((rate) => num(rate) != null && rate >= 0);
}

const priceUrl = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

function findOpenAiPrice(catalog, name) {
  if (!isOpenAiModel(name)) return null;
  const model = name.replace(/^openai\//i, "").toLowerCase();
  const aliases = [model, `openai/${model}`];
  for (const alias of aliases) {
    let hit;
    if (catalog instanceof Map) {
      hit = catalog.get(alias);
    } else {
      const key = Object.hasOwn(catalog, alias)
        ? alias
        : Object.keys(catalog).find((candidate) => candidate.toLowerCase() === alias);
      if (key) hit = { key, entry: catalog[key] };
    }
    if (usableOpenAi(hit?.entry)) return hit;
  }
  return null;
}

function quoteFields(entry) {
  const quote = Object.fromEntries(Object.entries(entry)
    .filter(([key, value]) => rateField.test(key) && (value === null || rateIsValid(value))));
  const multipliers = entry.provider_specific_entry;
  if (multipliers === null) {
    quote.provider_specific_entry = null;
  } else if (multipliers) {
    quote.provider_specific_entry = Object.fromEntries(multiplierFields
      .filter((key) => Object.hasOwn(multipliers, key)).map((key) => [key, multipliers[key]]));
  }
  return quote;
}

function readCatalog(json) {
  const catalog = JSON.parse(json);
  if (!isRecord(catalog)) throw Error("Invalid price catalog");
  const quotes = Object.create(null);
  const aliases = [];
  for (const [name, entry] of Object.entries(catalog)) {
    if (!isModelIdentifier(name) || name.length > 256 || /[\s\p{Cf}]/u.test(name) ||
        /^(?:__proto__|constructor|prototype)$/i.test(name) || !isPricingEntry(entry) ||
        quoteMetadata.some((field) => entry[field] != null && !quoteTextIsValid(entry[field]))) continue;
    if (Object.hasOwn(entry, "alias_of")) {
      if (Object.keys(entry).length === 1 && typeof entry.alias_of === "string") {
        aliases.push([name, entry.alias_of]);
      }
      continue;
    }
    const quote = quoteFields(entry);
    for (const field of quoteMetadata) {
      if (entry[field] != null) quote[field] = entry[field];
    }
    if (entry.effective_rates === null) {
      quote.effective_rates = null;
    } else if (Array.isArray(entry.effective_rates)) {
      quote.effective_rates = entry.effective_rates.map((period) => ({ from: period.from, ...quoteFields(period) }));
    }
    quotes[name] = quote;
  }
  // LiteLLM publishes some response IDs as pointers, e.g. gemini/gemini-4-helium.
  // Resolve one hop within a provider, using only sanitized, concrete quotes.
  for (const [name, target] of aliases) {
    const slash = name.indexOf("/");
    if (slash <= 0 || !target.startsWith(name.slice(0, slash + 1))) continue;
    const quote = quotes[target];
    if (quote?.litellm_provider !== name.slice(0, slash) || Object.hasOwn(catalog[target], "alias_of")) continue;
    quotes[name] = quote;
  }
  return quotes;
}

async function fetchPricingCatalog({ manualRefresh = false } = {}) {
  const response = await fetch(priceUrl, { redirect: "error", signal: AbortSignal.timeout(manualRefresh ? 60_000 : 15_000) });
  const tooLarge = () => Error("Price catalog exceeds the 16 MiB download limit");
  if (!response.ok || Number(response.headers.get("content-length")) > maxCatalogBytes) {
    await response.body?.cancel().catch(() => {});
    throw response.ok ? tooLarge() : Error(`HTTP ${response.status}`);
  }
  if (!response.body) throw Error("Empty price catalog response");
  const bytes = Buffer.allocUnsafe(maxCatalogBytes);
  let length = 0;
  for await (const chunk of response.body) {
    if (length + chunk.byteLength > maxCatalogBytes) throw tooLarge();
    bytes.set(chunk, length);
    length += chunk.byteLength;
  }
  try {
    return readCatalog(bytes.toString("utf8", 0, length));
  } catch (error) {
    throw new Error("Invalid price catalog", { cause: error });
  }
}

module.exports = {
  computeCost, fetchPricingCatalog, findOpenAiPrice, isFallback, isModelIdentifier, isOpenAiModel, loadPricingCache,
  isPricingEntry, lookupPrice, priceGroups, num, priceFile, readPricingFile, usableOpenAi, validatePricingCache,
};
