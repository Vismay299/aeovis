// Side-effect imports of every feature's job module. The tick route imports
// this file so a deployment defines every kind before it claims one.
import "./maintenance.ts";
import "../projectContext/jobs.ts";
import { registerCostJobs } from "../costs/jobs.ts";

registerCostJobs();
import "../../shared/pricing/jobs.ts";
import "../schedules/aiVisibilitySchedules.jobs.ts";
import "../email/jobs.ts";
import "../ga4/retention.ts";
import "../indexnow/jobs.ts";
import "../audit/job.ts";
import "../questions/jobs.ts";
import "../questions/history/jobs.ts";
import "../keywords/jobs.ts";
import "../workers/queuedCollection.jobs.ts";
import "../local/jobs.ts";
import "../../shared/export/retention.ts";
import "../../shared/rank-tracking/jobs.ts";
import "../explore/jobs.ts";
import "../backlinks/jobs.ts";
import "../assistant/jobs.ts";
import "../reports/jobs.ts";
import "../billing/creditJobs.ts";
import "../billing/jobs.ts";
