// The speed check: opens every page of a small and of a large business (5,000
// invoices) on a production build and fails when one got heavy. It looks at what
// does not depend on the computer: database queries, page size, script size; time
// only catches what is far off. Takes about a minute, plus the build.
//
//   npm run preview:build && npm run speed:check        (CI: job "Speed check")
//   npm run speed:check -- --all                        list every page, slowest first
//
// The limits and the pages that may exceed them are in limits.json. When a page
// fails, fix the page; raise a limit only for a reason, and write it there. What
// usually goes wrong: docs/ARCHITECTURE.md, "Keeping it fast".
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

const limits = JSON.parse(readFileSync(new URL("./limits.json", import.meta.url), "utf8"));
const port = Number(process.env.SPEED_PORT ?? 3377);
const base = `http://localhost:${port}`;
const ROUNDS = 3;

// The newest build there is, so that an old one is never measured by accident.
const builds = [".next", ".next-preview", ".next-validate"].filter((dir) => existsSync(`${dir}/BUILD_ID`))
  .sort((a, b) => statSync(`${b}/BUILD_ID`).mtimeMs - statSync(`${a}/BUILD_ID`).mtimeMs);
const dist = process.env.NEXT_DIST_DIR ?? builds[0];
if (!dist) throw new Error("No production build. Run npm run preview:build first.");

const root = mkdtempSync(path.join(tmpdir(), "erp-speed-"));
const metaFile = path.join(root, "meta.json");
const queryLog = path.join(root, "queries.jsonl");
const secret = randomBytes(48).toString("hex");
const env = { ...process.env, ERP_DATA_DIR: path.join(root, "data"), BETTER_AUTH_SECRET: secret, SPEED_META: metaFile, SPEED_QUERY_LOG: queryLog, SENTRY_DSN: "http://synthetic@127.0.0.1:9/1", NEXT_TELEMETRY_DISABLED: "1" };
let server;
const cleanUp = () => { server?.kill("SIGKILL"); rmSync(root, { recursive: true, force: true }); };
process.on("exit", cleanUp);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

console.log(`Build ${dist} of ${statSync(`${dist}/BUILD_ID`).mtime.toISOString().slice(0, 16)}. Preparing 5,000 invoices…`);
const fixture = spawnSync(process.execPath, ["--import", "tsx", "--import", "./scripts/server-only-node.mjs", "scripts/speed/fixture.ts"], { env, encoding: "utf8" });
if (fixture.status !== 0) throw new Error(`The test data could not be made.\n${fixture.stdout}\n${fixture.stderr}`);
const meta = JSON.parse(readFileSync(metaFile, "utf8"));

const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
let cookie = "";
function request(pathname, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const call = http.request(base + pathname, { method, agent, headers: { cookie, ...headers } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks), ms: performance.now() - started }));
    });
    call.on("error", reject);
    call.end(body);
  });
}

