import test from "node:test";
import assert from "node:assert/strict";
import { runInBackground } from "./background.js";
import { makeSelfContinue } from "./selfContinue.js";
import { POST } from "../app/api/internal/background/route.ts";

const CONTEXT = Symbol.for("__cloudflare-context__");

/** A queue that records what it was sent. */
function fakeQueue() {
  const sent = [];
  return { sent, send: async (task) => void sent.push(task) };
}

async function withQueue(queue, work) {
  const previous = globalThis[CONTEXT];
  globalThis[CONTEXT] = { env: { BACKGROUND_QUEUE: queue }, ctx: { waitUntil() {} } };
  try {
    return await work();
  } finally {
    globalThis[CONTEXT] = previous;
  }
}

test("without a queue the work runs in place", async () => {
  let ran = 0;
  await runInBackground({ kind: "scan-chunk", jobId: "a" }, async () => void (ran += 1), { queue: null });
  assert.equal(ran, 1);
});

test("with a queue the task is sent and nothing runs in this request", async () => {
  const queue = fakeQueue();
  await runInBackground({ kind: "scan-chunk", jobId: "a" }, async () => assert.fail("ran in place"), { queue });
  assert.deepEqual(queue.sent, [{ kind: "scan-chunk", jobId: "a" }]);
});

test("a send failure falls back to running the work", async () => {
  let ran = 0;
  const queue = { send: async () => { throw new Error("queue down"); } };
  await runInBackground({ kind: "scan-chunk", jobId: "a" }, async () => void (ran += 1), {
    queue,
    logger: { error() {} },
  });
  assert.equal(ran, 1);
});

test("on Cloudflare a self-continue is queued instead of fetched", async () => {
  const queue = fakeQueue();
  const result = await withQueue(queue, async () => {
    const fire = makeSelfContinue({ routePath: "/api/content/worker", label: "t" });
    const fired = fire("job 1");
    await new Promise((resolve) => setImmediate(resolve));
    return fired;
  });
  assert.deepEqual(result, { fired: true, reason: null });
  assert.deepEqual(queue.sent, [{ kind: "route", path: "/api/content/worker?job_id=job%201" }]);
});

async function call(body, { secret = "test-secret", header = secret, runners = {} } = {}) {
  const previous = process.env.CRON_SECRET;
  if (secret) process.env.CRON_SECRET = secret;
  else delete process.env.CRON_SECRET;
  try {
    const request = new Request("http://localhost/api/internal/background", {
      method: "POST",
      headers: header ? { authorization: `Bearer ${header}` } : {},
      body: JSON.stringify(body),
    });
    return (await POST(request, undefined, runners)).status;
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
}

test("the consumer route refuses callers without the cron secret", async () => {
  const runners = { runScanChunk: async () => assert.fail("unauthorized work ran") };
  const task = { kind: "scan-chunk", jobId: "a" };
  assert.equal(await call(task, { header: "wrong", runners }), 401);
  assert.equal(await call(task, { header: null, runners }), 401);
  assert.equal(await call(task, { secret: null, header: null, runners }), 401);
});

test("the consumer route answers only after the work has finished", async () => {
  let finished = false;
  const status = await call(
    { kind: "scan-chunk", jobId: "a" },
    {
      runners: {
        runScanChunk: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          finished = true;
        },
      },
    },
  );
  assert.equal(status, 200);
  assert.equal(finished, true);
});

test("the consumer route rejects unknown tasks and reports failed ones", async () => {
  assert.equal(await call({ kind: "nope" }), 400);
  const runners = { runScanChunk: async () => { throw new Error("boom"); } };
  assert.equal(await call({ kind: "scan-chunk", jobId: "a" }, { runners }), 500);
});
