import { AsyncLocalStorage } from "node:async_hooks";

export type TelemetryContext = { userId: string | null; brandKey: string | null };

const storage = new AsyncLocalStorage<TelemetryContext>();

const EMPTY: TelemetryContext = { userId: null, brandKey: null };

/**
 * Prefer `runWithTelemetryContext` (isolated async scope) or pass explicit
 * `userId` / `brandKey` into capture calls. `enterWith` mutates the current
 * async scope and can bleed identity across concurrent work that shares it.
 * Kept for narrow fallbacks only.
 */
export function enterTelemetryContext(ctx: TelemetryContext): void {
  tryEnterContext(storage, ctx);
}

/**
 * Cloudflare Workers (workerd) ships AsyncLocalStorage without `enterWith`: it
 * throws "enterWith() is not implemented". This is only a telemetry fallback, so
 * a runtime that cannot do it must not fail the request (every workspace route
 * calls it through requireWorkspace). Callers on such a runtime pass `userId` and
 * `brandKey` explicitly. Returns whether the identity was bound.
 */
export function tryEnterContext(
  target: { enterWith(ctx: TelemetryContext): void },
  ctx: TelemetryContext,
): boolean {
  try {
    target.enterWith(ctx);
    return true;
  } catch {
    return false;
  }
}

/** Run fn inside an isolated telemetry context (preferred for jobs and handlers). */
export async function runWithTelemetryContext<T>(
  ctx: TelemetryContext,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(ctx, fn);
}

export function currentTelemetryContext(): TelemetryContext {
  return storage.getStore() ?? EMPTY;
}
