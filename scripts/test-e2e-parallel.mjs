#!/usr/bin/env node
/**
 * Runs the browser suite as N shards at once on this machine (default: one per
 * CPU, at most 4). Each shard has its own server, port and disposable data, as
 * the CI shards do. Needs a production build first:
 *   NEXT_DIST_DIR=.next-validate npm run build
 * Usage: npm run test:e2e:parallel [-- --shards 3] [extra playwright args]
 */
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";

const args = process.argv.slice(2);
const flag = args.indexOf("--shards");
const shards = flag >= 0 ? Number(args.splice(flag, 2)[1]) : Math.min(4, Math.max(1, availableParallelism()));
const started = Date.now();

const runs = Array.from({ length: shards }, (_, index) => new Promise((resolve) => {
  const shard = index + 1;
  const child = spawn("npx", ["playwright", "test", `--shard=${shard}/${shards}`, "--reporter=dot", ...args], {
    env: { ...process.env, ERP_BROWSER_PORT: String(3310 + shard), ERP_BROWSER_RUN_TAG: `shard${shard}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  child.on("close", (code) => resolve({ shard, code, output }));
}));

const results = await Promise.all(runs);
let failed = false;
for (const { shard, code, output } of results) {
  const summary = output.split("\n").filter((line) => /\b(passed|failed|flaky|skipped)\b/.test(line)).join(" ").trim();
  console.log(`shard ${shard}/${shards}: ${code === 0 ? "ok" : "FAILED"} ${summary}`);
  if (code !== 0) {
    failed = true;
    console.log(output.split("\n").slice(-60).join("\n"));
  }
}
console.log(`browser suite: ${failed ? "FAILED" : "passed"} in ${Math.round((Date.now() - started) / 1000)}s (${shards} shards)`);
process.exit(failed ? 1 : 0);
