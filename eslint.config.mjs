import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

// Building these costs far more than using them; done once per row it made whole
// pages slow (docs/ARCHITECTURE.md, "Keeping it fast").
const slowPatterns = [
  {
    selector: "CallExpression[callee.property.name='localeCompare'][arguments.length>1]",
    message: "localeCompare with options builds a sorter on every call. Use compareNames or compareNamesNumeric from \"@/lib/compare-text\"."
  },
  {
    selector: ":function NewExpression[callee.object.name='Intl']",
    message: "Don't build an Intl formatter inside a function. Use formatDate, formatMoney or formatQuantityMicros, or make one at the top of the module."
  }
];

export default defineConfig([
  ...nextVitals,
  ...nextTypescript,
  globalIgnores([".next/**", ".next-*/**", ".ops/**", ".test-build/**", "release-files/**", "scratch/**", ".claude/**", "test-results/**", "playwright-report/**", "node_modules/**", "data/**", "scripts/**", "**/*.cjs", "*.js"]),
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/ban-ts-comment": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off"
    }
  },
  {
    // App links preload their page on hover; see src/components/ui/link.tsx.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/components/ui/link.tsx"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [
          { name: "next/link", message: "Import Link from \"@/components/ui/link\" so the page preloads on hover." },
          { name: "sonner", importNames: ["toast"], message: "Import toast from \"@/lib/toast\" (per-type durations and de-duplication)." }
        ]
      }]
    }
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    // These two keep the formatters they make.
    ignores: ["src/core/format.ts", "src/modules/inventory/inventory-format.ts"],
    rules: { "no-restricted-syntax": ["error", ...slowPatterns] }
  },
  {
    // One dropdown look: Select / FormSelect (docs/DESIGN_SYSTEM.md, "Dropdowns").
    files: ["src/**/*.tsx"],
    ignores: ["src/components/ui/**"],
    rules: {
      "no-restricted-syntax": ["error", ...slowPatterns, {
        selector: "JSXOpeningElement[name.name='select']",
        message: "Use Select or FormSelect from \"@/components/ui/select\" (docs/DESIGN_SYSTEM.md, Dropdowns)."
      }]
    }
  }
]);
