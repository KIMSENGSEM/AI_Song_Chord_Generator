import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/auth";
import { Brand } from "@/components/brand";
import { MobileNav } from "@/components/app-shell/mobile-nav";
import { SidebarNav } from "@/components/app-shell/sidebar-nav";
import { UserMenu } from "@/components/app-shell/user-menu";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Authorization boundary for every signed-in page (proxy.ts is only an optimistic redirect).
 * Page content renders only after the session is confirmed.
 */
async function RequireSession({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session?.user?.id) redirect("/login");
  return children;
}

async function SessionUserMenu() {
  const session = await getSession();
  if (!session?.user) return null;
  const { name, email, image } = session.user;
  return <UserMenu name={name} email={email} image={image} />;
}

function ContentSkeleton() {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-4 sm:grid-cols-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-7 border-r bg-[oklch(0.97_0.014_295)] p-4 lg:flex">
        <Link href="/dashboard" className="w-fit rounded-lg px-2 pt-1 focus-visible:outline-2 focus-visible:outline-ring">
          <Brand />
        </Link>
        {/* SidebarNav reads usePathname(); keep it in Suspense so dynamic routes can prerender. */}
        <Suspense fallback={<div className="flex-1" />}>
          <SidebarNav />
        </Suspense>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b bg-background/75 px-4 backdrop-blur-md backdrop-saturate-150 lg:px-10">
          <Suspense fallback={<div className="size-8 lg:hidden" />}>
            <MobileNav />
          </Suspense>
          <Link href="/dashboard" className="lg:hidden">
            <Brand />
          </Link>
          <div className="ml-auto">
            <Suspense fallback={<Skeleton className="size-8 rounded-full" />}>
              <SessionUserMenu />
            </Suspense>
          </div>
        </header>
        <main className="flex-1 px-4 py-8 lg:px-10 lg:py-10">
          <Suspense fallback={<ContentSkeleton />}>
            <RequireSession>{children}</RequireSession>
          </Suspense>
        </main>
      </div>
    </div>
  );
}
