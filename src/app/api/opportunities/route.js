import { NextResponse } from "next/server";
import { generateOpportunityRecommendations } from "@/server/opportunities";

export async function POST(request) {
  try {
    const { gaps, brand } = await request.json();
    const recommendations = await generateOpportunityRecommendations({ gaps, brand });
    return NextResponse.json({ recommendations });
  } catch (error) {
    console.error("Opportunities LLM error:", error);
    return NextResponse.json({ error: "Failed to generate recommendations" }, { status: 500 });
  }
}
