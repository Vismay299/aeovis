// Runs one queued background task and answers only when it has finished. Called
// by the queue consumer in cloudflare/worker.ts; see src/server/background.js.
import { z } from "zod";
import { isCronAuthorized } from "../../../../server/cronAuth.js";
import { jsonOk } from "../../../../shared/http/errors.ts";
import { runScanChunk } from "../../../../server/workers/scanWorker.js";
import { startContentJob, reviseContentItem } from "../../../../shared/content/contentWorker.js";
import "../../../../server/jobs/kinds.ts";
import { runTick } from "../../../../server/jobs/tick.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const taskSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("scan-chunk"), jobId: z.string().min(1) }),
  z.object({ kind: z.literal("content-job"), jobId: z.string().min(1), leaseOwner: z.string().optional() }),
  z.object({ kind: z.literal("content-revision"), itemId: z.string().min(1), comment: z.string() }),
  z.object({ kind: z.literal("jobs-tick"), jobId: z.uuid().optional() }),
]);

export type BackgroundTask = z.infer<typeof taskSchema>;

export type BackgroundRunners = {
  runScanChunk: (jobId: string) => Promise<unknown>;
  startContentJob: (jobId: string, deps: Record<string, unknown>) => Promise<unknown>;
  reviseContentItem: (itemId: string, comment: string) => Promise<unknown>;
  runTick: (input: { jobId?: string; startedAt: number }) => Promise<unknown>;
};

const RUNNERS: BackgroundRunners = {
  runScanChunk: runScanChunk as BackgroundRunners["runScanChunk"],
  startContentJob: startContentJob as BackgroundRunners["startContentJob"],
  reviseContentItem: reviseContentItem as BackgroundRunners["reviseContentItem"],
  runTick,
};

function run(task: BackgroundTask, runners: BackgroundRunners): Promise<unknown> {
  const startedAt = Date.now();
  switch (task.kind) {
    case "scan-chunk":
      return runners.runScanChunk(task.jobId);
    case "content-job":
      return runners.startContentJob(task.jobId, { leaseOwner: task.leaseOwner, invocationStartMs: startedAt });
    case "content-revision":
      return runners.reviseContentItem(task.itemId, task.comment);
    case "jobs-tick":
      return runners.runTick({ jobId: task.jobId, startedAt });
  }
}

export async function POST(request: Request, _context?: unknown, deps: Partial<BackgroundRunners> = {}) {
  // Stricter than isCronAuthorized alone: this route starts paid work, so it
  // stays closed wherever no secret is configured.
  const searchParams = new URL(request.url).searchParams;
  if (
    !process.env.CRON_SECRET?.trim() ||
    !isCronAuthorized(request, searchParams, { label: "background", warned: { value: true } })
  ) {
    return jsonOk({ error: "Unauthorized" }, 401);
  }
  const parsed = taskSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonOk({ error: "Unknown task" }, 400);

  try {
    await run(parsed.data, { ...RUNNERS, ...deps });
    return jsonOk({ done: parsed.data.kind });
  } catch (error) {
    console.error(`[background] ${parsed.data.kind} failed:`, error instanceof Error ? error.message : error);
    return jsonOk({ error: "Task failed" }, 500);
  }
}
