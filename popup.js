"use strict";

let currentTabId = null;
let state = { items: [], segmentCount: 0 };
let activeFilter = "all";
let toastTimer = null;

const elements = {
  clearButton: document.querySelector("#clearButton"),
  audioCancelButton: document.querySelector("#audioCancelButton"),
  audioNameDialog: document.querySelector("#audioNameDialog"),
  audioNameError: document.querySelector("#audioNameError"),
  audioNameForm: document.querySelector("#audioNameForm"),
  audioNameInput: document.querySelector("#audioNameInput"),
  audioSuffixes: document.querySelectorAll(".audio-suffix"),
  emptyState: document.querySelector("#emptyState"),
  list: document.querySelector("#mediaList"),
  mediaCount: document.querySelector("#mediaCount"),
  searchInput: document.querySelector("#searchInput"),
  segmentCount: document.querySelector("#segmentCount"),
  statusText: document.querySelector("#statusText"),
  template: document.querySelector("#mediaItemTemplate"),
  toast: document.querySelector("#toast")
};

function formatBytes(bytes) {
  if (!bytes) return "大小未知";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function labelFor(kind) {
  return { video: "视频", audio: "音频", manifest: "流媒体", media: "媒体" }[kind] || "媒体";
}

function hostFor(url) {
  try { return new URL(url).hostname; } catch { return url; }
}

function showToast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("show");
  toastTimer = setTimeout(() => elements.toast.classList.remove("show"), 1800);
}

function describeDownload(download) {
  if (download.state === "in_progress") return "正在下载…";
  if (download.state === "complete") return `已下载：${download.filename}`;
  return `下载失败：${MediaUtils.downloadErrorText(download.error)}`;
}