server = spawn(process.execPath, ["--require", "./scripts/speed/count-queries.cjs", "node_modules/next/dist/bin/next", "start", "-p", String(port)], {
  env: { ...env, NODE_ENV: "production", NEXT_DIST_DIR: dist, ERP_MIGRATION_MODE: "external", ERP_BACKGROUND_JOBS: "off", SETUP_KEY: secret, APP_DOMAIN: `localhost:${port}`, BETTER_AUTH_URL: base, BETTER_AUTH_TRUSTED_ORIGINS: base },
  stdio: ["ignore", "ignore", "inherit"],
});
for (let attempt = 0; ; attempt += 1) {
  if (await request("/api/health").then((answer) => answer.status === 200, () => false)) break;
  if (attempt > 150 || server.exitCode !== null) throw new Error("The server did not start.");
  await new Promise((resolve) => setTimeout(resolve, 200));
}
const login = await request("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: meta.email, password: meta.password }) });
if (login.status !== 200) throw new Error(`Signing in failed: ${login.status} ${login.body}`);
cookie = login.headers["set-cookie"].map((entry) => entry.split(";")[0]).join("; ");

/** "/sales/invoices/:id/edit": the same page of different records counts once. */
const patternOf = (pathname) => pathname.split("?")[0].split("/").slice(3)
  .map((part) => (/^[0-9a-f]{8}-/.test(part) || /\d{3,}/.test(part) || /^(acct|tax|loc|tpl)-/.test(part) || part.length > 30 ? ":id" : part)).join("/");

const pages = new Map();
const scripts = new Map();
const started = Date.now();
for (const size of ["small", "large"]) {
  const home = `/b/${meta[size]}`;
  const seen = new Set();
  // Every link leads on; these are not linked from the pages themselves. "?full": the quote with everything a document can hold.
  // "status=open" and "reconciled=no" make the server look at every entry of the account, not only those of the page.
  const queue = [`${home}/overview`, `${home}/overview?view=charts`, ...["section=imported", "status=open"].map((query) => `${home}/banking/accounts/${meta.statements[size]}?${query}`), `${home}/reports/bank-transactions?reconciled=no`, ...(size === "small" ? ["", "/edit"].map((page) => `${home}/sales/quotes/${meta.full}${page}?full`) : [])];
  while (queue.length) {
    const address = queue.shift();
    const pattern = `/${patternOf(address)}${address.match(/\?(view=charts|full|section=imported|status=open|reconciled=no)/)?.[0] ?? ""}`;
    if (seen.has(pattern)) continue;
    seen.add(pattern);
    const page = { ms: Infinity, kb: 0, status: 0 };
    for (let round = 0; round < ROUNDS; round += 1) {
      const answer = await request(address, { headers: { "x-speed-check": `${size} ${pattern}` } });
      Object.assign(page, { status: answer.status, ms: Math.min(page.ms, answer.ms), kb: Math.round(answer.body.length / 1024) });
      if (answer.status !== 200) break;
      if (round > 0) continue;
      const html = answer.body.toString();
      for (const [, href] of html.matchAll(/href="(\/b\/[^"#?]+)"/g)) if (href.startsWith(`${home}/`)) queue.push(href);
      if (size === "small") scripts.set(pattern, [...new Set([...html.matchAll(/\/_next\/(static\/chunks\/[^"\\?]+\.js)/g)].map((match) => match[1]))]);
    }
    pages.set(`${size} ${pattern}`, page);
  }
}
await new Promise((resolve) => setTimeout(resolve, 200));
for (const line of readFileSync(queryLog, "utf8").trim().split("\n")) {
  const { label, queries, most, query } = JSON.parse(line);
  Object.assign(pages.get(label) ?? {}, { queries, most, query });
}

const problems = [];
const limitOf = (pattern, key) => limits.pages[pattern]?.[key] ?? limits.everyPage[key];
for (const [label, page] of pages) {
  const [size, pattern] = [label.slice(0, 5), label.slice(6)];
  if (page.status >= 400) problems.push(`${label}: answers ${page.status}`);
  if (page.status !== 200) continue;
  const small = pages.get(`small ${pattern}`);
  if (page.queries > limitOf(pattern, "queries")) problems.push(`${label}: ${page.queries} database queries (limit ${limitOf(pattern, "queries")}); ${page.most} times: ${page.query}`);
  else if (size === "large" && small?.status === 200 && page.queries - small.queries > limits.everyPage.moreQueriesWhenLarge) problems.push(`${label}: ${page.queries} database queries, ${small.queries} in a small business: one per record? ${page.most} times: ${page.query}`);
  if (page.kb > limitOf(pattern, "kb")) problems.push(`${label}: the page is ${page.kb} KB (limit ${limitOf(pattern, "kb")})`);
  if (page.ms > limitOf(pattern, "ms")) problems.push(`${label}: ${Math.round(page.ms)} ms at best (limit ${limitOf(pattern, "ms")})`);
}

// Script size, compressed. The file for old browsers (nomodule) is not downloaded by today's.
const sizes = new Map();
const read = (file) => readFileSync(path.join(dist, file));
const isPolyfill = (file) => read(file).includes("Object.fromEntries") && read(file).includes("Array.prototype.flatMap");
const weigh = (file) => { if (!sizes.has(file)) sizes.set(file, isPolyfill(file) ? 0 : gzipSync(read(file), { level: 5 }).length / 1024); return sizes.get(file); };
const scriptKb = (files) => Math.round(files.reduce((sum, file) => sum + weigh(file), 0));
const shared = [...scripts.values()].reduce((common, files) => common.filter((file) => files.includes(file)));
if (scriptKb(shared) > limits.sharedScriptKb) problems.push(`Every page loads ${scriptKb(shared)} KB of script (limit ${limits.sharedScriptKb})`);
for (const [pattern, files] of scripts) if (scriptKb(files) > limits.pageScriptKb) problems.push(`${pattern}: loads ${scriptKb(files)} KB of script (limit ${limits.pageScriptKb})`);
const allScripts = readdirSync(path.join(dist, "static/chunks")).filter((file) => file.endsWith(".js")).map((file) => `static/chunks/${file}`);
// A library that renamed the text it is recognised by would otherwise slip through.
for (const [name, mark] of Object.entries(limits.notOnEveryPage)) if (!allScripts.some((file) => read(file).includes(mark))) problems.push(`"${mark}" is nowhere in the build: choose another text to recognise ${name} by (limits.json)`);
for (const [name, mark] of Object.entries(limits.notOnEveryPage)) if (shared.some((file) => read(file).includes(mark))) problems.push(`Every page loads ${name}: a layout or a component of the shell imports it`);

const opened = [...pages].filter(([, page]) => page.status === 200).sort((a, b) => b[1].ms - a[1].ms);
const row = ([label, page]) => `${String(Math.round(page.ms)).padStart(6)} ms ${String(page.queries).padStart(6)} queries ${String(page.kb).padStart(6)} KB  ${label}`;
console.log(`${opened.length} pages in ${Math.round((Date.now() - started) / 1000)} s. Script on every page: ${scriptKb(shared)} KB; heaviest page: ${Math.max(...[...scripts.values()].map(scriptKb))} KB.`);
console.log(opened.slice(0, process.argv.includes("--all") ? undefined : 12).map(row).join("\n"));
if (problems.length) {
  console.error(`\n${problems.length} too heavy:\n- ${problems.join("\n- ")}\n\nSee "Keeping it fast" in docs/ARCHITECTURE.md.`);
  process.exit(1);
}
console.log("\nNothing got heavier than its limit.");
process.exit(0);
