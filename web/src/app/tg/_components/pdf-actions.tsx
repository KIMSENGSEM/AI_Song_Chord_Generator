"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Send } from "lucide-react";
import { useMiniApp } from "./mini-app-shell";

type Action = "download" | "send";
type State =
  | { kind: "idle" }
  | { kind: "working"; action: Action; jobId?: string }
  | { kind: "done"; message: string }
  | { kind: "error"; message: string };

interface PdfResponse {
  status?: "ready" | "pending" | "sent";
  url?: string;
  fileName?: string;
  jobId?: string;
  error?: { message?: string };
}

async function requestPdf(sheetId: string, action: Action): Promise<PdfResponse & { ok: boolean }> {
  const res = await fetch("/api/telegram/miniapp/pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ sheetId, action }),
  });
  const body = (await res.json().catch(() => ({}))) as PdfResponse;
  return { ...body, ok: res.ok };
}

/**
 * "Download PDF" (Telegram's native downloadFile on Bot API 8.0+, otherwise opens the signed URL) and
 * "Send to chat" (the bot sends the PDF as a document — the most reliable way to keep it on a phone).
 * If no PDF exists for the current sheet version, one is queued and this component polls the job.
 */
export function PdfActions({ sheetId }: { sheetId: string }) {
  const { webApp, status } = useMiniApp();
  const [state, setState] = useState<State>({ kind: "idle" });
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => void (poll.current && clearTimeout(poll.current)), []);

  const deliver = useCallback(
    (body: PdfResponse) => {
      if (body.status === "sent") {
        setState({ kind: "done", message: "Sent! Check your chat with the bot." });
        webApp?.HapticFeedback?.notificationOccurred("success");
        return;
      }
      if (body.status === "ready" && body.url) {
        const url = new URL(body.url, window.location.origin).toString();
        const fileName = body.fileName ?? "chords.pdf";
        if (webApp?.downloadFile && webApp.isVersionAtLeast("8.0")) webApp.downloadFile({ url, file_name: fileName });
        else if (webApp) webApp.openLink(url);
        else window.location.assign(url);
        setState({ kind: "done", message: "Your PDF is downloading." });
      }
    },
    [webApp],
  );

  const run = useCallback(
    async (action: Action) => {
      if (poll.current) clearTimeout(poll.current);
      setState({ kind: "working", action });
      try {
        const body = await requestPdf(sheetId, action);
        if (!body.ok) {
          setState({ kind: "error", message: body.error?.message ?? "Something went wrong" });
          return;
        }
        if (body.status !== "pending" || !body.jobId) return deliver(body);
        if (action === "send") {
          setState({ kind: "done", message: "Making your PDF. The bot will send it to your chat when it's ready." });
          return;
        }
        setState({ kind: "working", action, jobId: body.jobId });
        const jobId = body.jobId;
        const check = async () => {
          const res = await fetch(`/api/telegram/miniapp/jobs/${jobId}`, { credentials: "include", cache: "no-store" });
          const job = (await res.json().catch(() => null)) as { status?: string; errorMessage?: string } | null;
          if (job?.status === "COMPLETED") {
            const again = await requestPdf(sheetId, "download");
            if (again.ok && again.status === "ready") deliver(again);
            else setState({ kind: "error", message: again.error?.message ?? "The PDF is not available yet" });
          } else if (job?.status === "FAILED") {
            setState({ kind: "error", message: "The PDF could not be made." });
          } else if (!res.ok) {
            setState({ kind: "error", message: "Lost track of the PDF job. Try again." });
          } else {
            poll.current = setTimeout(check, 2500);
          }
        };
        poll.current = setTimeout(check, 2000);
      } catch {
        setState({ kind: "error", message: "Network error. Try again." });
      }
    },
    [sheetId, deliver],
  );

  const busy = state.kind === "working";
  const canSend = status === "signed_in";

  return (
    <div className="flex flex-col gap-2">
      <div className={canSend ? "grid grid-cols-2 gap-2" : "grid gap-2"}>
        <button
          type="button"
          disabled={busy}
          onClick={() => run("download")}
          className="flex items-center justify-center gap-2 rounded-xl bg-primary px-3 py-3 text-sm font-medium text-primary-foreground disabled:opacity-60"
        >
          <Download className="size-4" aria-hidden />
          {busy && state.action === "download" ? (state.jobId ? "Making PDF…" : "Preparing…") : "Download PDF"}
        </button>
        {canSend && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run("send")}
            className="flex items-center justify-center gap-2 rounded-xl bg-card px-3 py-3 text-sm font-medium disabled:opacity-60"
          >
            <Send className="size-4" aria-hidden />
            {busy && state.action === "send" ? "Sending…" : "Send to chat"}
          </button>
        )}
      </div>
      {state.kind === "done" && (
        <p className="px-1 text-sm text-muted-foreground" role="status">
          {state.message}
        </p>
      )}
      {state.kind === "error" && (
        <p className="px-1 text-sm text-destructive" role="alert">
          {state.message}
        </p>
      )}
    </div>
  );
}
