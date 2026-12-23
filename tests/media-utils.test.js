const assert = require("node:assert/strict");
const utils = require("../media-utils.js");

assert.deepEqual(utils.classifyMedia("https://cdn.test/video?id=1", "video/mp4; charset=binary", "xmlhttprequest"), { kind: "video", ext: "mp4" });
assert.deepEqual(utils.classifyMedia("https://cdn.test/song.MP3?token=abc", "application/octet-stream", "other"), { kind: "audio", ext: "mp3" });
assert.deepEqual(utils.classifyMedia("https://cdn.test/master.m3u8", "application/vnd.apple.mpegurl", "xmlhttprequest"), { kind: "manifest", ext: "m3u8" });
assert.deepEqual(utils.classifyMedia("https://cdn.test/chunk-12.m4s", "video/iso.segment", "xmlhttprequest"), { kind: "segment", ext: "m4s" });
assert.deepEqual(utils.classifyMedia("https://cdn.test/resource?id=9", "application/octet-stream", "xmlhttprequest", 'attachment; filename="movie.webm"'), { kind: "video", ext: "webm" });
assert.deepEqual(utils.classifyMedia("https://cdn.test/play?id=7", "", "audio"), { kind: "audio", ext: "mp3" });
assert.equal(utils.classifyMedia("https://cdn.test/app.js", "application/javascript", "script"), null);
assert.equal(utils.filenameFromDisposition("attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95.mp4"), "测试.mp4");
assert.equal(utils.filenameFor("https://cdn.test/no-extension", "", { ext: "mp4" }), "no-extension.mp4");
assert.equal(utils.safeFilename('bad<name>:"?.mp4'), "bad_name____.mp4");
assert.equal(utils.parseContentLength("1048576"), 1048576);
assert.equal(utils.audioDownloadFilename("我的录音"), "我的录音.mp3");
assert.equal(utils.audioDownloadFilename("讲座.m4a", "m4a"), "讲座.m4a");
assert.equal(utils.audioDownloadFilename("第1.2集"), "第1.2集.mp3");
assert.equal(utils.audioDownloadFilename(""), "");

// Poster images are not videos.
assert.equal(utils.classifyMedia("https://cdn.test/poster.jpg", "", "video"), null);
assert.equal(utils.classifyMedia("https://cdn.test/cover?id=1", "image/webp", "video"), null);
assert.deepEqual(utils.classifyMedia("https://cdn.test/play?id=7", "", "video"), { kind: "video", ext: "mp4" });

// Partial responses report the full size, or unknown.
const headers = (length, range) => [{ name: "Content-Length", value: length }, { name: "Content-Range", value: range }];
assert.equal(utils.responseSize(headers("2220", "bytes 65544-67763/67764"), 206), 67764);
assert.equal(utils.responseSize(headers("2220", "bytes 65544-67763/*"), 206), 0);
assert.equal(utils.responseSize([{ name: "content-length", value: "500" }], 200), 500);

// Audio keeps its real format.
assert.equal(utils.audioExtension("m4a", "audio/mp4"), "m4a");
assert.equal(utils.audioExtension("mp3", "audio/mp4"), "m4a");
assert.equal(utils.audioExtension("opus", "audio/ogg"), "opus");
assert.equal(utils.audioExtension("php", "audio/mpeg; charset=binary"), "mp3");
assert.equal(utils.audioExtension("flac", ""), "flac");

assert.equal(utils.refererFor("https://a.test/p?x=1#top", "https://a.test/v.mp4"), "https://a.test/p?x=1");
assert.equal(utils.refererFor("https://a.test/p?x=1", "https://cdn.test/v.mp4"), "https://a.test/");
assert.equal(utils.refererFor("https://a.test/p", "http://cdn.test/v.mp4"), "");
assert.equal(utils.downloadErrorText("SERVER_FORBIDDEN"), "网站拒绝访问（403）");

console.log("media-utils tests passed");
