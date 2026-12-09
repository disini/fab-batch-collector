
/**
 * Fab Batch Collector v2.0
 * https://github.com/disini/fab-batch-collector
 *
 * Based on Fab Batch Add Enhanced by Bathur:
 * https://gist.github.com/Bathur/4cc1ab17a2b09e706485eb95307ac73f
 *
 * Experimental. Unofficial Fab API integration.
 * Does not automatically start collecting.
 */
(() => {
  "use strict";

  if (location.hostname !== "www.fab.com") {
    console.error("[FabCollector] Open www.fab.com first.");
    return;
  }

  if (window.fabCollector?.status?.().running) {
    console.warn("[FabCollector] Stop the existing task first.");
    return;
  }

  const VERSION = "2.0.0";
  const PREFIX = "[FabCollector]";
  const STORAGE = "fab-batch-collector-v2";
  const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log = (...args) => console.log(PREFIX, ...args);
  const warn = (...args) => console.warn(PREFIX, ...args);

  const state = {
    running: false,
    paused: false,
    stop: false,
    inspected: 0,
    added: 0,
    already: 0,
    skipped: 0,
    failed: 0,
    lastError: null
  };

  const processed = new Set();
  const failures = new Map();
  const skipped = new Map();

  function loadHistory() {
    try {
      const data = JSON.parse(localStorage.getItem(STORAGE) || "{}");
      return data && typeof data === "object" ? data : {};
    } catch {
      return {};
    }
  }

  const history = loadHistory();

  function saveHistory() {
    try {
      localStorage.setItem(STORAGE, JSON.stringify(history));
    } catch (e) {
      warn("Unable to save local history:", e.message);
    }
  }

  function csrf() {
    const cookie = document.cookie
      .split(";")
      .map(x => x.trim())
      .find(x => x.startsWith("fab_csrftoken="));

    return cookie
      ? decodeURIComponent(cookie.slice("fab_csrftoken=".length))
      : null;
  }

  function collect() {
    const result = new Map();

    document.querySelectorAll('a[href*="/listings/"]').forEach(a => {
      const path = new URL(a.href, location.href).pathname;
      const id = path.match(/\/listings\/([a-f0-9-]{36})(?:\/|$)/i)?.[1];

      if (!id || !UUID.test(id)) return;

      const card = a.closest(".nTa5u2sc");
      if (!card) return;

      const name = (
        a.textContent ||
        a.getAttribute("aria-label") ||
        id
      ).trim().replace(/\s+/g, " ").slice(0, 100);

      result.set(id, { id, name });
    });

    return [...result.values()];
  }

  function status() {
    return {
      version: VERSION,
      ...state,
      discovered: collect().length,
      processedThisSession: processed.size,
      savedHistory: Object.keys(history).length,
      failedItems: failures.size,
      skippedItems: skipped.size
    };
  }

  function preview() {
    const items = collect();

    console.table(items.slice(0, 30).map(item => ({
      name: item.name,
      id: item.id,
      history: history[item.id]?.status || "new"
    })));

    log("Discovered:", items.length);
    log("CSRF available:", !!csrf());
    log("Saved history:", Object.keys(history).length);

    return {
      count: items.length,
      csrfPresent: !!csrf()
    };
  }

  class HttpError extends Error {
    constructor(status, message) {
      super(message || `HTTP ${status}`);
      this.status = status;
    }
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);

    try {
      const response = await fetch(url, {
        credentials: "include",
        ...options,
        signal: controller.signal
      });

      if ([401, 403, 429].includes(response.status)) {
        state.stop = true;
        throw new HttpError(
          response.status,
          `HTTP ${response.status}: task stopped`
        );
      }

      if (!response.ok && response.status !== 409) {
        throw new HttpError(response.status);
      }

      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  function numericPrice(value) {
    if (typeof value === "number") {
      return Number.isFinite(value) ? value : null;
    }

    if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim())) {
      return Number(value);
    }

    if (value && typeof value === "object") {
      for (const key of ["amount", "value"]) {
        const n = numericPrice(value[key]);
        if (n !== null) return n;
      }
    }

    return null;
  }

  function getOfferPrice(offer) {
    for (const key of ["price", "finalPrice", "discountedPrice"]) {
      if (offer[key] !== undefined && offer[key] !== null) {
        return numericPrice(offer[key]);
      }
    }
    return null;
  }

  function getOfferId(offer) {
    const id = offer.offerId ?? offer.offer_id;
    return typeof id === "string" && id.trim() ? id : null;
  }

  function licenseTier(offer) {
    const fields = [
      offer.licenseType,
      offer.license_type,
      offer.license?.type,
      offer.license?.name,
      offer.name,
      offer.title
    ].filter(x => typeof x === "string");

    const text = fields.join(" ").toLowerCase();

    if (/\bprofessional\b/.test(text)) return "professional";
    if (/\bstandard\b/.test(text)) return "standard";
    if (/\bpersonal\b/.test(text)) return "personal";

    return "unknown";
  }

  function selectOffer(info) {
    const offers = Array.isArray(info?.offers)
      ? info.offers
      : Array.isArray(info)
        ? info
        : null;

    if (!offers) {
      return { offer: null, reason: "Unsupported offers structure" };
    }

    const eligible = offers.filter(o =>
      o &&
      getOfferId(o) &&
      getOfferPrice(o) === 0
    );

    if (!eligible.length) {
      return { offer: null, reason: "No confirmed free offer" };
    }

    const unique = [...new Map(
      eligible.map(o => [getOfferId(o), o])
    ).values()];

    if (unique.length === 1) {
      return { offer: unique[0], reason: "Single free offer" };
    }

    // Never select an offer based only on its array position.
    const professional = unique.filter(
      o => licenseTier(o) === "professional"
    );

    if (professional.length === 1) {
      return {
        offer: professional[0],
        reason: "Explicit Professional license"
      };
    }

    const standard = unique.filter(
      o => licenseTier(o) === "standard"
    );

    if (standard.length === 1) {
      return {
        offer: standard[0],
        reason: "Explicit Standard license"
      };
    }

    return {
      offer: null,
      reason: `Ambiguous free offers (${unique.length})`
    };
  }

  function record(item, result, reason = "") {
    history[item.id] = {
      name: item.name,
      status: result,
      reason,
      updatedAt: new Date().toISOString()
    };
    saveHistory();
  }

  async function processItem(item) {
    const token = csrf();

    if (!token) {
      state.stop = true;
      throw new Error("Missing fab_csrftoken");
    }

    const headers = {
      Accept: "application/json",
      "X-CSRFToken": token,
      "X-Requested-With": "XMLHttpRequest"
    };

    const response = await request(
      `/i/listings/${item.id}/prices-infos`,
      { headers }
    );

    const info = await response.json();
    const selection = selectOffer(info);

    if (!selection.offer) {
      state.skipped++;
      skipped.set(item.id, {
        ...item,
        reason: selection.reason
      });

      record(item, "skipped", selection.reason);
      warn("Skipped:", item.name, selection.reason);
      return;
    }

    const form = new FormData();
    form.append("offer_id", getOfferId(selection.offer));

    const addResponse = await request(
      `/i/listings/${item.id}/add-to-library`,
      {
        method: "POST",
        headers: {
          ...headers,
          Accept: "application/json, text/plain, */*"
        },
        body: form
      }
    );

    if (addResponse.status === 409) {
      state.already++;
      record(item, "already");
      log("Already in library:", item.name);
      return;
    }

    // HTTP success means request accepted, not independently
    // verified in My Library.
    state.added++;
    record(item, "accepted", selection.reason);

    log("Request accepted:", item.name, selection.reason);
  }

  function findScrollable() {
    const elements = [document.scrollingElement];

    for (const el of document.querySelectorAll("main, section, div")) {
      const style = getComputedStyle(el);

      if (
        /(auto|scroll)/.test(style.overflowY) &&
        el.scrollHeight > el.clientHeight + 100 &&
        el.clientHeight > 200
      ) {
        elements.push(el);
      }
    }

    return elements
      .filter(Boolean)
      .sort((a, b) =>
        (b.scrollHeight - b.clientHeight) -
        (a.scrollHeight - a.clientHeight)
      )[0] || document.scrollingElement;
  }

  async function scrollMore() {
    const container = findScrollable();

    const before = collect().length;
    const oldTop = container.scrollTop;

    container.scrollTop = container.scrollHeight;

    if (container === document.scrollingElement) {
      window.scrollTo(0, document.documentElement.scrollHeight);
    }

    await sleep(2500);

    return {
      newItems: collect().length - before,
      moved: container.scrollTop !== oldTop
    };
  }

  async function start({
    limit = 1,
    delayMs = 2000,
    autoScroll = false,
    retrySkipped = false
  } = {}) {
    if (state.running) {
      warn("Task already running");
      return;
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new Error("limit must be between 1 and 500");
    }

    if (!Number.isInteger(delayMs) || delayMs < 1500) {
      throw new Error("delayMs must be at least 1500");
    }

    if (!csrf()) {
      throw new Error("Missing CSRF cookie");
    }

    if (!confirm(`Process up to ${limit} Fab assets?`)) return;

    state.running = true;
    state.paused = false;
    state.stop = false;
    state.lastError = null;

    let attempted = 0;
    let emptyRounds = 0;

    try {
      while (!state.stop && attempted < limit) {
        const candidates = collect().filter(item => {
          if (processed.has(item.id)) return false;

          const previous = history[item.id]?.status;

          if (previous === "accepted" || previous === "already") {
            return false;
          }

          if (previous === "skipped" && !retrySkipped) {
            return false;
          }

          return true;
        });

        if (!candidates.length) {
          if (!autoScroll || emptyRounds >= 4) break;

          const result = await scrollMore();

          emptyRounds = result.newItems > 0
            ? 0
            : emptyRounds + 1;

          continue;
        }

        for (const item of candidates) {
          if (state.stop || attempted >= limit) break;

          while (state.paused && !state.stop) {
            await sleep(250);
          }

          if (state.stop) break;

          processed.add(item.id);
          attempted++;
          state.inspected++;

          try {
            await processItem(item);
          } catch (error) {
            state.failed++;
            state.lastError = error.message;

            failures.set(item.id, {
              ...item,
              error: error.message
            });

            record(item, "failed", error.message);
            console.error(PREFIX, item.name, error.message);
          }

          if (!state.stop) await sleep(delayMs);
        }
      }
    } finally {
      state.running = false;
      log("Batch finished:", status());
    }
  }

  function report() {
    const records = Object.entries(history).map(([id, value]) => ({
      id,
      ...value
    }));

    const counts = {};

    for (const r of records) {
      counts[r.status] = (counts[r.status] || 0) + 1;
    }

    console.table(counts);
    return { counts, records };
  }

  function exportHistory() {
    const json = JSON.stringify({
      version: VERSION,
      exportedAt: new Date().toISOString(),
      records: history
    }, null, 2);

    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");

    a.href = url;
    a.download = "fab-collector-history.json";
    a.click();

    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function resetHistory() {
    if (state.running) {
      warn("Stop the running task first.");
      return;
    }

    if (!confirm("Delete saved local collection history?")) return;

    for (const key of Object.keys(history)) delete history[key];
    localStorage.removeItem(STORAGE);
    processed.clear();
    failures.clear();
    skipped.clear();

    log("Local history cleared.");
  }

  window.fabCollector = {
    version: VERSION,
    preview,
    start,
    status,
    report,
    exportHistory,
    resetHistory,
    failures: () => [...failures.values()],
    skipped: () => [...skipped.values()],
    pause() {
      state.paused = true;
      log("Paused");
    },
    resume() {
      state.paused = false;
      log("Resumed");
    },
    stop() {
      state.stop = true;
      state.paused = false;
      log("Stop requested");
    }
  };

  log(`v${VERSION} loaded. Run fabCollector.preview() first.`);
})();
