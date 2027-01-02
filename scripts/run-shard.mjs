// Runs one share of a test suite, with the shares balanced by how long each
// file took last time (tests/timings.json) instead of by the number of tests.
//
//   node scripts/run-shard.mjs unit 1/3        unit, accounting, platform and integration tests
//   node scripts/run-shard.mjs browser 2/8     Playwright specs
//   node scripts/run-shard.mjs files tests/accounting/a.test.ts tests/unit/b.test.ts   only these, the quick way
//   node scripts/run-shard.mjs unit 1/3 --list only print the files
//   node scripts/run-shard.mjs record          update tests/timings.json from test-results/ (own runs, or the
//                                              timings-* artifacts of a CI run downloaded there)
//
// A file without a time counts as a typical one, so the timings need refreshing
// only now and then.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, globSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { TEST_BUILD, buildTests, compiledName, testFiles } from "./build-tests.mjs";

const TIMINGS = "tests/timings.json";

/**
 * What every test process would otherwise do again for itself: compile the
 * worker threads from source (seconds for each backup, restore and PDF; the app
 * runs the same bundles), look up the browser for PDFs, and wait for the disk.
 */
async function prepareUnit() {
  await buildTests();
  process.env.ERP_WORKER_MODE ??= "bundle";
  if (process.env.ERP_WORKER_MODE === "bundle") {
    process.env.ERP_WORKER_BUNDLE_DIR = path.resolve(TEST_BUILD, "workers");
    if (spawnSync(process.execPath, [path.join(import.meta.dirname, "build-workers.mjs")], { stdio: "inherit" }).status) process.exit(1);
  }
  if (!process.env.PUPPETEER_EXECUTABLE_PATH) {
    const chromium = (await import("playwright-core")).default.chromium.executablePath();
    if (existsSync(chromium)) process.env.PUPPETEER_EXECUTABLE_PATH = chromium;
  }
  // Databases of tests live for seconds: in memory where there is plenty.
  if (!process.env.TMPDIR && roomInMemory()) {
    const root = mkdtempSync("/dev/shm/erp-tests-");
    process.env.TMPDIR = root;
    process.on("exit", () => rmSync(root, { recursive: true, force: true }));
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));
  }
}
function roomInMemory() {
  try {
    accessSync("/dev/shm", constants.W_OK);
    const { bavail, bsize } = statfsSync("/dev/shm");
    return bavail * bsize > 3 * 1024 ** 3;
  } catch {
    return false;
  }
}

const suites = {
  unit: {
    files: testFiles,
    prepare: prepareUnit,
    command: (files) => [process.execPath, "--import", "./scripts/server-only-node.mjs", "--import", "./scripts/test-isolation.mjs",
      "--test-force-exit", `--test-concurrency=${availableParallelism()}`, "--test-reporter=spec", "--test-reporter-destination=stdout", "--test-reporter=./scripts/timing-reporter.mjs", "--test-reporter-destination=stdout", "--test", ...files.map(compiledName)],
  },
  browser: {
    files: () => globSync("tests/e2e/**/*.spec.ts"),
    // Playwright takes patterns, not paths: match each file's end exactly.
    command: (files) => ["npx", "playwright", "test", ...files.map((file) => `${file.replaceAll(".", "\\.")}$`)],
  },
};

const timings = JSON.parse(readFileSync(TIMINGS, "utf8"));
const [name, shard, ...rest] = process.argv.slice(2);

if (name === "record") {
  for (const file of globSync("test-results/timings-*.tsv")) {
    for (const line of readFileSync(file, "utf8").trim().split("\n")) {
      const [seconds, test] = line.split("\t");
      if (test) timings[test] = Math.max(0.1, Math.round(Number(seconds) * 10) / 10);
    }
  }
  // Playwright's own reports (artifact timings-browser-<n> of a CI run, or a local run).
  for (const file of globSync("test-results/**/browser-summary*.json")) {
    const add = (suite, spec) => {
      for (const entry of suite.specs ?? []) for (const run of entry.tests) spec.seconds += (run.results.at(-1)?.duration ?? 0) / 1000;
      for (const child of suite.suites ?? []) add(child, spec);
    };
    for (const suite of JSON.parse(readFileSync(file, "utf8")).suites) {
      const spec = { seconds: 0 };
      add(suite, spec);
      if (spec.seconds) timings[`tests/e2e/${suite.file}`] = Math.round(spec.seconds * 10) / 10;
    }
  }
  const known = new Set(Object.values(suites).flatMap((suite) => suite.files()));
  writeFileSync(TIMINGS, `${JSON.stringify(Object.fromEntries(Object.entries(timings).filter(([file]) => known.has(file)).sort()), null, 1)}\n`);
  process.exit(0);
}

if (name === "files") {
  const asked = process.argv.slice(3);
  const known = new Set(testFiles());
  const missing = asked.filter((file) => !known.has(path.normalize(file)));
  if (!asked.length || missing.length) throw new Error(missing.length ? `No such test file: ${missing.join(", ")}` : "Usage: run-shard.mjs files <test files>");
  await prepareUnit();
  const [program, ...args] = suites.unit.command(asked.map((file) => path.normalize(file)));
  process.exit(spawnSync(program, args, { stdio: "inherit" }).status ?? 1);
}

const suite = suites[name];
const [index, count] = (shard ?? "").split("/").map(Number);
if (!suite || !(index >= 1 && index <= count)) throw new Error("Usage: run-shard.mjs unit|browser <n>/<total> [--list] | record");

const files = suite.files().sort();
const measured = files.map((file) => timings[file]).filter((seconds) => seconds !== undefined).sort((a, b) => a - b);
const typical = measured[Math.floor(measured.length / 2)] ?? 1;
const cost = (file) => timings[file] ?? typical;

// Longest first, each to the share with the least work so far.
const shares = Array.from({ length: count }, () => ({ seconds: 0, files: [] }));
for (const file of [...files].sort((a, b) => cost(b) - cost(a) || a.localeCompare(b))) {
  const share = shares.reduce((least, entry) => (entry.seconds < least.seconds ? entry : least));
  share.files.push(file);
  share.seconds += cost(file);
}
const mine = shares[index - 1];
console.log(`${name} ${index}/${count}: ${mine.files.length} of ${files.length} files, about ${Math.round(mine.seconds)} s of tests (shares: ${shares.map((entry) => Math.round(entry.seconds)).join(", ")})`);
if (rest.includes("--list")) console.log(mine.files.join("\n"));
else if (mine.files.length) {
  await suite.prepare?.();
  const [program, ...args] = suite.command(mine.files.sort());
  process.exit(spawnSync(program, [...args, ...rest], { stdio: "inherit" }).status ?? 1);
}
