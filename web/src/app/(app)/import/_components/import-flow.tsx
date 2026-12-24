"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ImportSession } from "./import-session";
import { ImportUploader } from "./import-uploader";

/** /import → uploader; /import?sheet=<id> → progress, then review & correct. */
export function ImportFlow() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const sheetId = params.get("sheet");
  if (sheetId && /^[a-z0-9]{20,40}$/i.test(sheetId)) {
    return <ImportSession key={sheetId} sheetId={sheetId} onStartOver={() => router.push(pathname)} />;
  }
  return <ImportUploader onCreated={(id) => router.push(`${pathname}?sheet=${encodeURIComponent(id)}`)} />;
}
