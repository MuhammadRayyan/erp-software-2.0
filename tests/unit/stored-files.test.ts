import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cleanFileName, contentDisposition, fileTypeOf, looksLikePdf, opensInBrowser, readStoredFile, removeStoredFile, storedFilePath, writeStoredFile } from "../../src/core/files/stored-files";

const root = mkdtempSync(path.join(tmpdir(), "erp-stored-files-"));

test("a stored path can't leave the attachments folder", () => {
  for (const bad of ["../outside", "a/../../outside", "/etc/passwd", "..", "", "."]) {
    assert.throws(() => storedFilePath(root, bad), /invalid/, bad || "(empty)");
  }
  assert.equal(storedFilePath(root, "bill-scans/x"), path.join(root, "bill-scans", "x"));
  // A sibling folder whose name starts with the root's name is still outside.
  assert.throws(() => storedFilePath(root, `../${path.basename(root)}-other/x`), /invalid/);
});

test("write, read and remove a stored file; removing twice is fine", () => {
  writeStoredFile(root, "documents/a/b/file.csv", Buffer.from("x,y"));
  assert.equal(readStoredFile(root, "documents/a/b/file.csv")?.toString(), "x,y");
  removeStoredFile(root, "documents/a/b/file.csv");
  removeStoredFile(root, "documents/a/b/file.csv");
  assert.equal(readStoredFile(root, "documents/a/b/file.csv"), null);
  assert.ok(!existsSync(path.join(root, "documents/a/b/file.csv")));
});

test("file types: by extension, case-insensitive; HTML, SVG and scripts are refused; only PDFs and images open in a tab", () => {
  assert.equal(fileTypeOf("Bill.PDF")?.mime, "application/pdf");
  assert.equal(fileTypeOf("photo.JPEG")?.image, true);
  assert.equal(fileTypeOf("sheet.xlsx")?.inline, false);
  for (const name of ["page.html", "logo.svg", "run.js", "noextension", "archive.pdf.exe", ""]) assert.equal(fileTypeOf(name), null, name);
  assert.equal(opensInBrowser("application/pdf"), true);
  assert.equal(opensInBrowser("text/csv"), false);
  assert.equal(opensInBrowser("text/html"), false);
});

test("a .pdf must start like a PDF; file names lose path parts and line breaks", () => {
  assert.equal(looksLikePdf(Buffer.from("%PDF-1.7\n")), true);
  assert.equal(looksLikePdf(Buffer.from("<html>")), false);
  assert.equal(looksLikePdf(Buffer.alloc(0)), false);
  assert.equal(cleanFileName("  ../../etc/passwd "), ".._.._etc_passwd");
  assert.equal(cleanFileName("a\r\nb\\c.pdf"), "a__b_c.pdf");
  assert.equal(cleanFileName("x".repeat(300)).length, 240);
});

test("a file name with Arabic, a dash or an emoji can still be served (ASCII fallback, real name in filename*)", () => {
  for (const name of ["فاتورة.pdf", "Invoice – March.pdf", "bill 🧾 “final”.pdf", 'say "hi".pdf', "../../secret.pdf"]) {
    const header = contentDisposition(name, "inline");
    assert.doesNotThrow(() => new Response("x", { headers: { "Content-Disposition": header } }), name);
    assert.match(header, /^inline; filename="[\x20-\x7e]*"; filename\*=UTF-8''/);
    assert.ok(!header.includes("../"), "no path parts");
  }
  assert.ok(contentDisposition("فاتورة.pdf", "attachment").endsWith(encodeURIComponent("فاتورة.pdf")));
});
