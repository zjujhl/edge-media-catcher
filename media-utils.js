(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.MediaUtils = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VIDEO_EXTENSIONS = new Set([
    "mp4", "m4v", "webm", "mov", "mkv", "avi", "wmv", "flv", "ogv", "3gp"
  ]);
  const AUDIO_EXTENSIONS = new Set([
    "mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus", "weba", "amr"
  ]);
  const MANIFEST_EXTENSIONS = new Set(["m3u8", "mpd"]);
  const IMAGE_EXTENSIONS = new Set([
    "jpg", "jpeg", "png", "gif", "webp", "avif", "svg", "bmp", "ico", "jfif", "heic"
  ]);
  const SEGMENT_EXTENSIONS = new Set(["ts", "m4s", "cmfv", "cmfa"]);

  function headerValue(headers, name) {
    if (!Array.isArray(headers)) return "";
    const found = headers.find((header) =>
      String(header.name || "").toLowerCase() === name.toLowerCase()
    );
    return found && typeof found.value === "string" ? found.value : "";
  }

  function cleanMime(value) {
    return String(value || "").split(";", 1)[0].trim().toLowerCase();
  }

  function extensionFromUrl(rawUrl) {
    try {
      const pathname = new URL(rawUrl).pathname;
      const lastPart = pathname.slice(pathname.lastIndexOf("/") + 1);
      const match = lastPart.match(/\.([a-z0-9]{2,5})$/i);
      return match ? match[1].toLowerCase() : "";
    } catch {
      return "";
    }
  }

  function classifyMedia(rawUrl, mimeValue, resourceType, disposition = "") {
    const mime = cleanMime(mimeValue);
    const dispositionName = filenameFromDisposition(disposition);
    const ext = extensionFromUrl(rawUrl) || extensionFromUrl(`https://local/${encodeURIComponent(dispositionName)}`);

    if (
      mime.includes("mpegurl") ||
      mime === "application/vnd.apple.mpegurl" ||
      mime === "application/dash+xml" ||
      MANIFEST_EXTENSIONS.has(ext)
    ) {
      return { kind: "manifest", ext: ext || (mime.includes("dash") ? "mpd" : "m3u8") };
    }

    if (SEGMENT_EXTENSIONS.has(ext) || mime === "video/mp2t") {
      return { kind: "segment", ext: ext || "ts" };
    }

    if (mime.startsWith("video/") || VIDEO_EXTENSIONS.has(ext)) {
      return { kind: "video", ext: ext || extensionFromMime(mime) || "mp4" };
    }

    if (mime.startsWith("audio/") || AUDIO_EXTENSIONS.has(ext)) {
      return { kind: "audio", ext: ext || extensionFromMime(mime) || "mp3" };
    }

    // A <video poster> image also reports "video" as its initiator type.
    if (mime.startsWith("image/") || IMAGE_EXTENSIONS.has(ext)) return null;

    if (resourceType === "video") {
      return { kind: "video", ext: ext || "mp4" };
    }

    if (resourceType === "audio") {
      return { kind: "audio", ext: ext || "mp3" };
    }

    if (resourceType === "media" && /^https?:/i.test(rawUrl)) {
      return { kind: "media", ext: ext || "bin" };
    }

    return null;
  }

  function extensionFromMime(mime) {
    const map = {
      "video/mp4": "mp4",
      "video/webm": "webm",
      "video/quicktime": "mov",
      "audio/mpeg": "mp3",
      "audio/mp4": "m4a",
      "audio/aac": "aac",
      "audio/wav": "wav",
      "audio/x-wav": "wav",
      "audio/flac": "flac",
      "audio/ogg": "ogg",
      "audio/webm": "weba"
    };
    return map[mime] || "";
  }

  // The browser corrects the extension from the response type, so prefer that
  // type. audio/ogg is skipped because it also covers .opus and .oga.
  function audioExtension(ext, mimeValue) {
    const byMime = extensionFromMime(cleanMime(mimeValue));
    if (AUDIO_EXTENSIONS.has(byMime) && byMime !== "ogg") return byMime;
    if (AUDIO_EXTENSIONS.has(ext)) return ext;
    return byMime || "mp3";
  }

  function filenameFromDisposition(value) {
    if (!value) return "";
    const utf8Match = value.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (utf8Match) {
      try {
        return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ""));
      } catch {
        return utf8Match[1].trim().replace(/^"|"$/g, "");
      }
    }
    const basicMatch = value.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
    return basicMatch ? (basicMatch[1] || basicMatch[2] || "").trim() : "";
  }

  function safeFilename(name) {
    const cleaned = String(name || "")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .replace(/[. ]+$/g, "")
      .trim();
    return cleaned.slice(0, 180) || "media";
  }

  function audioDownloadFilename(basename, ext = "mp3") {
    const name = String(basename || "").trim().replace(/\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|weba|amr)$/i, "");
    const safeName = safeFilename(name);
    if (safeName === "media" && !name.trim()) return "";
    return `${safeName.replace(/\.+$/g, "")}.${ext}`;
  }

  function filenameFor(rawUrl, disposition, classification) {
    let name = filenameFromDisposition(disposition);
    if (!name) {
      try {
        const pathname = new URL(rawUrl).pathname;
        name = decodeURIComponent(pathname.slice(pathname.lastIndexOf("/") + 1));
      } catch {
        name = "";
      }
    }
    name = safeFilename(name);
    const currentExt = /\.([a-z0-9]{2,5})$/i.test(name);
    if (!currentExt && classification && classification.ext) {
      name += `.${classification.ext}`;
    }
    return name;
  }

  function normalizeUrl(rawUrl) {
    try {
      const url = new URL(rawUrl);
      url.hash = "";
      return url.href;
    } catch {
      return String(rawUrl || "");
    }
  }

  function parseContentLength(value) {
    const size = Number.parseInt(value, 10);
    return Number.isFinite(size) && size >= 0 ? size : 0;
  }

  // A 206 response's Content-Length covers only the requested range.
  function responseSize(headers, statusCode) {
    if (statusCode === 206) {
      const total = headerValue(headers, "content-range").match(/\/\s*(\d+)\s*$/);
      return total ? parseContentLength(total[1]) : 0;
    }
    return parseContentLength(headerValue(headers, "content-length"));
  }

  // Mirrors the browser's default strict-origin-when-cross-origin policy.
  function refererFor(pageUrl, mediaUrl) {
    try {
      const page = new URL(pageUrl);
      const media = new URL(mediaUrl);
      if (!/^https?:$/.test(page.protocol)) return "";
      if (page.protocol === "https:" && media.protocol === "http:") return "";
      if (page.origin !== media.origin) return `${page.origin}/`;
      page.hash = "";
      page.username = "";
      page.password = "";
      return page.href;
    } catch {
      return "";
    }
  }

  function downloadErrorText(code) {
    const map = {
      SERVER_FORBIDDEN: "网站拒绝访问（403）",
      SERVER_UNAUTHORIZED: "需要登录或授权",
      SERVER_BAD_CONTENT: "文件不存在或已失效",
      SERVER_FAILED: "网站返回错误",
      SERVER_UNREACHABLE: "无法连接网站",
      FILE_FAILED: "无法保存文件",
      FILE_NO_SPACE: "磁盘空间不足",
      FILE_ACCESS_DENIED: "没有写入权限",
      USER_CANCELED: "已取消"
    };
    if (map[code]) return map[code];
    return String(code || "").startsWith("NETWORK_") ? "网络连接中断" : code || "未知原因";
  }

  return {
    audioDownloadFilename,
    audioExtension,
    classifyMedia,
    cleanMime,
    downloadErrorText,
    extensionFromUrl,
    filenameFor,
    filenameFromDisposition,
    headerValue,
    normalizeUrl,
    parseContentLength,
    refererFor,
    responseSize,
    safeFilename
  };
});
