#!/usr/bin/env node
// Downloads the official OpenPeppol PINT AE validation artefacts, verifies them
// against pinned hashes, and compiles them to Saxon-JS SEF files.
//
//   node scripts/einvoicing/fetch-pint-artefacts.mjs                      all versions
//   node scripts/einvoicing/fetch-pint-artefacts.mjs --version 1.0.5      one version
//   node scripts/einvoicing/fetch-pint-artefacts.mjs --version 1.0.5 --zip path/to/resources.zip   offline
//   node scripts/einvoicing/fetch-pint-artefacts.mjs --check              verify what is installed, download nothing
//
// The artefacts are not committed: OpenPeppol's terms restrict redistribution
// and no licence file ships with them (see docs/EINVOICING_PLAN.md, research).
// Output goes to src/modules/einvoicing/pint-ae/v<version>/artefacts/
// (gitignored), or to $ERP_PINT_ARTEFACTS_DIR/v<version> when that is set (the
// Docker image build uses /app/pint-artefacts; the app reads the same variable
// at runtime).
//
// Exit status: non-zero when a REQUIRED version (the one new documents are
// generated with) cannot be fetched, fails its hash, or does not compile. The
// Docker build and CI rely on that: an image must never ship without the
// validator. Optional versions (kept only to re-check documents built before an
// upgrade) only warn.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Pinned releases. A new release is a new entry (with its own versioned URL and
 * hashes) plus a `pint-ae/v<version>/` generator and a registry entry.
 */
const SPECS = {
  "1.0.5": {
    // Versioned URL: the unversioned resources.zip moves with each release.
    url: "https://docs.peppol.eu/poac/ae/v1.0.5/pint-ae/resources.zip",
    zipSha256: "93197ec3f64e644a71ca0753e830a99f859054797d149556970e1e1c1741fbb9",
    required: true,
    stylesheets: {
      "pint-ubl": { file: "trn-invoice/schematron/PINT-UBL-validation-preprocessed.xslt", sha256: "722c1bb77c3413b5d070fc75f4ffdcd4fe1bd6ba358e6f0200f0bf71a9f8205b" },
      "pint-ae": { file: "trn-invoice/schematron/PINT-jurisdiction-aligned-rules.xslt", sha256: "37b51782314fe0d87dae0d37f079ca3e4b474189db6ab4e4072bc2578363e372" },
    },
  },
  "1.0.4": {
    // 1.0.4 has no versioned URL (…/v1.0.4/… is 404); the unversioned zip still
    // served 1.0.4 on 2026-12-10 and will stop matching once OpenPeppol moves it.
    url: "https://docs.peppol.eu/poac/ae/pint-ae/resources.zip",
    zipSha256: "1e8b0bd595c672ac9d6fc886ddd0eb8027cb39a1d26bebdcb1ada37b7eee491f",
    required: false,
    stylesheets: {
      "pint-ubl": { file: "trn-invoice/schematron/PINT-UBL-validation-preprocessed.xslt", sha256: "b6557c207f1cccaebf32b67ae0d50b309192751b58ddd22fa5af90c6d45f7d16" },
      "pint-ae": { file: "trn-invoice/schematron/PINT-jurisdiction-aligned-rules.xslt", sha256: "da931f161362fe26bb9f5a1e519cd44758e5cba977584800b806c09bcf1b807b" },
    },
  },
};

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

function parseArgs(argv) {
  const args = { version: null, zip: null, check: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--version") args.version = argv[++i];
    else if (arg === "--zip") args.zip = argv[++i];
    else if (arg === "--check") args.check = true;
    else if (!arg.startsWith("--") && !args.zip) args.zip = arg; // legacy: a bare zip path
    else throw new Error(`Unknown argument ${arg}`);
  }
  if (args.version && !SPECS[args.version]) throw new Error(`No pinned PINT AE ${args.version}. Known: ${Object.keys(SPECS).join(", ")}.`);
  if (args.zip && !args.version) {
    // A bare zip path: work out its version from the pinned hashes.
    const hash = sha256(readFileSync(args.zip));
    args.version = Object.entries(SPECS).find(([, spec]) => spec.zipSha256 === hash)?.[0] ?? null;
    if (!args.version) throw new Error(`${args.zip} (sha256 ${hash}) matches no pinned PINT AE release.`);
  }
  return args;
}

