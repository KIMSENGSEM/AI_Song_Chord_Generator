import { describe, expect, it } from "vitest";
import { renderSheetSvgs } from "./export";
import { leadSheetSample } from "./sample";

describe("global document hygiene", () => {
  it("does not leave a global document behind after rendering (it makes tesseract.js load its browser build)", () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    const { svgs } = renderSheetSvgs(leadSheetSample(), { kind: "NOTATION", symbolGuide: true });
    expect(svgs.length).toBeGreaterThan(1);
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
  });
});
