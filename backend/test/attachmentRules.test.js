// SCRUM-81: unit tests for which files may be sent in support chat (no database)
const test = require("node:test");
const assert = require("node:assert/strict");
const a = require("../support/attachmentRules");
const { toMessageView } = require("../support/supportRules");
const { orderForAgent } = require("../support/customerContext");

const bytes = (...parts) =>
  Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));
const pad = (buf, n = 64) => Buffer.concat([buf, Buffer.alloc(n)]);

const SAMPLES = {
  pdf: pad(bytes("%PDF-1.7\n")),
  png: pad(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpeg: pad(bytes([0xff, 0xd8, 0xff, 0xe0])),
  gif: pad(bytes("GIF89a")),
  webp: pad(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ")),
  mp4: pad(bytes([0, 0, 0, 0x18], "ftypisom")),
  mov: pad(bytes([0, 0, 0, 0x14], "ftypqt  ")),
  webm: pad(bytes([0x1a, 0x45, 0xdf, 0xa3])),
};

test("allowed files are recognised by their first bytes", () => {
  const expected = {
    pdf: "application/pdf",
    png: "image/png",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    mp4: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
  };
  for (const [name, buf] of Object.entries(SAMPLES)) {
    assert.equal(a.detectFileType(buf)?.contentType, expected[name], name);
  }
});

test("a program renamed to .pdf is refused because its bytes are not a PDF", () => {
  assert.equal(a.detectFileType(pad(bytes("MZ\x90\x00"))), null); // Windows .exe
  assert.equal(a.detectFileType(pad(bytes([0x7f], "ELF"))), null); // Linux program
  assert.equal(a.detectFileType(pad(bytes("#!/bin/sh\n"))), null); // shell script
});

test("HTML, SVG and ZIP files are refused (they could carry scripts)", () => {
  assert.equal(a.detectFileType(pad(bytes("<html><script>"))), null);
  assert.equal(a.detectFileType(pad(bytes("<svg xmlns="))), null);
  assert.equal(a.detectFileType(pad(bytes("PK\x03\x04"))), null);
});

test("HEIC photos and M4A audio share the MP4 box but are refused", () => {
  assert.equal(a.detectFileType(pad(bytes([0, 0, 0, 0x18], "ftypheic"))), null);
  assert.equal(a.detectFileType(pad(bytes([0, 0, 0, 0x18], "ftypM4A "))), null);
});

test("empty, tiny and non-buffer input give no type", () => {
  assert.equal(a.detectFileType(Buffer.alloc(0)), null);
  assert.equal(a.detectFileType(bytes("%P")), null);
  assert.equal(a.detectFileType("%PDF-1.7"), null);
  assert.equal(a.detectFileType(null), null);
});

test("size limits: 10 MB for PDF and images, 50 MB for video", () => {
  const MB = 1024 * 1024;
  assert.equal(a.sizeProblem(a.TYPES.pdf, 10 * MB), null);
  assert.equal(a.sizeProblem(a.TYPES.pdf, 10 * MB + 1), "FILE_TOO_LARGE");
  assert.equal(a.sizeProblem(a.TYPES.png, 11 * MB), "FILE_TOO_LARGE");
  assert.equal(a.sizeProblem(a.TYPES.mp4, 50 * MB), null);
  assert.equal(a.sizeProblem(a.TYPES.mp4, 50 * MB + 1), "FILE_TOO_LARGE");
  assert.equal(a.sizeProblem(a.TYPES.mp4, 0), "EMPTY_FILE");
  assert.equal(a.MAX_UPLOAD_BYTES, 50 * MB);
});

test("file names lose folders and dangerous characters", () => {
  assert.equal(a.safeFileName("../../etc/passwd.pdf", a.TYPES.pdf), "passwd.pdf");
  assert.equal(a.safeFileName("C:\\Users\\me\\Fatura.pdf", a.TYPES.pdf), "Fatura.pdf");
  assert.equal(a.safeFileName('a<b>c:"d|e?.png', a.TYPES.png), "abcde.png");
  assert.equal(a.safeFileName("line\nbreak.pdf", a.TYPES.pdf), "linebreak.pdf");
  assert.equal(a.safeFileName(".hidden.pdf", a.TYPES.pdf), "hidden.pdf");
});

test("file names always end with the extension of the real type", () => {
  assert.equal(a.safeFileName("receipt.exe", a.TYPES.pdf), "receipt.exe.pdf");
  assert.equal(a.safeFileName("photo.JPEG", a.TYPES.jpeg), "photo.JPEG");
  assert.equal(a.safeFileName("photo.jpg", a.TYPES.jpeg), "photo.jpg");
  assert.equal(a.safeFileName("clip", a.TYPES.mp4), "clip.mp4");
  assert.equal(a.safeFileName("", a.TYPES.png), "file.png");
  assert.equal(a.safeFileName(undefined, a.TYPES.pdf), "file.pdf");
  assert.equal(a.safeFileName(".pdf", a.TYPES.pdf), "file.pdf");
});

test("long names are cut to 120 characters but keep their extension", () => {
  const name = a.safeFileName(`${"ğ".repeat(300)}.pdf`, a.TYPES.pdf);
  assert.equal([...name].length, 120);
  assert.ok(name.endsWith(".pdf"));
});

test("Content-Disposition keeps Turkish names and has an ASCII fallback", () => {
  const header = a.contentDisposition("Sipariş özeti.pdf");
  assert.match(header, /^attachment; filename="Sipari_ _zeti.pdf"; filename\*=UTF-8''Sipari%C5%9F%20%C3%B6zeti\.pdf$/);
  assert.match(a.contentDisposition("a.png", true), /^inline;/);
  assert.equal(a.contentDisposition('x"y.pdf').includes('x"y'), false);
});

test("only images and videos may be shown inside the page; PDFs are downloaded", () => {
  assert.equal(a.canShowInline("image/png"), true);
  assert.equal(a.canShowInline("video/mp4"), true);
  assert.equal(a.canShowInline("application/pdf"), false);
});

test("the database CHECK and the detector allow exactly the same types", () => {
  const migration = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "..", "db", "migrations", "20261228000002_create_support_attachments.js"),
    "utf8"
  );
  for (const type of a.ALLOWED_CONTENT_TYPES) assert.ok(migration.includes(`'${type}'`), type);
  assert.equal(a.ALLOWED_CONTENT_TYPES.length, 8);
});

