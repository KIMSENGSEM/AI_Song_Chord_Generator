import type { Metadata } from "next";
import { UploadForm } from "@/components/upload/upload-form";

export const metadata: Metadata = { title: "Upload Song" };

export default function Page() {
  // Read raw env (not env()) so the static shell does not need the full server config at build time.
  const maxMb = Number(process.env.MAX_AUDIO_UPLOAD_MB) > 0 ? Number(process.env.MAX_AUDIO_UPLOAD_MB) : 50;
  const s3 = Boolean(process.env.STORAGE_BUCKET && process.env.STORAGE_ACCESS_KEY_ID && process.env.STORAGE_SECRET_ACCESS_KEY);
  // Direct browser → storage uploads (presigned PUT) with S3 or Vercel Blob; avoids the function body limit.
  const direct = s3 || Boolean(process.env.BLOB_READ_WRITE_TOKEN);
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Upload a song</h1>
        <p className="mt-1 text-muted-foreground">We detect its chords, key and tempo, then make an editable chord sheet.</p>
      </div>
      <UploadForm maxMb={maxMb} preferDirect={direct} />
    </div>
  );
}
