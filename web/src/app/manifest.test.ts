import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "./manifest";

function pngSize(file: string) {
  const buf = readFileSync(file);
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("web app manifest", () => {
  const m = manifest();

  it("has the installability fields", () => {
    expect(m.name).toBe("AI Song Chord Generator");
    expect(m.short_name).toBeTruthy();
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/dashboard");
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("lists 192, 512 and maskable PNG icons that exist with the declared sizes", () => {
    const icons = m.icons ?? [];
    expect(icons.map((i) => `${i.sizes}:${i.purpose}`)).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]));
    for (const icon of icons) {
      const file = join(process.cwd(), "public", icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      const [w, h] = String(icon.sizes).split("x").map(Number);
      expect(pngSize(file)).toEqual({ width: w, height: h });
    }
  });

  it("has Upload Song and My Songs shortcuts", () => {
    expect(m.shortcuts?.map((s) => [s.name, s.url])).toEqual([
      ["Upload Song", "/upload"],
      ["My Songs", "/songs"],
    ]);
    for (const s of m.shortcuts ?? []) for (const i of s.icons ?? []) expect(existsSync(join(process.cwd(), "public", i.src))).toBe(true);
  });
});
