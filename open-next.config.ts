import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Minimal OpenNext config for Cloudflare Workers. No incremental (ISR) cache
// binding yet: the app renders dynamically and does not rely on ISR.
export default defineCloudflareConfig({});
