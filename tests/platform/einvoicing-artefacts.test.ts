import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pintArtefactsAvailable, pintArtefactsDir } from "../../src/modules/einvoicing/pint-ae/artefacts-path";

/**
 * The PINT AE artefact pipeline must fail loudly: a production image or a CI
 * run may never continue without the validator of the current release.
 * Nothing here downloads; the script is run offline against fake inputs.
 */
const SCRIPT = path.resolve("scripts/einvoicing/fetch-pint-artefacts.mjs");

function run(args: string[], artefactsDir: string) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    env: { ...process.env, ERP_PINT_ARTEFACTS_DIR: artefactsDir },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

test("a resources.zip that does not match the pinned 1.0.5 hash fails the run", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pint-fetch-"));
  const fake = path.join(dir, "resources.zip");
  writeFileSync(fake, "not the OpenPeppol zip");
  const pinned = run(["--version", "1.0.5", "--zip", fake], path.join(dir, "out"));
  assert.equal(pinned.status, 1, pinned.output);
  assert.match(pinned.output, /does not match the pinned 1\.0\.5 hash/);
  const unknown = run([fake], path.join(dir, "out"));
  assert.notEqual(unknown.status, 0, unknown.output);
  assert.match(unknown.output, /matches no pinned PINT AE release/);
  assert.notEqual(run(["--version", "9.9.9"], path.join(dir, "out")).status, 0, "unknown versions are refused");
  assert.notEqual(run(["--bogus"], path.join(dir, "out")).status, 0);
});

test("--check fails without the required release and only warns about the retired one", () => {
  const empty = mkdtempSync(path.join(tmpdir(), "pint-empty-"));
  const all = run(["--check"], empty);
  assert.equal(all.status, 1, all.output);
  assert.match(all.output, /ERROR: PINT AE 1\.0\.5/);
  assert.match(all.output, /WARNING: optional PINT AE 1\.0\.4/);
  const retiredOnly = run(["--check", "--version", "1.0.4"], empty);
  assert.equal(retiredOnly.status, 1, "an explicitly requested version is required");
});

test("--check detects artefacts that were changed after they were compiled", { skip: !pintArtefactsAvailable("1.0.5") && "PINT AE 1.0.5 artefacts not fetched" }, () => {
  const copy = mkdtempSync(path.join(tmpdir(), "pint-copy-"));
  cpSync(pintArtefactsDir("1.0.5"), path.join(copy, "v1.0.5"), { recursive: true });
  assert.equal(run(["--check", "--version", "1.0.5"], copy).status, 0);
  const sef = path.join(copy, "v1.0.5", "pint-ae.sef.json");
  writeFileSync(sef, readFileSync(sef, "utf8").replace("ibr-177-ae", "ibr-177-xx"));
  const tampered = run(["--check", "--version", "1.0.5"], copy);
  assert.equal(tampered.status, 1);
  assert.match(tampered.output, /changed after compilation/);
});

test("the image build and CI fail instead of warning when the artefacts are missing", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");
  const fetchStep = dockerfile.slice(dockerfile.indexOf("RUN mkdir -p /app/pint-artefacts"), dockerfile.indexOf("FROM deps AS builder"));
  assert.match(fetchStep, /fetch-pint-artefacts\.mjs/);
  assert.match(fetchStep, /--check --version 1\.0\.5/);
  assert.doesNotMatch(fetchStep, /\|\|/, "no fallback that lets the build continue");
  // The build itself refuses to run without them, wherever it runs (image, CI, direct deploy).
  assert.match(readFileSync("scripts/build-release.sh", "utf8"), /^node scripts\/einvoicing\/fetch-pint-artefacts\.mjs --check --version 1\.0\.5$/m);
  const action = readFileSync(".github/actions/setup-pint/action.yml", "utf8");
  const ciStep = action.split("\n").findLast((line) => line.includes("fetch-pint-artefacts.mjs"))!;
  assert.match(ciStep, /--check --version 1\.0\.5/);
  assert.doesNotMatch(ciStep, /\|\||::warning/);
});
