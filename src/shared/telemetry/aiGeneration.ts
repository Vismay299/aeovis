// AI Observability: manual `$ai_generation` / `$ai_span` capture for the LLM
// calls this app makes through paths PostHog has no wrapper for (the Vercel AI
// SDK on an OpenRouter provider, raw OpenAI-compatible fetches, the Gemini
// SDK, and the answer-engine probes).
//
// Same rules as captureServerEvent (server.ts): nothing is sent unless server
// telemetry is on, the `product_analytics` feature is enabled and the signed-in
// user has consented. The distinct id is the Supabase user id, never an email.
// A capture never fails or stalls the LLM call it describes: callers do not
// await it, and the send is bounded and wrapped in keepAlive.
//
// NOTE: this module is reachable from client bundles (the probe modules are
// imported by a client component), so every server-only module loads through
// loadServerDeps(), whose imports webpack drops from the browser build.

async function loadServerDeps() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [context, posthog, flags, supabase, privacy, keepAlive] = await Promise.all([
      import("./context.ts"),
      import("posthog-node"),
      import("../../server/features/flags.ts"),
      import("../supabase/admin.js"),
      import("./privacy.ts"),
      import("../../server/keepAlive.js"),
    ]);
    return { context, posthog, flags, supabase, privacy, keepAlive };
  }
  return null;
}

/**
 * Privacy mode for AI events. false (the default) keeps prompt and completion
 * content in `$ai_input` and `$ai_output_choices`. Set to true to drop both
 * from every event this module sends. Docs:
 * https://posthog.com/docs/ai-observability/privacy-mode
 */
export const AI_PRIVACY_MODE = false;

const FLUSH_TIMEOUT_MS = 3_000;

export type AiMessage = { role: string; content: unknown };

export type AiGenerationInput = {
  model: string;
  provider: string;
  /** Prompt messages. Dropped when AI_PRIVACY_MODE is true. */
  input?: AiMessage[] | null;
  /** Completion text. Dropped when AI_PRIVACY_MODE is true. */
  output?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  /** Wall time of the call in milliseconds. */
  latencyMs?: number | null;
  /** Real cost when the gateway reported it. Left off otherwise so PostHog prices it. */
  costUsd?: number | null;
  /** One id per turn / job step, shared by every call in it. */
  traceId?: string | null;
  /** One id per conversation. */
  sessionId?: string | null;
  spanName?: string | null;
  isError?: boolean;
  /** Error class or code only, never a provider message that can quote content. */
  error?: string | null;
  httpStatus?: number | null;
  stream?: boolean;
  temperature?: number | null;
  maxTokens?: number | null;
  baseUrl?: string | null;
  userId?: string | null;
  brandKey?: string | null;
};

export type AiSpanInput = {
  name: string;
  traceId: string;
  sessionId?: string | null;
  latencyMs?: number | null;
  isError?: boolean;
  /** Tool input / output, dropped when AI_PRIVACY_MODE is true. */
  inputState?: unknown;
  outputState?: unknown;
  userId?: string | null;
  brandKey?: string | null;
};

type AiClient = {
  captureAi: (args: {
    distinctId: string;
    event: string;
    properties?: Record<string, unknown>;
    groups?: Record<string, string>;
  }) => unknown;
  flush: () => Promise<void>;
};

let cachedClient: { key: string; host: string; client: AiClient } | null = null;

function getAiClient(
  mod: typeof import("posthog-node"),
  key: string,
  host: string,
): AiClient {
  if (cachedClient && cachedClient.key === key && cachedClient.host === host) {
    return cachedClient.client;
  }
  const PostHog = mod.PostHog as unknown as new (
    key: string,
    opts: Record<string, unknown>,
  ) => AiClient;
  const client = new PostHog(key, {
    host,
    flushAt: 1,
    flushInterval: 0,
    requestTimeout: 2000,
    fetchRetryCount: 0,
    disableGeoip: true,
    privacyMode: AI_PRIVACY_MODE,
  });
  cachedClient = { key, host, client };
  return client;
}

function clean(properties: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(properties)) {
    if (value !== undefined && value !== null) out[name] = value;
  }
  return out;
}

