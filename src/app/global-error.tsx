"use client";

import { useEffect } from "react";
import { captureClientError } from "@/shared/telemetry/client";

// Root error boundary: catches render errors outside route-level boundaries
// (e.g. in the root layout). Reports type/code/stack only, never content.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    captureClientError(error, { boundary: "global" });
  }, [error]);

  return (
    <html lang="en">
      <body>
        <div style={{ padding: "2rem", textAlign: "center" }}>
          <p>Something went wrong. Please try again.</p>
          <button type="button" onClick={reset}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
