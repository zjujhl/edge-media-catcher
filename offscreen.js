"use strict";

function errorCodeFor(status) {
  if (status === 401) return "SERVER_UNAUTHORIZED";
  if (status === 403) return "SERVER_FORBIDDEN";
  if (status === 404 || status === 410) return "SERVER_BAD_CONTENT";
  return "SERVER_FAILED";
}

async function fetchMedia(url) {
  // A server that never answers must not block the retries queued behind it.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch(url, { credentials: "include", signal: controller.signal });
    clearTimeout(timer);
    if (!response.ok) return { error: errorCodeFor(response.status) };
    return { blobUrl: URL.createObjectURL(await response.blob()) };
  } catch {
    return { error: "NETWORK_FAILED" };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "OFFSCREEN_FETCH") return false;
  // Reply at once and report later: the service worker may sleep meanwhile.
  sendResponse({ ok: true });
  fetchMedia(message.url).then((result) => {
    chrome.runtime.sendMessage({ type: "OFFSCREEN_DONE", id: message.id, ...result }).catch(() => {});
  });
  return false;
});
