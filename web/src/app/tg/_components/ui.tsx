import Link from "next/link";
import { cn } from "@/lib/utils";

/** Small presentational pieces shared by the Mini App screens (server-safe). */

export function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
        {action}
      </div>
      <div className="overflow-hidden rounded-xl bg-card">{children}</div>
    </section>
  );
}

export function Row({ href, title, subtitle, trailing }: { href: string; title: string; subtitle?: string; trailing?: React.ReactNode }) {
  return (
    <Link href={href} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0 active:bg-muted">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{title}</p>
        {subtitle && <p className="truncate text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {trailing}
    </Link>
  );
}

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Queued",
  UPLOADING: "Uploading",
  PROCESSING: "Analyzing",
  COMPLETED: "Ready",
  FAILED: "Failed",
};

export function StatusPill({ status, progress }: { status: string; progress?: number }) {
  const active = status === "PENDING" || status === "UPLOADING" || status === "PROCESSING";
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-xs font-medium",
        status === "COMPLETED" && "bg-primary/15 text-primary",
        status === "FAILED" && "bg-destructive/15 text-destructive",
        active && "bg-muted text-muted-foreground",
      )}
    >
      {STATUS_LABEL[status] ?? status}
      {active && progress ? ` ${progress}%` : ""}
    </span>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

export function Skeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading">
      <div className="h-6 w-40 animate-pulse rounded bg-muted" />
      <div className="h-32 animate-pulse rounded-xl bg-muted" />
      <div className="h-32 animate-pulse rounded-xl bg-muted" />
    </div>
  );
}
