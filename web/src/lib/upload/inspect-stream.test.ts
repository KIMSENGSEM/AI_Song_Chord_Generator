import { createHash } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
import { detectAudioFormat, formatMatchesExtension } from "./audio-format";
import { InspectingStream, UploadRejectedError } from "./inspect-stream";

function wavBytes(total: number) {
  const b = Buffer.alloc(total);
  b.write("RIFF", 0);
  b.write("WAVE", 8);
  return b;
}

async function run(data: Buffer, max: number, chunk = 1000) {
  const out: Buffer[] = [];
  const inspector = new InspectingStream(max, (head) => {
    if (!formatMatchesExtension(detectAudioFormat(head), "wav")) throw new UploadRejectedError("type_mismatch", "not wav");
  });
  const chunks = [];
  for (let i = 0; i < data.length; i += chunk) chunks.push(data.subarray(i, i + chunk));
  await pipeline(
    Readable.from(chunks),
    inspector,
    new Writable({
      write(c, _e, cb) {
        out.push(c);
        cb();
      },
    }),
  );
  return { out: Buffer.concat(out), inspector };
}

describe("InspectingStream", () => {
  it("passes valid data through and hashes it", async () => {
    const data = wavBytes(10_000);
    const { out, inspector } = await run(data, 20_000);
    expect(out.equals(data)).toBe(true);
    expect(inspector.size).toBe(10_000);
    expect(inspector.sha256).toBe(createHash("sha256").update(data).digest("hex"));
  });

  it("validates small files on flush", async () => {
    const data = wavBytes(100);
    const { out } = await run(data, 1000, 30);
    expect(out.length).toBe(100);
  });

  it("rejects oversized uploads", async () => {
    await expect(run(wavBytes(5000), 4000)).rejects.toMatchObject({ code: "too_large" });
  });

  it("rejects wrong magic bytes before releasing data", async () => {
    await expect(run(Buffer.alloc(8000, 0x41), 20_000)).rejects.toMatchObject({ code: "type_mismatch" });
  });

  it("rejects empty bodies", async () => {
    await expect(run(Buffer.alloc(0), 1000)).rejects.toMatchObject({ code: "empty" });
  });
});
