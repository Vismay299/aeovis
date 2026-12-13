/**
 * Long background work on Cloudflare.
 *
 * `keepAlive` (waitUntil) only holds a Worker for about 30 s after the response
 * is sent. A scan chunk, content job or job tick runs for minutes, so on
 * Cloudflare it is sent to a queue instead. The consumer in
 * cloudflare/worker.ts calls /api/internal/background and waits for the answer,
 * which keeps the invocation alive for as long as the work takes (up to the
 * queue consumer's 15 minutes).
 *
 * With no queue binding (local dev, tests) the work runs through keepAlive,
 * exactly as before.
 */
import { keepAlive } from "./keepAlive.js";

const CLOUDFLARE_CONTEXT = Symbol.for("__cloudflare-context__");

export function backgroundQueue() {
  return globalThis[CLOUDFLARE_CONTEXT]?.env?.BACKGROUND_QUEUE ?? null;
}

/**
 * @param {{kind: string, [key: string]: unknown}} task serializable description of the work
 * @param {() => Promise<unknown>} run the same work, for when there is no queue
 * @param {object} [opts]
 * @param {string} [opts.label] as for keepAlive
 * @param {number} [opts.maxMs] as for keepAlive
 * @param {(p: Promise<unknown>) => void} [opts.waitUntil] as for keepAlive
 * @param {{error: Function}} [opts.logger]
 * @param {(work: any, opts?: any) => unknown} [opts.hold] for callers that already inject keepAlive
 * @param {{send: (task: unknown) => Promise<unknown>}|null} [opts.queue] injected by tests
 */
export function runInBackground(task, run, opts = {}) {
  const { hold = keepAlive, queue = backgroundQueue(), ...holdOpts } = opts;
  if (!queue) return hold(run, holdOpts);
  const { logger = console } = holdOpts;
  return hold(async () => {
    try {
      await queue.send(task);
    } catch (err) {
      // Running it here may be cut short, but dropping it certainly is.
      logger.error(`[background] could not queue ${task.kind}:`, err?.message ?? err);
      await run();
    }
  }, holdOpts);
}
