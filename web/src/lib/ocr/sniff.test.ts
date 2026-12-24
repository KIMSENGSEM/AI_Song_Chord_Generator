import { describe, expect, it } from "vitest";
import { IMPORT_LIMITS, sniffImportFile, validateImportFiles } from "./sniff";

const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
const PDF = new TextEncoder().encode("%PDF-1.7\n");
const GIF = new TextEncoder().encode("GIF89a");

describe("sniffImportFile", () => {
  it("identifies by magic bytes", () => {
    expect(sniffImportFile(JPG)?.mime).toBe("image/jpeg");
    expect(sniffImportFile(PNG)?.mime).toBe("image/png");
    expect(sniffImportFile(WEBP)?.mime).toBe("image/webp");
    expect(sniffImportFile(PDF)?.kind).toBe("pdf");
    expect(sniffImportFile(new Uint8Array([...new TextEncoder().encode("junk\n"), ...PDF]))?.kind).toBe("pdf");
    expect(sniffImportFile(GIF)).toBeNull();
    expect(sniffImportFile(new TextEncoder().encode("<html>"))).toBeNull();
    expect(sniffImportFile(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20]))).toBeNull(); // RIFF AVI
  });
});

describe("validateImportFiles", () => {
  const f = (name: string, head: Uint8Array, size = 1000) => ({ name, head, size });
  it("accepts up to 10 images or one PDF", () => {
    expect(validateImportFiles([f("a.jpg", JPG), f("b.png", PNG), f("c.webp", WEBP)])).toMatchObject({ ok: true, kind: "images" });
    expect(validateImportFiles([f("a.pdf", PDF)])).toMatchObject({ ok: true, kind: "pdf" });
  });
  it("rejects bad input with a specific code", () => {
    expect(validateImportFiles([])).toMatchObject({ ok: false, code: "NO_FILES" });
    expect(validateImportFiles([f("x.png", GIF)])).toMatchObject({ ok: false, code: "UNSUPPORTED_TYPE" });
    expect(validateImportFiles([f("a.pdf", PDF), f("b.png", PNG)])).toMatchObject({ ok: false, code: "MIXED_TYPES" });
    expect(validateImportFiles([f("a.pdf", PDF), f("b.pdf", PDF)])).toMatchObject({ ok: false, code: "MIXED_TYPES" });
    expect(validateImportFiles(Array.from({ length: 11 }, (_, i) => f(`${i}.png`, PNG)))).toMatchObject({ ok: false, code: "TOO_MANY_FILES" });
    expect(validateImportFiles([f("big.png", PNG, IMPORT_LIMITS.maxImageBytes + 1)])).toMatchObject({ ok: false, code: "TOO_LARGE" });
    expect(validateImportFiles([f("big.pdf", PDF, IMPORT_LIMITS.maxPdfBytes + 1)])).toMatchObject({ ok: false, code: "TOO_LARGE" });
    expect(validateImportFiles([f("empty.png", PNG, 0)])).toMatchObject({ ok: false, code: "EMPTY_FILE" });
  });
});