test("a message with a file shows the file's name, kind, size and download address", () => {
  const view = toMessageView({
    id: 3,
    conversationId: 1,
    senderRole: "customer",
    senderName: "Ece",
    body: null,
    clientMessageId: "x",
    sentAt: "t",
    attachmentId: 9,
    attachmentFileName: "invoice.pdf",
    attachmentContentType: "application/pdf",
    attachmentSizeBytes: 1234,
  });
  assert.deepEqual(view.attachment, {
    id: 9,
    fileName: "invoice.pdf",
    contentType: "application/pdf",
    kind: "pdf",
    sizeBytes: 1234,
    url: "/support/attachments/9",
  });
  assert.equal(toMessageView({ id: 4, attachmentId: null }).attachment, null);
});

test("orders shown to the agent leave out card digits and payment references", () => {
  const order = orderForAgent({
    id: 1,
    status: "in_transit",
    createdAt: "t",
    inTransitAt: "t2",
    deliveredAt: null,
    deliveryAddress: "Tuzla",
    total: "10.00",
    currency: "TRY",
    paymentMode: "test",
    paymentReference: "SECRET-REF",
    cardLast4: "4242",
    items: [{ productId: 2, productName: "Amp", productModel: "A1", unitPrice: "10.00", quantity: 1, lineTotal: "10.00" }],
  });
  const text = JSON.stringify(order);
  assert.equal(text.includes("SECRET-REF"), false);
  assert.equal(text.includes("4242"), false);
  assert.equal(order.status, "in_transit");
  assert.equal(order.items[0].productName, "Amp");
});
