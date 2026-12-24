import type { Metadata } from "next";
import { UploadForm } from "../_components/upload-form";

export const metadata: Metadata = { title: "Upload" };

export default function MiniAppUploadPage() {
  return (
    <>
      <h1 className="px-1 text-xl font-semibold">Upload a song</h1>
      <UploadForm />
    </>
  );
}
