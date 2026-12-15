import test from "node:test";
import assert from "node:assert/strict";
import { generateOpportunityRecommendations } from "./opportunities.js";

// Gemini is served through the shared OpenRouter gateway. This pins that the
// opportunities feature needs LLM_API_KEY only: no Google key, no Google SDK.

const GAPS = [{ prompt: "best crm for startups", volume: "High", competitorsFound: ["Acme"] }];

async function withGateway(reply, run) {
  const saved = { fetch: globalThis.fetch, env: { ...process.env } };
  delete process.env.GEMINI_API_KEY;
  process.env.LLM_API_KEY = "sk-EXAMPLE-NOT-A-REAL-KEY";
  process.env.LLM_BASE_URL = "https://openrouter.ai/api/v1";
  process.env.OPENROUTER_GEMINI_MODEL = "google/gemini-test-model";
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return reply();
  };
  try {
    await run(calls);
  } finally {
    globalThis.fetch = saved.fetch;
    process.env = saved.env;
  }
}

const completion = (content) => () =>
  new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0001 },
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );

test("recommendations come from the configured Gemini model on OpenRouter", async () => {
  await withGateway(completion('["Publish a comparison guide against Acme."]'), async (calls) => {
    const out = await generateOpportunityRecommendations({ gaps: GAPS, brand: "Perceev" });
    assert.deepEqual(out, ["Publish a comparison guide against Acme."]);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(calls[0].body.model, "google/gemini-test-model");
    assert.deepEqual(calls[0].body.reasoning, { effort: "low" });
    assert.deepEqual(calls[0].body.response_format, { type: "json_object" });
    assert.equal(calls[0].init.headers.Authorization, "Bearer sk-EXAMPLE-NOT-A-REAL-KEY");
  });
});

test("an object-wrapped answer is unwrapped", async () => {
  await withGateway(completion('{"recommendations":["One."]}'), async () => {
    assert.deepEqual(await generateOpportunityRecommendations({ gaps: GAPS, brand: "Perceev" }), ["One."]);
  });
});

test("no gaps answers empty without calling any model", async () => {
  await withGateway(completion("[]"), async (calls) => {
    assert.deepEqual(await generateOpportunityRecommendations({ gaps: [], brand: "Perceev" }), []);
    assert.deepEqual(await generateOpportunityRecommendations({ gaps: undefined, brand: "Perceev" }), []);
    assert.equal(calls.length, 0);
  });
});

test("a gateway refusal throws, so the route can answer 500 instead of an empty success", async () => {
  await withGateway(() => new Response("denied", { status: 401 }), async () => {
    await assert.rejects(generateOpportunityRecommendations({ gaps: GAPS, brand: "Perceev" }), /401|refused/);
  });
});
