// Refuses to run a Cloudflare build when real .env files are present.
//
// @opennextjs/cloudflare compiles .env, .env.local and .env.<mode>(.local) into
// the Worker bundle. Building in a working copy that holds .env.local would ship
// those secrets inside the deployed Worker. Build from a clean checkout (CI or a
// fresh worktree) and give runtime secrets to `wrangler secret put` instead.
import { readdirSync } from "node:fs";

const offending = readdirSync(process.cwd()).filter(
  (name) => name.startsWith(".env") && name !== ".env.example",
);
if (offending.length > 0) {
  console.error(
    `Refusing to build for Cloudflare: ${offending.join(", ")} present in ${process.cwd()}.\n` +
      "OpenNext would bundle these into the Worker. Build from a clean checkout instead.",
  );
  process.exit(1);
}
