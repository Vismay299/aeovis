"use client";

// F26 telemetry-check button. Throws on click so the browser check (B7) can
// assert the report carries type/stack only — never this message.

import { Button } from "@/components/ui/button";

export function TelemetryCheckButton() {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => {
        throw new Error("telemetry check: secret-content");
      }}
    >
      Throw test error
    </Button>
  );
}
