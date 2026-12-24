/**
 * Download a file from the Bot API file endpoint: {apiRoot}/file/bot{token}/{file_path}.
 * Streams with a hard byte cap so a lying file_size can't exhaust memory.
 * The URL contains the bot token: never log it.
 */
export async function downloadTelegramFile(
  opts: { apiRoot: string; token: string; fetchImpl?: typeof fetch },
  filePath: string,
  maxBytes: number,
): Promise<Buffer> {
  const url = `${opts.apiRoot}/file/bot${opts.token}/${filePath.split("/").map(encodeURIComponent).join("/")}`;
  const res = await (opts.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok || !res.body) throw new Error(`Telegram file download failed (HTTP ${res.status})`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("Telegram file exceeds the size limit");

  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("Telegram file exceeds the size limit");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