function outDirFor(version) {
  return process.env.ERP_PINT_ARTEFACTS_DIR
    ? path.resolve(process.env.ERP_PINT_ARTEFACTS_DIR, `v${version}`)
    : path.resolve(`src/modules/einvoicing/pint-ae/v${version}/artefacts`);
}

/** Checks an installed version against the pinned hashes (no download). */
function checkInstalled(version) {
  const spec = SPECS[version];
  const dir = outDirFor(version);
  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`PINT AE ${version}: no artefacts in ${dir}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.specVersion !== version || manifest.resourcesZipSha256 !== spec.zipSha256) {
    throw new Error(`PINT AE ${version}: manifest in ${dir} does not match the pinned release.`);
  }
  for (const [name, { sha256: expected }] of Object.entries(spec.stylesheets)) {
    const entry = manifest.files?.[name];
    const xslt = path.join(dir, `${name}.xslt`);
    const sef = path.join(dir, `${name}.sef.json`);
    if (!entry || !existsSync(xslt) || !existsSync(sef)) throw new Error(`PINT AE ${version}: ${name} is missing.`);
    if (sha256(readFileSync(xslt)) !== expected) throw new Error(`PINT AE ${version}: ${name}.xslt does not match the pinned hash.`);
    if (sha256(readFileSync(sef)) !== entry.sefSha256) throw new Error(`PINT AE ${version}: ${name}.sef.json was changed after compilation.`);
  }
}

async function install(version, zipArg) {
  const spec = SPECS[version];
  const outDir = outDirFor(version);
  const work = mkdtempSync(path.join(tmpdir(), "pint-artefacts-"));
  try {
    let zipPath = zipArg;
    if (!zipPath) {
      zipPath = path.join(work, "resources.zip");
      const response = await fetch(spec.url, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`Download of ${spec.url} failed: ${response.status} ${response.statusText}`);
      writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
    }
    const zipHash = sha256(readFileSync(zipPath));
    if (zipHash !== spec.zipSha256) {
      throw new Error(`resources.zip hash ${zipHash} does not match the pinned ${version} hash ${spec.zipSha256}. A new release needs its own entry and pint-ae/vX.Y.Z folder.`);
    }
    const unpacked = path.join(work, "x");
    execFileSync("unzip", ["-qo", path.resolve(zipPath), "-d", unpacked]);
    mkdirSync(outDir, { recursive: true });
    const xslt3 = path.resolve("node_modules/.bin/xslt3");
    if (!existsSync(xslt3)) throw new Error("xslt3 is not installed (npm install).");
    const manifest = { specVersion: version, resourcesZipSha256: zipHash, sourceUrl: spec.url, compiledWith: "xslt3 2.7.0 -nogo -relocate:on", files: {} };
    for (const [name, { file, sha256: expected }] of Object.entries(spec.stylesheets)) {
      const source = path.join(unpacked, file);
      const actual = sha256(readFileSync(source));
      if (actual !== expected) throw new Error(`${file} hash ${actual} does not match ${expected}.`);
      const xsltCopy = path.join(outDir, `${name}.xslt`);
      copyFileSync(source, xsltCopy);
      const sef = path.join(outDir, `${name}.sef.json`);
      execFileSync(xslt3, [`-xsl:${xsltCopy}`, `-export:${sef}`, "-nogo", "-relocate:on"], { stdio: "inherit" });
      manifest.files[name] = { source: file, sha256: actual, sef: path.basename(sef), sefSha256: sha256(readFileSync(sef)) };
    }
    // The manifest is written last: its presence means the folder is complete.
    writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    checkInstalled(version);
    console.log(`PINT AE ${version} validation artefacts ready in ${path.relative(process.cwd(), outDir) || outDir}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const args = parseArgs(process.argv.slice(2));
const versions = args.version ? [args.version] : Object.keys(SPECS);
let failed = false;
for (const version of versions) {
  const { required } = SPECS[version];
  try {
    if (args.check) {
      checkInstalled(version);
      console.log(`PINT AE ${version}: installed and matches the pinned hashes.`);
    } else {
      await install(version, args.version ? args.zip : null);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // An explicitly requested version is always required.
    if (required || args.version) {
      console.error(`ERROR: PINT AE ${version} validation artefacts: ${message}`);
      failed = true;
    } else {
      console.warn(`WARNING: optional PINT AE ${version} validation artefacts not installed: ${message}`);
    }
  }
}
if (failed) process.exit(1);
