import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";

// Node test reporter: how long each test file took, for scripts/run-shard.mjs.
export default async function* timings(source) {
  mkdirSync("test-results", { recursive: true });
  const output = `test-results/timings-unit-${process.pid}.tsv`;
  for await (const event of source) {
    if (event.type !== "test:summary" || !event.data.file) continue;
    appendFileSync(output, `${(event.data.duration_ms / 1000).toFixed(2)}\t${path.relative(process.cwd(), event.data.file).replace(/^\.test-build\//, "").replace(/\.mjs$/, ".ts")}\n`);
  }
  yield "";
}
