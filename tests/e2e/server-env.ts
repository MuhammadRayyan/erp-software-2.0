import { chromium } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { browserServerTmpDir } from "./browser-data-dir";

/** Seeds the fixture into the server's data directory, then serves the production build. */
export const SERVER_COMMAND = (port: number) =>
  `node --import tsx --import ./scripts/server-only-node.mjs scripts/prepare-acceptance-fixture.ts && npm run start -- -p ${port}`;

/** The environment of a server for browser specs, on the disposable data in `root`. */
export function serverEnv(root: string, port: number): Record<string, string> {
  const baseURL = `http://localhost:${port}`;
  // Every trade document prints its PDF through Chromium (puppeteer-core ships no browser). Production
  // sets PUPPETEER_EXECUTABLE_PATH; here the server uses the Chromium Playwright installed for the specs.
  const pdfChromium = process.env.PUPPETEER_EXECUTABLE_PATH ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined);
  const defaultDistDir = existsSync(path.resolve(process.cwd(), ".next-validate")) ? ".next-validate" : ".next";
  return {
    NODE_ENV: "production",
    ERP_DATA_DIR: root,
    TMPDIR: browserServerTmpDir(root),
    ERP_BROWSER_META: path.join(root, "fixture.json"),
    NEXT_DIST_DIR: process.env.ERP_BROWSER_DIST_DIR ?? defaultDistDir,
    ERP_MIGRATION_MODE: "external",
    BETTER_AUTH_SECRET: randomBytes(48).toString("hex"),
    SETUP_KEY: randomBytes(48).toString("hex"),
    APP_DOMAIN: `localhost:${port}`,
    BETTER_AUTH_URL: baseURL,
    BETTER_AUTH_TRUSTED_ORIGINS: baseURL,
    SENTRY_DSN: "http://synthetic@127.0.0.1:9/1",
    ...(pdfChromium ? { PUPPETEER_EXECUTABLE_PATH: pdfChromium } : {}),
  };
}
