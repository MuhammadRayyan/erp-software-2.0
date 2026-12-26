// Compiles every unit, accounting, platform and integration test into
// .test-build, with the app code they share compiled once (about 2 seconds).
// Loading TypeScript module by module cost each of the ~200 test processes
// several seconds. One file can still be run without this step:
//   node --import tsx --import ./scripts/server-only-node.mjs --import ./scripts/test-isolation.mjs --test <file>
import { build } from "esbuild";
import { globSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const TEST_BUILD = ".test-build";
export const testFiles = () => globSync("tests/{unit,accounting,platform,integration}/**/*.test.ts").sort();
export const compiledName = (file) => path.join(TEST_BUILD, file.replace(/\.ts$/, ".mjs"));

// `server-only` throws outside Next.js unless it is resolved to its empty module (see server-only-node.mjs).
const serverOnlyEmpty = path.join(path.dirname(createRequire(import.meta.url).resolve("server-only")), "empty.js");

const plugin = {
  name: "erp-tests",
  setup(context) {
    context.onResolve({ filter: /^server-only$/ }, () => ({ path: serverOnlyEmpty }));
    // Node needs the extension for Next.js's own entry points ("next/headers" is headers.js).
    context.onResolve({ filter: /^next\/./ }, (args) => ({ path: args.path.endsWith(".js") ? args.path : `${args.path}.js`, external: true }));
    // Files that look for something beside themselves keep their own address.
    context.onLoad({ filter: /\.(ts|tsx|mjs)$/ }, (args) => {
      if (args.path.includes("node_modules")) return undefined;
      const source = readFileSync(args.path, "utf8");
      if (!source.includes("import.meta.")) return undefined;
      const contents = source
        .replaceAll("import.meta.url", JSON.stringify(pathToFileURL(args.path).href))
        .replaceAll("import.meta.dirname", JSON.stringify(path.dirname(args.path)))
        .replaceAll("import.meta.filename", JSON.stringify(args.path));
      return { contents, loader: { ".tsx": "tsx", ".ts": "ts", ".mjs": "js" }[path.extname(args.path)] };
    });
  },
};

export async function buildTests() {
  const started = Date.now();
  rmSync(TEST_BUILD, { recursive: true, force: true });
  const files = testFiles();
  await build({
    entryPoints: files, outdir: TEST_BUILD, outbase: ".", outExtension: { ".js": ".mjs" },
    bundle: true, splitting: true, format: "esm", platform: "node", target: "node24", jsx: "automatic",
    tsconfig: "tsconfig.json", logLevel: "warning", plugins: [plugin],
    // Native code, browsers, and packages that must stay one copy in the process.
    external: ["better-sqlite3", "puppeteer-core", "playwright-core", "@playwright/test", "saxon-js", "esbuild", "typescript", "eslint", "tsx", "jszip", "next", "react", "react-dom", "react/*", "react-dom/*", "@sentry/*"],
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(process.cwd() + "/package.json");' },
  });
  console.log(`[build-tests] ${files.length} test files in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

if (process.argv[1] === import.meta.filename) await buildTests();
