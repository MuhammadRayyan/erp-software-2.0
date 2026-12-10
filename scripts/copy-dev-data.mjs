// `npm run data:copy` — gives a git worktree its own copy of the dev data.
//
// Worktrees used to point ERP_DATA_DIR at the main checkout's ./data. A branch
// with a new migration then upgraded the shared databases, and every other
// checkout refused to open them ("schema version N is newer than this
// application understands"). Run this once in a new worktree instead: it
// copies the main checkout's data (SQLite files through the backup API, so a
// running server's WAL is included) into ./data and points .env at it.
//
//   npm run data:copy              copy from the main checkout's ./data
//   npm run data:copy -- <dir>     copy from another data directory
//   npm run data:copy -- --force   replace an existing ./data
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const args = process.argv.slice(2);
const force = args.includes("--force");
const explicitSource = args.find((arg) => !arg.startsWith("--"));

function mainCheckout() {
  const porcelain = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" });
  const first = porcelain.split("\n").find((line) => line.startsWith("worktree "));
  if (!first) throw new Error("Could not find the main checkout with `git worktree list`.");
  return first.slice("worktree ".length);
}

const target = path.resolve("data");
const source = path.resolve(explicitSource ?? path.join(mainCheckout(), "data"));

if (source === target) {
  console.error("This is the main checkout: it already uses its own ./data.");
  process.exit(1);
}
if (!existsSync(path.join(source, "system", "system.sqlite"))) {
  console.error(`No data found at ${source}.`);
  process.exit(1);
}
if (existsSync(target)) {
  if (!force) {
    console.error(`${target} already exists. Re-run with --force to replace it.`);
    process.exit(1);
  }
  rmSync(target, { recursive: true, force: true });
}

async function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (name === ".scratch" || name.endsWith("-wal") || name.endsWith("-shm")) continue;
    const fromPath = path.join(from, name);
    const toPath = path.join(to, name);
    if (statSync(fromPath).isDirectory()) await copyTree(fromPath, toPath);
    else if (name.endsWith(".sqlite")) {
      const sqlite = new Database(fromPath, { readonly: true, fileMustExist: true });
      try {
        await sqlite.backup(toPath);
      } finally {
        sqlite.close();
      }
    } else cpSync(fromPath, toPath);
  }
}

await copyTree(source, target);

const envPath = path.resolve(".env");
const line = "ERP_DATA_DIR=./data";
if (existsSync(envPath)) {
  const env = readFileSync(envPath, "utf8");
  const next = /^ERP_DATA_DIR=.*$/m.test(env) ? env.replace(/^ERP_DATA_DIR=.*$/m, line) : `${env.trimEnd()}\n${line}\n`;
  writeFileSync(envPath, next);
} else {
  writeFileSync(envPath, `${line}\n`);
}

console.log(`Copied ${source} → ${target}; .env now has ${line}.`);
