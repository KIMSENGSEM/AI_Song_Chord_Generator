import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { FileMusic, AudioLines, ScanText } from "lucide-react";
import { getSession } from "@/auth";
import { Brand } from "@/components/brand";
import { buttonVariants } from "@/components/ui/button";

const features = [
  { icon: AudioLines, title: "Analyze a recording", body: "Chords, key, tempo and time signature, with the time of every chord change." },
  { icon: FileMusic, title: "Printable sheets", body: "A chord chart or a full staff with chord names above each bar, as an A4 PDF." },
  { icon: ScanText, title: "Import a photo", body: "Turn a scanned or photographed chord sheet into one you can edit." },
];

async function RedirectIfSignedIn() {
  const session = await getSession();
  if (session?.user) redirect("/dashboard");
  return null;
}

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-6 py-8">
      <Suspense fallback={null}>
        <RedirectIfSignedIn />
      </Suspense>
      <header className="flex items-center justify-between">
        <Brand />
        <Link href="/login" className={buttonVariants({ variant: "outline" })}>
          Sign in
        </Link>
      </header>

      <section className="mt-24 max-w-2xl">
        <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          From a song file to a chord sheet you can play from.
        </h1>
        <p className="mt-5 text-lg text-muted-foreground">
          Upload an MP3, WAV, M4A, FLAC or AAC file. Get the chords, key and tempo, correct anything the
          analysis got wrong, and download a printable PDF.
        </p>
        <Link href="/login" className={buttonVariants({ size: "lg", className: "mt-8 h-11 px-5" })}>
          Get started
        </Link>
      </section>

      <section className="mt-20 grid gap-4 sm:grid-cols-3">
        {features.map(({ icon: Icon, title, body }) => (
          <div key={title} className="rounded-xl border bg-card p-5">
            <Icon className="size-5 text-primary" aria-hidden />
            <h2 className="mt-3 font-medium">{title}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{body}</p>
          </div>
        ))}
      </section>
    </main>
  );
}
