import { z } from "zod";

export const priceQuoteSchema = z.looseObject({
  action: z.string(),
  currency: z.literal("USD"),
  totalUsd: z.number().min(0), // what the run may reserve; the amount the customer approves
  expectedUsd: z.number().min(0).nullable(), // typical cost; null when unknown. Never approved.
  units: z.array(
    z.looseObject({
      key: z.string(),
      label: z.string(),
      count: z.int().min(0),
    }),
  ),
  lines: z.array(
    z.looseObject({
      label: z.string(),
      quantity: z.int().min(0),
      unitUsd: z.number().min(0),
      totalUsd: z.number().min(0),
    }),
  ),
  monthly: z
    .looseObject({
      interval: z.enum(["daily", "weekly", "monthly"]),
      runsPerMonth: z.int().min(1),
      totalUsd: z.number().min(0),
    })
    .nullable(),
  warnings: z.array(
    z.looseObject({
      code: z.string(),
      message: z.string(),
    }),
  ),
  blocked: z
    .looseObject({
      code: z.string(),
      message: z.string(),
      recovery: z.string().optional(),
    })
    .nullable(),
  // Present only for billing-managed workspaces (F30).
  credits: z
    .looseObject({
      required: z.int().min(0),
      included: z.boolean(),
      includedReason: z.enum(["weekly_scan", "trial_scan", "first_setup"]).nullable(),
      available: z.int().min(0),
      sufficient: z.boolean(),
      status: z.enum(["trial", "active", "past_due", "halted", "cancelled", "comped", "exempt"]),
      blocked: z
        .looseObject({
          code: z.enum(["subscription_required", "brand_slot_required", "insufficient_credits"]),
          message: z.string(),
          recovery: z.string(),
        })
        .nullable(),
      // Schedule quotes: credits each scheduled scan uses when it runs.
      scheduledScan: z
        .looseObject({ full: z.int().min(0), includedWeekly: z.int().min(0) })
        .optional(),
      // Scan and schedule quotes: the plan's weekly allowance and its value.
      weeklyAllowance: z
        .looseObject({ questions: z.int().min(1), credits: z.int().min(0) })
        .optional(),
      // Credits of requests the same click starts and charges separately.
      alsoCharged: z
        .array(z.looseObject({ label: z.string(), credits: z.int().min(0) }))
        .optional(),
      // Free-to-save trackers (backlink snapshots, rank tracking): credits
      // each scheduled run uses when it runs.
      scheduledRun: z
        .looseObject({
          credits: z.int().min(0),
          interval: z.enum(["daily", "weekly", "monthly"]),
          runsPerMonth: z.int().min(1),
        })
        .optional(),
    })
    .optional(),
  priceVersion: z.string(),
  quotedAt: z.iso.datetime(),
  inputsHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export type PriceQuote = z.infer<typeof priceQuoteSchema>;

export function quoteExceeds(freshUsd: number, approvedMaxUsd: number): boolean {
  return Math.round(freshUsd * 1e6) > Math.round(approvedMaxUsd * 1e6);
}

export { formatUsd } from "./money.ts";
