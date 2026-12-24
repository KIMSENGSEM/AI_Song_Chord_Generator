import { cn } from "@/lib/utils";

/** Logo mark: three staff lines crossed by a bar line, with a note head. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn("flex size-8 items-center justify-center rounded-[10px] bg-primary text-primary-foreground", className)}>
      <svg viewBox="0 0 20 20" className="size-5" aria-hidden fill="none" stroke="currentColor" strokeLinecap="round">
        <path d="M3 6h14M3 10h14M3 14h14" strokeWidth="1.2" opacity="0.55" />
        <path d="M13.5 4.5v8.2" strokeWidth="1.6" />
        <ellipse cx="11.6" cy="13" rx="2.3" ry="1.7" fill="currentColor" stroke="none" transform="rotate(-20 11.6 13)" />
      </svg>
    </span>
  );
}

export function Brand({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5 font-display text-[1.05rem] font-semibold tracking-tight", className)}>
      <BrandMark />
      Chord Generator
    </span>
  );
}
