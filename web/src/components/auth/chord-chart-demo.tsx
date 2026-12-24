"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

/** Root + quality split so the quality can be set smaller, the way chord charts print it. */
const BARS = [
  { root: "A", quality: "m", beats: "Am" },
  { root: "F", quality: "", beats: "F" },
  { root: "C", quality: "", beats: "C" },
  { root: "G", quality: "", beats: "G" },
] as const;

const BAR_MS = 1400;

/**
 * The login page's one moving piece: a four-bar chart with a playhead that "detects" each chord
 * as it passes — the thing the app does to an uploaded song. Static when reduced motion is preferred.
 */
export function ChordChartDemo({ className }: { className?: string }) {
  const reduce = useReducedMotion();
  const [progress, setProgress] = useState(0); // 0..1 across the four bars
  const [detected, setDetected] = useState(0);
  const start = useRef<number | null>(null);

  useEffect(() => {
    if (reduce) return;
    let raf = 0;
    const loopMs = BAR_MS * BARS.length + 1600; // pause at the end with every chord shown
    const tick = (now: number) => {
      if (start.current === null) start.current = now;
      const t = (now - start.current) % loopMs;
      const p = Math.min(t / (BAR_MS * BARS.length), 1);
      setProgress(p);
      setDetected(p >= 1 ? BARS.length : Math.floor(p * BARS.length) + 1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduce]);

  const active = reduce || progress >= 1 ? -1 : Math.floor(progress * BARS.length);
  const shown = reduce ? BARS.length : detected;

  return (
    <figure className={cn("w-full", className)} aria-label="Example chord chart: A minor, F, C, G">
      <div className="relative">
        {/* Chord symbols */}
        <div className="grid grid-cols-4">
          {BARS.map((bar, i) => (
            <div key={bar.beats} className="relative h-16 pl-3">
              <AnimatePresence>
                {i < shown && (
                  <motion.span
                    key="chord"
                    initial={reduce ? false : { opacity: 0, y: 10, filter: "blur(4px)" }}
                    animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                    exit={{ opacity: 0, transition: { duration: 0.3 } }}
                    transition={{ type: "spring", stiffness: 380, damping: 26 }}
                    className={cn(
                      "absolute bottom-2 left-3 font-display text-4xl font-semibold leading-none tracking-tight transition-colors duration-300 sm:text-5xl",
                      i === active ? "text-primary" : "text-ink",
                    )}
                  >
                    {bar.root}
                    <span className="text-[0.55em] font-medium">{bar.quality}</span>
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
          ))}
        </div>

        {/* Staff with bar lines and slash beats */}
        <div className="staff-lines relative grid h-[49px] grid-cols-4 border-x-2 border-ink/80">
          {BARS.map((bar, i) => (
            <div key={bar.beats} className={cn("flex items-center justify-around px-3", i > 0 && "border-l border-ink/60")}>
              {[0, 1, 2, 3].map((b) => (
                <span key={b} className="block h-3.5 w-[3px] rotate-[28deg] rounded-full bg-ink/70" aria-hidden />
              ))}
            </div>
          ))}
          {!reduce && progress < 1 && (
            <span
              className="pointer-events-none absolute -top-20 bottom-[-12px] w-px bg-primary"
              style={{ left: `${progress * 100}%` }}
              aria-hidden
            >
              <span className="absolute -top-1 -left-[3px] size-[7px] rounded-full bg-primary" />
            </span>
          )}
        </div>
      </div>
      <figcaption className="mt-5 text-sm text-muted-foreground">Detected key: A minor. Tempo: 100 BPM. Time: 4/4.</figcaption>
    </figure>
  );
}
