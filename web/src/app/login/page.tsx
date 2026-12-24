import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, signIn } from "@/auth";
import { Brand } from "@/components/brand";
import { ChordChartDemo } from "@/components/auth/chord-chart-demo";
import { TelegramBotLoginButton } from "@/components/auth/telegram-bot-login-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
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
    <main className="grid flex-1 lg:grid-cols-[1.15fr_1fr]">
      <section className="relative flex flex-col justify-between gap-12 overflow-hidden border-b bg-[oklch(0.97_0.014_295)] px-6 py-8 sm:px-10 lg:border-r lg:border-b-0 lg:px-14 lg:py-12">
        <Link href="/" className="w-fit rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4">
          <Brand />
        </Link>
        <div className="max-w-xl">
          <h1 className="text-4xl leading-[1.05] font-semibold text-balance sm:text-5xl">
            Turn any recording into a chord sheet you can play from.
          </h1>
          <p className="mt-4 max-w-md text-base text-muted-foreground">
            Upload a song. We find the chords, key and tempo, then lay them out on a printable sheet.
          </p>
        </div>
        <ChordChartDemo className="max-w-2xl" />
      </section>

      <section className="flex items-center justify-center px-6 py-12 sm:px-10">
        <div className="w-full max-w-sm">
          <h2 className="text-2xl font-semibold">Sign in</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">Your songs and chord sheets are saved to your account.</p>
          <div className="mt-8 flex min-h-24 flex-col gap-3">
            <Suspense fallback={<Skeleton className="h-11 w-full rounded-xl" />}>
              <SignInOptions searchParams={searchParams} />
            </Suspense>
          </div>
          <p className="mt-6 text-sm text-muted-foreground">
            Telegram opens so you can confirm it&apos;s you. No password needed.
          </p>
        </div>
      </section>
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
          <Button type="submit" variant="outline" className="press h-11 w-full rounded-xl">
            Continue with Google
          </Button>
        </form>
      )}

      {telegram && (
        <TelegramBotLoginButton
          botUsername={process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME!}
          callbackUrl={callbackUrl}
        />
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
