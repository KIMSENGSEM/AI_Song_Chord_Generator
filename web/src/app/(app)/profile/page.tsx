import type { Metadata } from "next";
import { getSession } from "@/auth";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { db } from "@/lib/db";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfilePage() {
  const session = await getSession();
  const userId = session!.user.id; // guaranteed by (app)/layout

  const user = await db().user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      name: true,
      email: true,
      createdAt: true,
      accounts: { select: { provider: true } },
      telegramUser: { select: { username: true } },
      subscription: { select: { plan: true, monthlyQuota: true, usedThisPeriod: true } },
    },
  });

  const google = user.accounts.some((a) => a.provider === "google");

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>

      <Card>
        <CardHeader>
          <CardTitle>{user.name ?? "Unnamed user"}</CardTitle>
          <CardDescription>
            Member since {user.createdAt.toLocaleDateString("en", { month: "long", year: "numeric" })}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm">
          <Row label="Email">{user.email ?? "—"}</Row>
          <Row label="Google">{google ? <Badge>Connected</Badge> : <Badge variant="outline">Not connected</Badge>}</Row>
          <Row label="Telegram">
            {user.telegramUser ? (
              <Badge>{user.telegramUser.username ? `@${user.telegramUser.username}` : "Connected"}</Badge>
            ) : (
              <Badge variant="outline">Not connected</Badge>
            )}
          </Row>
        </CardContent>
      </Card>

      {user.subscription && (
        <Card>
          <CardHeader>
            <CardTitle>Plan</CardTitle>
            <CardDescription>Usage resets each month.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 text-sm">
            <Row label="Plan">{user.subscription.plan}</Row>
            <Row label="Analyses used">
              <span className="tabular-nums">
                {user.subscription.usedThisPeriod} of {user.subscription.monthlyQuota}
              </span>
            </Row>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span>{children}</span>
    </div>
  );
}
