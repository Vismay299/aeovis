import { notFound } from "next/navigation";
import { CardShell } from "@/components/app/CardShell";
import { PageHeader } from "@/components/app/PageHeader";
import { TelemetryCheckButton } from "./telemetry-check-button";

// F26 error-report check page. Unreachable in production: renders only on a
// preview deployment or a non-production build (live T4 expects 404 in
// production). No nav entry points here.

export default function TelemetryCheckPage() {
  if (process.env.VERCEL_ENV !== "preview" && process.env.NODE_ENV === "production") {
    notFound();
  }
  return (
    <div className="space-y-8">
      <PageHeader
        title="Error report check"
        description="A test page for preview builds. It is not shown in production."
      />
      <CardShell title="Send a test error">
        <p className="text-sm text-muted-foreground">
          The button throws an error in the browser, to check that an error
          report carries the error type and stack only, never the message.
        </p>
        <div className="mt-4">
          <TelemetryCheckButton />
        </div>
      </CardShell>
    </div>
  );
}
