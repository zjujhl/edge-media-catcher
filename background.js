importScripts("media-utils.js");

const MAX_ITEMS_PER_TAB = 250;
const RETRYABLE_ERRORS = new Set([
  "SERVER_FORBIDDEN", "SERVER_UNAUTHORIZED", "SERVER_BAD_CONTENT", "SERVER_FAILED"
]);
const state = { tabs: {}, downloads: {}, fetches: {} };
const segmentUrls = new Map();
const requestReferers = new Map();
let nextRuleId = 1;
let readyPromise = restoreState();
let persistTimer = null;

async function restoreState() {
  try {
    const saved = await chrome.storage.session.get("mediaCatcherState");
    if (saved.mediaCatcherState && typeof saved.mediaCatcherState === "object") {
      Object.assign(state.tabs, saved.mediaCatcherState.tabs || {});
      Object.assign(state.downloads, saved.mediaCatcherState.downloads || {});
      Object.assign(state.fetches, saved.mediaCatcherState.fetches || {});
    }
  } catch {
    // Session storage is best-effort; live monitoring still works in memory.
  }
  try {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    nextRuleId = Math.max(0, ...rules.map((rule) => rule.id)) + 1;
  } catch {
    // Rules only matter for retries; ordinary downloads work without them.
  }
}

function schedulePersist(immediate = false) {
  if (persistTimer) clearTimeout(persistTimer);
  const write = () => {
    persistTimer = null;
    chrome.storage.session.set({ mediaCatcherState: state }).catch(() => {});
  };
  if (immediate) write();
  else persistTimer = setTimeout(write, 350);
}

function blankTabState() {
  return { items: [], segmentCount: 0, lastSegmentAt: 0, updatedAt: Date.now() };
}

function getTabState(tabId) {
  const key = String(tabId);
  if (!state.tabs[key]) state.tabs[key] = blankTabState();
  return state.tabs[key];
}

// The network listener and the page script both report the same segment.
function isNewSegment(tabId, url) {
  if (!segmentUrls.has(tabId)) segmentUrls.set(tabId, new Set());
  const urls = segmentUrls.get(tabId);
  if (urls.has(url)) return false;
  urls.add(url);
  return true;
}

function notifyPopup(tabId) {
  chrome.runtime.sendMessage({ type: "MEDIA_UPDATED", tabId }).catch(() => {});
}

async function recordCandidate(candidate) {
  await readyPromise;
  const tabId = Number(candidate.tabId);
  if (!Number.isInteger(tabId) || tabId < 0 || !/^https?:/i.test(candidate.url || "")) return;

  const classification = MediaUtils.classifyMedia(
    candidate.url,
    candidate.mime,
    candidate.resourceType,
    candidate.disposition
  );
  if (!classification) return;

  const normalizedUrl = MediaUtils.normalizeUrl(candidate.url);
  const tabState = getTabState(tabId);
  tabState.updatedAt = Date.now();
  if (classification.kind === "segment") {
    if (!isNewSegment(tabId, normalizedUrl)) return;
    tabState.segmentCount += 1;
    tabState.lastSegmentAt = Date.now();
    schedulePersist();
    notifyPopup(tabId);
    return;
  }

  const existing = tabState.items.find((item) => item.normalizedUrl === normalizedUrl);
  if (existing && existing.source === "network" && candidate.source === "page") {
    // Response headers are more reliable than what the page can tell us.
    existing.lastSeenAt = Date.now();
    existing.referer ??= candidate.referer;
    schedulePersist();
    return;
  }

  const next = {
    id: existing ? existing.id : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    url: candidate.url,
    normalizedUrl,
    kind: classification.kind,
    extension: classification.ext,
    filename: MediaUtils.filenameFor(candidate.url, candidate.disposition, classification),
    mime: MediaUtils.cleanMime(candidate.mime),
    size: Number(candidate.size) || 0,
    statusCode: Number(candidate.statusCode) || 0,
    source: candidate.source || "network",
    referer: candidate.referer,
    detectedAt: existing ? existing.detectedAt : Date.now(),
    lastSeenAt: Date.now()
  };

  if (existing) {
    Object.assign(existing, {
      ...next,
      mime: next.mime || existing.mime,
      size: next.size || existing.size,
      statusCode: next.statusCode || existing.statusCode,
      referer: next.referer ?? existing.referer
    });
  } else {
    tabState.items.unshift(next);
    if (tabState.items.length > MAX_ITEMS_PER_TAB) tabState.items.length = MAX_ITEMS_PER_TAB;
  }

  schedulePersist(true);
  updateBadge(tabId, tabState.items.length);
  notifyPopup(tabId);
}

