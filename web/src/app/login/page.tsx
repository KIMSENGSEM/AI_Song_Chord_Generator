import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, signIn } from "@/auth";
import { Brand } from "@/components/brand";
import { TelegramLoginButton } from "@/components/auth/telegram-login-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { isGoogleConfigured, isTelegramConfigured } from "@/lib/env";
import { safeCallbackUrl } from "@/lib/safe-redirect";

export const metadata: Metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  CredentialsSignin: "Telegram sign-in could not be verified. Try again.",
  OAuthAccountNotLinked:
    "This email is already linked to another sign-in method.",
  AccessDenied: "Sign-in was cancelled.",
};

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <Link href="/" className="mb-8 flex justify-center">
          <Brand />
        </Link>
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">Sign in</CardTitle>
            <CardDescription>
              Your songs and chord sheets are saved to your account.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex min-h-24 flex-col gap-3">
            <Suspense fallback={<Skeleton className="h-10 w-full" />}>
              <SignInOptions searchParams={searchParams} />
            </Suspense>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}

async function SignInOptions({
  searchParams,
}: Pick<PageProps<"/login">, "searchParams">) {
  const params = await searchParams;
  const callbackUrl = safeCallbackUrl(params.callbackUrl);
  if ((await getSession())?.user) redirect(callbackUrl);

  const errorCode = typeof params.error === "string" ? params.error : undefined;
  const error = errorCode
    ? (ERRORS[errorCode] ?? "Sign-in failed. Try again.")
    : undefined;
  const google = isGoogleConfigured();
  const telegram = isTelegramConfigured();

  return (
    <>
      {error && (
        <p
          role="alert"
          className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}

      {google && (
        <form
          action={async () => {
            "use server";
            await signIn("google", { redirectTo: callbackUrl });
          }}
        >
          <Button type="submit" variant="outline" className="h-10 w-full">
            Continue with Google
          </Button>
        </form>
      )}

      {telegram && (
        <>
          <TelegramLoginButton
            botUsername={process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME!}
            callbackUrl={callbackUrl}
          />
          <p className="text-center text-sm text-muted-foreground">
            On your phone, or if the button doesn&apos;t appear:{" "}
            <a
              href={`https://t.me/${process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME!.replace(/^@/, "")}`}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              open @{process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME!.replace(/^@/, "")} in Telegram
            </a>{" "}
            and tap <span className="font-medium">Open app</span>.
          </p>
        </>
      )}

      {!google && !telegram && (
        <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
          No sign-in method is configured. Set the Google or Telegram variables
          in <code>.env</code> (see README).
        </p>
      )}
    </>
  );
}