function askAudioName(filename, extension) {
  for (const suffix of elements.audioSuffixes) suffix.textContent = `.${extension}`;
  const suggestedName = String(filename || "").replace(/\.[^.]+$/, "");
  elements.audioNameInput.value = suggestedName;
  elements.audioNameError.hidden = true;
  elements.audioNameDialog.showModal();
  elements.audioNameInput.focus();
  elements.audioNameInput.select();

  return new Promise((resolve) => {
    const finish = (name) => {
      elements.audioNameForm.removeEventListener("submit", onSubmit);
      elements.audioCancelButton.removeEventListener("click", onCancel);
      elements.audioNameDialog.removeEventListener("cancel", onCancel);
      elements.audioNameDialog.close();
      resolve(name);
    };
    const onSubmit = (event) => {
      event.preventDefault();
      const name = elements.audioNameInput.value.trim();
      if (!name || !/[^<>:"/\\|?*\u0000-\u001f. ]/.test(name)) {
        elements.audioNameError.hidden = false;
        elements.audioNameInput.focus();
        return;
      }
      finish(name);
    };
    const onCancel = (event) => {
      event.preventDefault();
      finish(null);
    };
    elements.audioNameForm.addEventListener("submit", onSubmit);
    elements.audioCancelButton.addEventListener("click", onCancel);
    elements.audioNameDialog.addEventListener("cancel", onCancel);
  });
}

function visibleItems() {
  const query = elements.searchInput.value.trim().toLowerCase();
  return (state.items || []).filter((item) => {
    const filterMatches = activeFilter === "all" || item.kind === activeFilter;
    const queryMatches = !query || `${item.filename} ${item.url}`.toLowerCase().includes(query);
    return filterMatches && queryMatches;
  });
}

function render() {
  const items = visibleItems();
  elements.mediaCount.textContent = String((state.items || []).length);
  elements.segmentCount.textContent = String(state.segmentCount || 0);
  elements.list.replaceChildren();

  for (const item of items) {
    const fragment = elements.template.content.cloneNode(true);
    const card = fragment.querySelector(".media-card");
    const icon = fragment.querySelector(".kind-icon");
    const filename = fragment.querySelector(".filename");
    const pill = fragment.querySelector(".kind-pill");
    const meta = fragment.querySelector(".meta");
    const host = fragment.querySelector(".host");
    const downloadStatus = fragment.querySelector(".download-status");
    const copyButton = fragment.querySelector(".copy-button");
    const downloadButton = fragment.querySelector(".download-button");

    icon.classList.add(item.kind);
    filename.textContent = item.filename;
    filename.title = item.filename;
    pill.textContent = item.extension || labelFor(item.kind);
    meta.textContent = `${labelFor(item.kind)} · ${item.mime || "类型未知"} · ${formatBytes(item.size)}`;
    host.textContent = hostFor(item.url);
    host.title = item.url;
    card.dataset.id = item.id;
    if (item.download) {
      downloadStatus.hidden = false;
      downloadStatus.classList.toggle("failed", item.download.state === "interrupted");
      downloadStatus.textContent = describeDownload(item.download);
      downloadStatus.title = downloadStatus.textContent;
    }

    copyButton.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(item.url);
        showToast("链接已复制");
      } catch {
        showToast("复制失败，请重试");
      }
    });

    downloadButton.addEventListener("click", async () => {
      const audioName = item.kind === "audio"
        ? await askAudioName(item.filename, MediaUtils.audioExtension(item.extension, item.mime))
        : null;
      if (item.kind === "audio" && audioName === null) return;
      downloadButton.disabled = true;
      downloadButton.lastChild.textContent = " 启动中";
      try {
        const response = await chrome.runtime.sendMessage({
          type: "DOWNLOAD_MEDIA",
          tabId: currentTabId,
          url: item.url,
          filename: item.filename,
          kind: item.kind,
          extension: item.extension,
          mime: item.mime,
          referer: item.referer,
          audioName,
          saveAs: false
        });
        showToast(response && response.ok ? "已开始下载" : (response && response.error) || "下载失败");
      } catch (error) {
        showToast(error.message || "下载失败");
      } finally {
        downloadButton.disabled = false;
        downloadButton.lastChild.textContent = " 下载";
      }
    });

    elements.list.appendChild(fragment);
  }

  const hasItems = items.length > 0;
  elements.list.hidden = !hasItems;
  elements.emptyState.hidden = hasItems;
  if (!hasItems && (state.items || []).length > 0) {
    elements.emptyState.querySelector("h2").textContent = "没有匹配的资源";
    elements.emptyState.querySelector("p").textContent = "尝试切换筛选条件或清空搜索内容。";
  } else {
    elements.emptyState.querySelector("h2").textContent = "等待媒体数据";
    elements.emptyState.querySelector("p").textContent = "播放页面中的音频或视频，识别到的资源会实时出现在这里。";
  }
}

async function refresh() {
  if (currentTabId == null) return;
  try {
    const response = await chrome.runtime.sendMessage({ type: "GET_MEDIA", tabId: currentTabId });
    if (response && response.ok) state = response.state;
    render();
  } catch {
    elements.statusText.textContent = "暂时无法读取监控结果";
  }
}

document.querySelectorAll(".filter").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".filter").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    activeFilter = button.dataset.filter;
    render();
  });
});

elements.searchInput.addEventListener("input", render);
elements.clearButton.addEventListener("click", async () => {
  if (currentTabId == null) return;
  await chrome.runtime.sendMessage({ type: "CLEAR_MEDIA", tabId: currentTabId });
  state = { items: [], segmentCount: 0 };
  render();
  showToast("当前页面记录已清空");
});

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.tabId !== currentTabId) return;
  if (message.type === "MEDIA_UPDATED") refresh();
  if (message.type === "DOWNLOAD_FINISHED") showToast(describeDownload(message.result));
});

(async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null || !/^https?:/i.test(tab.url || "")) {
    elements.statusText.textContent = "此页面不支持监控";
    elements.clearButton.disabled = true;
    render();
    return;
  }
  currentTabId = tab.id;
  elements.statusText.textContent = `正在监听 · ${hostFor(tab.url)}`;
  await refresh();
})();