function updateBadge(tabId, count) {
  const text = count > 99 ? "99+" : count > 0 ? String(count) : "";
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#0f766e" }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text }).catch(() => {});
}

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    if (details.tabId < 0) return;
    requestReferers.set(details.requestId, MediaUtils.headerValue(details.requestHeaders, "referer"));
  },
  {
    urls: ["<all_urls>"],
    types: ["main_frame", "sub_frame", "media", "object", "xmlhttprequest", "other"]
  },
  ["requestHeaders", "extraHeaders"]
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => { requestReferers.delete(details.requestId); },
  { urls: ["<all_urls>"] }
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    // Undefined means unknown; an empty string means the page sent none.
    const referer = requestReferers.get(details.requestId);
    requestReferers.delete(details.requestId);
    if (details.tabId < 0 || details.method === "OPTIONS") return;
    const mime = MediaUtils.headerValue(details.responseHeaders, "content-type");
    const disposition = MediaUtils.headerValue(details.responseHeaders, "content-disposition");
    const size = MediaUtils.responseSize(details.responseHeaders, details.statusCode);
    recordCandidate({
      tabId: details.tabId,
      url: details.url,
      mime,
      disposition,
      size,
      statusCode: details.statusCode,
      resourceType: details.type,
      referer,
      source: "network"
    });
  },
  { urls: ["<all_urls>"] },
  ["responseHeaders"]
);

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0 || details.type !== "main_frame") return;
    readyPromise.then(() => clearTab(details.tabId));
  },
  { urls: ["<all_urls>"], types: ["main_frame"] }
);

function clearTab(tabId) {
  state.tabs[String(tabId)] = blankTabState();
  segmentUrls.delete(tabId);
  updateBadge(tabId, 0);
  schedulePersist(true);
  notifyPopup(tabId);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  readyPromise.then(() => {
    delete state.tabs[String(tabId)];
    segmentUrls.delete(tabId);
    schedulePersist(true);
  });
});

// Extension downloads carry no Referer and the browser does not let extensions
// add one, so sites that check it refuse them. Such downloads are retried as a
// fetch from the offscreen document, where a session rule can set the header.
// The rules match only this extension's own requests, never the page's, and
// retries run one at a time so that two downloads cannot mix up their headers.
async function addRefererRules(id, url, referer) {
  const rule = (ruleId, priority, value, condition) => ({
    id: ruleId,
    priority,
    action: {
      type: "modifyHeaders",
      requestHeaders: [{ header: "referer", operation: "set", value }]
    },
    condition: {
      ...condition,
      initiatorDomains: [chrome.runtime.id],
      tabIds: [chrome.tabs.TAB_ID_NONE],
      resourceTypes: ["xmlhttprequest"]
    }
  });
  await chrome.declarativeNetRequest.updateSessionRules({
    addRules: [
      rule(id, 2, referer, {
        urlFilter: `|${MediaUtils.normalizeUrl(url)}|`,
        isUrlFilterCaseSensitive: true
      }),
      // Redirect targets only learn the site, not the full page address.
      rule(id + 1, 1, `${new URL(referer).origin}/`, {})
    ]
  });
}

function setItemDownload(tabId, url, download) {
  const tabState = state.tabs[String(tabId)];
  const normalizedUrl = MediaUtils.normalizeUrl(url);
  const item = tabState && tabState.items.find((entry) => entry.normalizedUrl === normalizedUrl);
  if (item) item.download = download;
  schedulePersist(true);
  notifyPopup(tabId);
}

function reportResult(job, result) {
  setItemDownload(job.tabId, job.url, result);
  chrome.runtime.sendMessage({ type: "DOWNLOAD_FINISHED", tabId: job.tabId, result }).catch(() => {});
}

// `job` is { tabId, url, filename, referer, saveAs }; `sourceUrl` is what the
// browser actually downloads: the media address, or a blob holding a retry.
async function startDownload(job, sourceUrl = job.url) {
  await readyPromise;
  const downloadId = await chrome.downloads.download({
    url: sourceUrl,
    filename: `媒体流捕获器/${job.filename}`,
    saveAs: job.saveAs,
    conflictAction: "uniquify"
  });
  state.downloads[downloadId] = { ...job, retried: sourceUrl !== job.url };
  setItemDownload(job.tabId, job.url, { state: "in_progress" });
  return downloadId;
}

