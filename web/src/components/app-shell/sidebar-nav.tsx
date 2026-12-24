"use client";

import { useId } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";
import { NAV_FOOTER, NAV_ITEMS, type NavItem } from "./nav";

function NavLink({ item, onNavigate }: { item: NavItem; onNavigate?: () => void }) {
  const pathname = usePathname();
  const reduce = useReducedMotion();
  const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-muted-foreground transition-colors",
        "hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        active && "text-foreground",
      )}
    >
      {active && (
        // The highlight slides between items when you navigate, showing where you went.
        <motion.span
          layoutId="nav-active"
          className="absolute inset-0 rounded-xl bg-card shadow-[0_1px_2px_oklch(0.2_0.035_290/0.06),0_0_0_1px_oklch(0.92_0.012_295)]"
          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 38 }}
          aria-hidden
        />
      )}
      {active && (
        <motion.span
          layoutId="nav-active-bar"
          className="absolute top-2 bottom-2 left-0 w-[3px] rounded-full bg-primary"
          transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 38 }}
          aria-hidden
        />
      )}
      <Icon
        className={cn("relative size-[18px] transition-colors", active ? "text-primary" : "text-muted-foreground group-hover:text-foreground")}
        aria-hidden
      />
      <span className="relative">{item.label}</span>
    </Link>
  );
}

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  // Separate layout groups so the desktop sidebar and the mobile sheet don't animate into each other.
  const id = useId();
  return (
    <LayoutGroup id={id}>
      <nav aria-label="Main" className="flex flex-1 flex-col gap-0.5">
        {NAV_ITEMS.map((item) => (
          <NavLink key={item.href} item={item} onNavigate={onNavigate} />
        ))}
        <div className="mt-auto flex flex-col gap-0.5 border-t pt-3">
          {NAV_FOOTER.map((item) => (
            <NavLink key={item.href} item={item} onNavigate={onNavigate} />
          ))}
        </div>
      </nav>
    </LayoutGroup>
  );
}
