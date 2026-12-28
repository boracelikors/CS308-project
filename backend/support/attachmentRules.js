// SCRUM-81: which files may be sent in support chat. The type is decided from the file's
// first bytes ("magic numbers"), never from its name or the browser's Content-Type, so
// a program renamed to "invoice.pdf" is refused. Pure functions, unit tested in
// test/attachmentRules.test.js.

const MB = 1024 * 1024;
// Largest file per kind; the upload body limit is the largest of these
const SIZE_LIMITS = { pdf: 10 * MB, image: 10 * MB, video: 50 * MB };
const MAX_UPLOAD_BYTES = Math.max(...Object.values(SIZE_LIMITS));
const MAX_FILE_NAME = 120;

const TYPES = {
  pdf: { contentType: "application/pdf", kind: "pdf", ext: "pdf" },
  png: { contentType: "image/png", kind: "image", ext: "png" },
  jpeg: { contentType: "image/jpeg", kind: "image", ext: "jpg" },
  gif: { contentType: "image/gif", kind: "image", ext: "gif" },
  webp: { contentType: "image/webp", kind: "image", ext: "webp" },
  mp4: { contentType: "video/mp4", kind: "video", ext: "mp4" },
  mov: { contentType: "video/quicktime", kind: "video", ext: "mov" },
  webm: { contentType: "video/webm", kind: "video", ext: "webm" },
};
const ALLOWED_CONTENT_TYPES = Object.values(TYPES).map((t) => t.contentType);

// ISO media files share the "ftyp" box; these brands are video. Others (HEIC photos,
// M4A audio, ...) are refused because browsers cannot show them reliably.
const MP4_BRANDS = new Set(["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "M4VP", "dash", "3gp4", "3gp5", "3g2a"]);

const startsWith = (buf, bytes, offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);
const ascii = (buf, start, end) => (buf.length >= end ? buf.toString("latin1", start, end) : "");

// Buffer -> one of TYPES, or null when the file is not an allowed kind
function detectFileType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (ascii(buf, 0, 5) === "%PDF-") return TYPES.pdf;
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return TYPES.png;
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return TYPES.jpeg;
  if (["GIF87a", "GIF89a"].includes(ascii(buf, 0, 6))) return TYPES.gif;
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 12) === "WEBP") return TYPES.webp;
  if (startsWith(buf, [0x1a, 0x45, 0xdf, 0xa3])) return TYPES.webm;
  if (ascii(buf, 4, 8) === "ftyp") {
    const brand = ascii(buf, 8, 12);
    if (brand === "qt  ") return TYPES.mov;
    if (MP4_BRANDS.has(brand)) return TYPES.mp4;
  }
  return null;
}

// Returns an error code, or null when the size is fine for this kind of file
function sizeProblem(type, size) {
  if (!size) return "EMPTY_FILE";
  if (size > SIZE_LIMITS[type.kind]) return "FILE_TOO_LARGE";
  return null;
}

// Name shown to the other person: no folders, no control or path characters, at most
// 120 characters, and always ending in the extension of the detected type, so
// "photo.png.exe" that is really a PNG is shown as "photo.png.exe.png".
function safeFileName(name, type) {
  let base = typeof name === "string" ? name : "";
  base = base.split(/[\\/]/).pop();
  base = base.replace(/[\u0000-\u001f\u007f"<>:|?*]/g, "").replace(/\s+/g, " ").trim();
  const ext = `.${type.ext}`;
  const extensions = type.ext === "jpg" ? [".jpg", ".jpeg"] : [ext];
  let stem = base;
  const lower = base.toLowerCase();
  const matched = extensions.find((e) => lower.endsWith(e));
  if (matched) stem = base.slice(0, -matched.length);
  stem = stem.replace(/^\.+/, "").trim() || "file";
  const keepExt = matched ? base.slice(-matched.length) : ext;
  const room = MAX_FILE_NAME - keepExt.length;
  return [...stem].slice(0, room).join("") + keepExt;
}

// Content-Disposition with an ASCII fallback and the full UTF-8 name (RFC 6266)
function contentDisposition(fileName, inline = false) {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

// Images and videos may be shown inside the chat; PDFs are always downloaded
function canShowInline(contentType) {
  return contentType.startsWith("image/") || contentType.startsWith("video/");
}

function kindOf(contentType) {
  if (contentType === "application/pdf") return "pdf";
  return contentType.split("/")[0];
}

module.exports = {
  SIZE_LIMITS,
  MAX_UPLOAD_BYTES,
  ALLOWED_CONTENT_TYPES,
  TYPES,
  detectFileType,
  sizeProblem,
  safeFileName,
  contentDisposition,
  canShowInline,
  kindOf,
};
