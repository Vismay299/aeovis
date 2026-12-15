import { generateContent } from "./openrouter.js";
import { getOpenRouterEngineModel } from "../shared/engines/openRouterProbe.js";

/**
 * One-sentence strategic recommendations for prompts where the brand is not
 * mentioned. Returns an array of strings in prompt order; throws when the model
 * is unreachable or answers with something that is not JSON, so the route can
 * say so instead of showing an empty "no recommendations" success.
 *
 * Gemini is served through the shared OpenRouter gateway (LLM_API_KEY), the
 * same route the Gemini scan engine uses, so no separate Google key exists.
 *
 * @param {{ gaps: Array<object>, brand: string }} input
 * @returns {Promise<string[]>}
 */
export async function generateOpportunityRecommendations({ gaps, brand }) {
  if (!gaps || gaps.length === 0) return [];

  const promptText = `You are an SEO and AEO (Answer Engine Optimization) expert.
I have identified ${gaps.length} high-value prompts where the brand "${brand}" is currently NOT mentioned by the AI, but competitors might be.

  Here are the gaps (prompts):
${gaps.map((g, i) => {
  const comps = g.competitorsFound || g.competitors_found || [];
  return `${i + 1}. Prompt: "${g.prompt}" | Volume: ${g.volume || g.sentiment || "Medium"} | Competitors present: ${comps.join(", ")}`;
}).join("\n")}

For EACH of these prompts, provide a 1-sentence strategic recommendation on how "${brand}" can capture this query (e.g., "Publish a comparison guide against competitor X" or "Create a dedicated landing page addressing this high-intent query").

Return a JSON array of strings in the exact same order as the prompts.
Only return valid JSON.`;

  const stats = { tokens: 0 };
  // The model is a reasoning model: ask for the smallest effort it accepts or
  // the call outlives its timeout (see src/server/openrouter.js).
  const { text: jsonStr } = await generateContent(promptText, {
    model: getOpenRouterEngineModel("gemini"),
    jsonMode: true,
    temperature: 0.2,
    reasoningEffort: "low",
    stats,
    timeout: 30000,
  });
  console.log(`[opportunities] generated in ${stats.tokens} tokens`);
  const cleanStr = jsonStr.replace(/```json\n?|\n?```/g, "").trim();
  const result = JSON.parse(cleanStr);

  if (Array.isArray(result)) return result;
  if (result.recommendations && Array.isArray(result.recommendations)) return result.recommendations;
  return [];
}