async function finishDownload(downloadId) {
  await readyPromise;
  const [download] = await chrome.downloads.search({ id: downloadId });
  const job = state.downloads[downloadId];
  if (!job || (download && download.state === "in_progress")) return;
  delete state.downloads[downloadId];

  const error = (download && download.error) || "";
  if (!job.retried && job.referer && RETRYABLE_ERRORS.has(error)) {
    chrome.downloads.erase({ id: downloadId }).catch(() => {});
    await retryWithReferer(job);
    return;
  }
  reportResult(job, {
    state: download ? download.state : "interrupted",
    error,
    filename: download ? download.filename.split(/[\\/]/).pop() : ""
  });
  closeOffscreenIfIdle();
}

function retryWithReferer(job) {
  const id = nextRuleId;
  nextRuleId += 2;
  state.fetches[id] = { job, active: false };
  schedulePersist(true);
  return startNextFetch();
}

async function startNextFetch() {
  const queue = Object.entries(state.fetches);
  if (!queue.length || queue.some(([, entry]) => entry.active)) return;
  const [key, entry] = queue[0];
  const id = Number(key);
  entry.active = true;
  schedulePersist(true);
  try {
    await addRefererRules(id, entry.job.url, entry.job.referer);
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["BLOBS"],
        justification: "带来源页信息重新获取被网站拒绝的媒体文件"
      });
    }
    await chrome.runtime.sendMessage({ type: "OFFSCREEN_FETCH", id, url: entry.job.url });
  } catch {
    await finishFetch(id, { error: "SERVER_FORBIDDEN" });
  }
}

async function finishFetch(id, { blobUrl, error }) {
  await readyPromise;
  const entry = state.fetches[id];
  if (!entry) return;
  const { job } = entry;
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id, id + 1] }).catch(() => {});
  if (blobUrl) {
    try {
      const downloadId = await startDownload(job, blobUrl);
      delete state.fetches[id];
      finishDownload(downloadId);
    } catch {
      error = "FILE_FAILED";
    }
  }
  if (error) {
    delete state.fetches[id];
    reportResult(job, { state: "interrupted", error, filename: "" });
  }
  schedulePersist(true);
  await startNextFetch();
  closeOffscreenIfIdle();
}

// Closing the document also releases the blobs it created.
function closeOffscreenIfIdle() {
  const busy = Object.keys(state.fetches).length > 0
    || Object.values(state.downloads).some((job) => job.retried);
  if (!busy) chrome.offscreen.closeDocument().catch(() => {});
}

chrome.downloads.onChanged.addListener((delta) => {
  if (delta.state && delta.state.current !== "in_progress") finishDownload(delta.id);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === "PAGE_MEDIA_CANDIDATES") {
    const tabId = sender.tab && sender.tab.id;
    for (const item of message.items || []) {
      recordCandidate({
        tabId,
        url: item.url,
        mime: item.mime || "",
        resourceType: item.resourceType || "",
        referer: MediaUtils.refererFor(sender.url, item.url),
        source: "page"
      });
    }
    return false;
  }

  if (message && message.type === "OFFSCREEN_DONE") {
    finishFetch(message.id, message);
    return false;
  }

  if (message && message.type === "GET_MEDIA") {
    readyPromise.then(() => {
      const tabState = getTabState(Number(message.tabId));
      sendResponse({ ok: true, state: tabState });
    });
    return true;
  }

  if (message && message.type === "CLEAR_MEDIA") {
    readyPromise.then(() => {
      clearTab(Number(message.tabId));
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message && message.type === "DOWNLOAD_MEDIA") {
    const rawUrl = String(message.url || "");
    if (!/^https?:/i.test(rawUrl)) {
      sendResponse({ ok: false, error: "仅支持下载 HTTP/HTTPS 地址" });
      return false;
    }
    let filename;
    if (message.kind === "audio") {
      filename = MediaUtils.audioDownloadFilename(
        message.audioName,
        MediaUtils.audioExtension(message.extension, message.mime)
      );
      if (!filename) {
        sendResponse({ ok: false, error: "请先输入音频文件名" });
        return false;
      }
    } else {
      filename = MediaUtils.safeFilename(message.filename || "media");
    }
    startDownload({
      tabId: Number(message.tabId),
      url: rawUrl,
      filename,
      referer: message.referer || "",
      saveAs: Boolean(message.saveAs)
    }).then(
      (downloadId) => {
        sendResponse({ ok: true, downloadId });
        // Small files can finish before the download was being tracked.
        finishDownload(downloadId);
      },
      (error) => sendResponse({ ok: false, error: error.message || "下载失败" })
    );
    return true;
  }

  return false;
});
