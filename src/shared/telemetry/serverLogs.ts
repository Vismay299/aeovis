// PostHog Logs export (OpenTelemetry OTLP/HTTP) for the lines this module's
// callers emit on purpose. It has its own dedicated logger: the app's existing
// console / logger output is NOT routed through it.
//
// To also export the app's existing loggers, forward them here, e.g. change a
// call site's `console.error(...)` to `logServer("error", ...)`; nothing else
// is exported.
//
// NOTE: no `node:` imports and no static OpenTelemetry imports. This module is
// reached from `src/instrumentation.ts`, which Next also compiles for a layer
// without `node:` scheme support, and the packages are only needed (and only
// loaded) on the Node.js runtime when PostHog is configured.
//
// Never log secrets, request bodies, or user data through this helper: pass
// only operational facts (job kind, status, error code).

export type ServerLogLevel = "debug" | "info" | "warn" | "error";
export type ServerLogAttributes = Record<string, string | number | boolean>;

type LogEmitter = {
  emit: (record: {
    body: string;
    severityNumber: number;
    severityText: string;
    attributes?: ServerLogAttributes;
  }) => void;
};

type ProviderLike = {
  getLogger: (name: string) => LogEmitter;
  shutdown: () => Promise<void>;
};

type LogState = {
  ready?: Promise<{ logger: LogEmitter; provider: ProviderLike; severity: Record<string, number> } | null>;
  warned?: boolean;
  hooked?: boolean;
};

const STATE_KEY = "__perceevPosthogLogs";
const SERVICE_NAME = "perceev-web";
const LOGGER_NAME = "perceev-posthog-logs";
const SHUTDOWN_WAIT_MS = 3_000;

function state(): LogState {
  const g = globalThis as unknown as Record<string, LogState | undefined>;
  return (g[STATE_KEY] ??= {});
}

function warnMissing(name: string): void {
  const s = state();
  if (s.warned) return;
  s.warned = true;
  if (process.env.NODE_ENV === "production") return;
  console.warn(
    `${name} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${name} is configured`,
  );
}

async function boot(): Promise<{ logger: LogEmitter; provider: ProviderLike; severity: Record<string, number> } | null> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return null;
  if (String(process.env.TELEMETRY_DISABLED ?? "") === "1") return null;
  const token = String(process.env.POSTHOG_PROJECT_KEY ?? "").trim();
  const host = String(process.env.POSTHOG_HOST ?? "").trim().replace(/\/+$/, "");
  if (!token) {
    warnMissing("POSTHOG_PROJECT_KEY");
    return null;
  }
  if (!host) {
    warnMissing("POSTHOG_HOST");
    return null;
  }

  const [{ BatchLogRecordProcessor, LoggerProvider }, { OTLPLogExporter }, { SeverityNumber }, { resourceFromAttributes }] =
    await Promise.all([
      import("@opentelemetry/sdk-logs"),
      import("@opentelemetry/exporter-logs-otlp-http"),
      import("@opentelemetry/api-logs"),
      import("@opentelemetry/resources"),
    ]);

  // The provider is constructed here and its logger taken from it directly,
  // not from the global `logs` API, which can stay a no-op when OpenTelemetry
  // package versions differ.
  const provider = new LoggerProvider({
    resource: resourceFromAttributes({ "service.name": SERVICE_NAME }),
    processors: [
      new BatchLogRecordProcessor(
        new OTLPLogExporter({
          url: `${host}/i/v1/logs`,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        }),
      ),
    ],
  }) as unknown as ProviderLike;

  hookShutdown(provider);

  return {
    logger: provider.getLogger(LOGGER_NAME),
    provider,
    severity: {
      debug: SeverityNumber.DEBUG,
      info: SeverityNumber.INFO,
      warn: SeverityNumber.WARN,
      error: SeverityNumber.ERROR,
    },
  };
}

/** Flush the batch once, on process shutdown only; never awaited at boot. */
function hookShutdown(provider: ProviderLike): void {
  const s = state();
  if (s.hooked) return;
  s.hooked = true;
  const proc = (globalThis as { process?: { once?: (event: string, fn: () => void) => void } }).process;
  if (typeof proc?.once !== "function") return;
  const flush = () => {
    void Promise.race([
      provider.shutdown().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS)),
    ]);
  };
  proc.once("SIGTERM", flush);
  proc.once("beforeExit", flush);
}

/**
 * Emits one purpose-written line to PostHog Logs. Fire-and-forget: it never
 * throws, never waits on delivery, and is a no-op when PostHog is not
 * configured or telemetry is disabled.
 */
export function logServer(level: ServerLogLevel, body: string, attributes?: ServerLogAttributes): void {
  try {
    const s = state();
    s.ready ??= boot().catch(() => null);
    void s.ready
      .then((booted) => {
        if (!booted) return;
        booted.logger.emit({
          body,
          severityNumber: booted.severity[level],
          severityText: level.toUpperCase(),
          attributes,
        });
      })
      .catch(() => {});
  } catch {
    // Logging must never break the app.
  }
}