function safeId(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  // PostHog accepts letters, digits and - _ ~ . @ ( ) ! ' : | in trace / session ids.
  const id = value.replace(/[^A-Za-z0-9\-_~.@()!':|]/g, "_");
  return id || undefined;
}

type Identity = { userId?: string | null; brandKey?: string | null };

function identityFor(
  i: Identity,
  context: typeof import("./context.ts"),
): { userId: string | null; brandKey: string | null } {
  // Called from the caller's own async chain, so the ALS context is still live.
  const ctx = context.currentTelemetryContext();
  return {
    userId: i.userId !== undefined ? i.userId : ctx.userId,
    brandKey: i.brandKey !== undefined ? i.brandKey : ctx.brandKey,
  };
}

async function send(
  event: "$ai_generation" | "$ai_span",
  properties: Record<string, unknown>,
  identity: Identity,
): Promise<void> {
  try {
    const env = process.env;
    if (String(env.TELEMETRY_DISABLED ?? "") === "1") return;
    const key = String(env.POSTHOG_PROJECT_KEY ?? "").trim();
    const host = String(env.POSTHOG_HOST ?? "").trim();
    if (!key || !host) return;

    const deps = await loadServerDeps();
    if (!deps) return;
    const { privacy } = deps;
    const who = identityFor(identity, deps.context);
    if (!who.userId) return;
    if (!(await deps.flags.isFeatureEnabled("product_analytics", who.brandKey ?? undefined))) return;
    const admin = deps.supabase.getSupabaseAdmin();
    if (!(await privacy.hasConsent(admin ?? undefined, who.userId))) return;
    const tid = await privacy.telemetryIdFor(admin ?? undefined, who.brandKey);

    const client = getAiClient(deps.posthog, key, host);
    client.captureAi({
      distinctId: who.userId,
      event,
      properties: { ...properties, $lib_custom: "perceev-server" },
      groups: tid ? { workspace: tid } : undefined,
    });
    // Bounded flush: this runs off the LLM call's path, but a hung PostHog must
    // not hold the instance either.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      client.flush().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
  } catch {
    // Telemetry must never break the LLM call.
  }
}

function dispatch(
  event: "$ai_generation" | "$ai_span",
  properties: Record<string, unknown>,
  identity: Identity,
): void {
  try {
    const work = send(event, properties, identity);
    void loadServerDeps()
      .then((deps) => deps?.keepAlive.keepAlive(work, { label: "ai-observability" }))
      .catch(() => {});
  } catch {
    /* never throws */
  }
}

/**
 * Record one LLM call as `$ai_generation`. Fire and forget: returns at once,
 * never throws, never awaits PostHog. Call it after the model answered or failed.
 */
export function captureAiGeneration(i: AiGenerationInput): void {
  try {
    dispatch(
      "$ai_generation",
      clean({
        $ai_trace_id: safeId(i.traceId) ?? globalThis.crypto.randomUUID(),
        $ai_session_id: safeId(i.sessionId),
        $ai_span_name: i.spanName,
        $ai_model: i.model,
        $ai_provider: i.provider,
        $ai_base_url: i.baseUrl,
        $ai_input: AI_PRIVACY_MODE ? undefined : i.input,
        $ai_output_choices: AI_PRIVACY_MODE
          ? undefined
          : i.output == null
            ? undefined
            : [{ role: "assistant", content: i.output }],
        $ai_input_tokens: i.inputTokens,
        $ai_output_tokens: i.outputTokens,
        $ai_latency: i.latencyMs == null ? undefined : i.latencyMs / 1000,
        $ai_total_cost_usd: i.costUsd,
        $ai_cost_passthrough: i.costUsd == null ? undefined : true,
        $ai_is_error: i.isError ? true : undefined,
        $ai_error: i.error,
        $ai_http_status: i.httpStatus,
        $ai_stream: i.stream,
        $ai_temperature: i.temperature,
        $ai_max_tokens: i.maxTokens,
      }),
      i,
    );
  } catch {
    /* never throws */
  }
}

/** Record one tool run inside a turn as `$ai_span`, sharing the turn's trace id. */
export function captureAiSpan(i: AiSpanInput): void {
  try {
    dispatch(
      "$ai_span",
      clean({
        $ai_trace_id: safeId(i.traceId),
        $ai_session_id: safeId(i.sessionId),
        $ai_span_name: i.name,
        $ai_latency: i.latencyMs == null ? undefined : i.latencyMs / 1000,
        $ai_is_error: i.isError ? true : undefined,
        $ai_input_state: AI_PRIVACY_MODE ? undefined : i.inputState,
        $ai_output_state: AI_PRIVACY_MODE ? undefined : i.outputState,
      }),
      i,
    );
  } catch {
    /* never throws */
  }
}
