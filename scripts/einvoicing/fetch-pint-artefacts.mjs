#!/usr/bin/env node
// Downloads the official OpenPeppol PINT AE validation artefacts, verifies them
// against pinned hashes, and compiles them to Saxon-JS SEF files.
//
//   node scripts/einvoicing/fetch-pint-artefacts.mjs [path/to/resources.zip]
//
// The artefacts are not committed: OpenPeppol's terms restrict redistribution
// and no licence file ships with them (see docs/EINVOICING_PLAN.md, research).
// Output goes to src/modules/einvoicing/pint-ae/v1.0.4/artefacts/ (gitignored),
// or to $ERP_PINT_ARTEFACTS_DIR/v1.0.4 when that is set (the Docker image build
// uses /app/pint-artefacts; the app reads the same variable at runtime).

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SPEC = {
  version: "1.0.4",
  url: "https://docs.peppol.eu/poac/ae/pint-ae/resources.zip",
  zipSha256: "1e8b0bd595c672ac9d6fc886ddd0eb8027cb39a1d26bebdcb1ada37b7eee491f",
  stylesheets: {
    "pint-ubl": { file: "trn-invoice/schematron/PINT-UBL-validation-preprocessed.xslt", sha256: "b6557c207f1cccaebf32b67ae0d50b309192751b58ddd22fa5af90c6d45f7d16" },
    "pint-ae": { file: "trn-invoice/schematron/PINT-jurisdiction-aligned-rules.xslt", sha256: "da931f161362fe26bb9f5a1e519cd44758e5cba977584800b806c09bcf1b807b" },
  },
};

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const outDir = process.env.ERP_PINT_ARTEFACTS_DIR
  ? path.resolve(process.env.ERP_PINT_ARTEFACTS_DIR, `v${SPEC.version}`)
  : path.resolve(`src/modules/einvoicing/pint-ae/v${SPEC.version}/artefacts`);
const work = mkdtempSync(path.join(tmpdir(), "pint-artefacts-"));

try {
  let zipPath = process.argv[2];
  if (!zipPath) {
    zipPath = path.join(work, "resources.zip");
    const response = await fetch(SPEC.url);
    if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`);
    writeFileSync(zipPath, Buffer.from(await response.arrayBuffer()));
  }
  const zipHash = sha256(readFileSync(zipPath));
  if (zipHash !== SPEC.zipSha256) {
    throw new Error(`resources.zip hash ${zipHash} does not match the pinned ${SPEC.version} hash ${SPEC.zipSha256}. A new release needs its own folder and registry entry.`);
  }
  const unpacked = path.join(work, "x");
  execFileSync("unzip", ["-qo", path.resolve(zipPath), "-d", unpacked]);
  mkdirSync(outDir, { recursive: true });
  const xslt3 = path.resolve("node_modules/.bin/xslt3");
  if (!existsSync(xslt3)) throw new Error("xslt3 is not installed (npm install).");
  const manifest = { specVersion: SPEC.version, resourcesZipSha256: zipHash, compiledWith: "xslt3 2.7.0 -nogo -relocate:on", files: {} };
  for (const [name, { file, sha256: expected }] of Object.entries(SPEC.stylesheets)) {
    const source = path.join(unpacked, file);
    const actual = sha256(readFileSync(source));
    if (actual !== expected) throw new Error(`${file} hash ${actual} does not match ${expected}.`);
    const xsltCopy = path.join(outDir, `${name}.xslt`);
    copyFileSync(source, xsltCopy);
    const sef = path.join(outDir, `${name}.sef.json`);
    execFileSync(xslt3, [`-xsl:${xsltCopy}`, `-export:${sef}`, "-nogo", "-relocate:on"], { stdio: "inherit" });
    manifest.files[name] = { source: file, sha256: actual, sef: path.basename(sef), sefSha256: sha256(readFileSync(sef)) };
  }
  writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`PINT AE ${SPEC.version} validation artefacts ready in ${path.relative(process.cwd(), outDir)}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
