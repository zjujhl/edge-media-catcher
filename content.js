(function () {
  "use strict";

  const seen = new Set();
  let queue = [];
  let flushTimer = null;

  function enqueue(url, mime = "", resourceType = "") {
    if (!url || !/^https?:/i.test(url) || seen.has(url)) return;
    seen.add(url);
    queue.push({ url, mime, resourceType });
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 120);
  }

  function isPoster(url) {
    for (const video of document.querySelectorAll("video[poster]")) {
      if (video.poster === url) return true;
    }
    return false;
  }

  function enqueueResource(entry) {
    if (entry.initiatorType === "video" && isPoster(entry.name)) return;
    enqueue(entry.name, "", entry.initiatorType || "");
  }

  function flush() {
    if (!queue.length) return;
    const items = queue;
    queue = [];
    chrome.runtime.sendMessage({ type: "PAGE_MEDIA_CANDIDATES", items }).catch(() => {});
  }

  function scanMediaElements(root = document) {
    const elements = root.querySelectorAll
      ? root.querySelectorAll("video, audio, video source, audio source")
      : [];
    for (const element of elements) {
      const url = element.currentSrc || element.src || element.getAttribute("src");
      enqueue(url, element.type || "", element.tagName.toLowerCase());
    }

    const metaSelectors = [
      'meta[property="og:video"]',
      'meta[property="og:video:url"]',
      'meta[property="og:audio"]',
      'meta[property="og:audio:url"]',
      'meta[name="twitter:player:stream"]'
    ];
    if (root.querySelectorAll) {
      for (const meta of root.querySelectorAll(metaSelectors.join(","))) {
        enqueue(meta.content, "", "media");
      }
    }
  }

  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) enqueueResource(entry);
    });
    observer.observe({ type: "resource", buffered: true });
  } catch {
    for (const entry of performance.getEntriesByType("resource")) enqueueResource(entry);
  }

  const MEDIA_SELECTOR = "video, audio, video source, audio source";

  const domObserver = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes" && mutation.target.matches(MEDIA_SELECTOR)) {
        const target = mutation.target;
        enqueue(target.currentSrc || target.src || target.getAttribute("src"), target.type || "", "media");
      }
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches && node.matches(MEDIA_SELECTOR)) {
          enqueue(node.currentSrc || node.src || node.getAttribute("src"), node.type || "", "media");
        }
        scanMediaElements(node);
      }
    }
  });

  function start() {
    scanMediaElements(document);
    domObserver.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["src"]
    });
  }

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
