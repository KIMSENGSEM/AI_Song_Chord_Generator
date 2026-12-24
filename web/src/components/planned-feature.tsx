import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Honest placeholder for a section not built yet: says what it will do and which phase delivers it. */
export function PlannedFeature({ title, phase, children }: { title: string; phase: string; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Not available yet</CardTitle>
          <CardDescription>Planned for {phase}.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">{children}</CardContent>
      </Card>
    </div>
  );
}
