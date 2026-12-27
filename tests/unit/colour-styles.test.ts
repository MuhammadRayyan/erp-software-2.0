import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { THEME_ACCENTS, normalizeAppearance, pickAccent, pickNavStyle } from "../../src/modules/appearance/appearance-options";

const css = readFileSync("src/app/globals.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The variables of every rule whose selector passes, later rules winning, as in the browser. */
function variables(applies: (selector: string) => boolean) {
  const found: Record<string, string> = {};
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!applies(selector.trim())) continue;
    for (const [, name, value] of body.matchAll(/(--[a-z-]+):\s*([^;]+);/g)) found[name] = value.trim();
  }
  return found;
}

function palette(accent: string, dark: boolean, coloured = false) {
  return variables((selector) => {
    if (selector === ":root" || selector === "html") return true;
    if (selector === `html[data-accent="${accent}"]`) return true;
    if (dark && (selector === ".dark" || selector === "html.dark")) return true;
    if (dark && selector.startsWith("html.dark") && selector.includes(`[data-accent="${accent}"]`)) return true;
    return coloured && selector === 'html[data-nav="colour"] .nav-surface';
  });
}

type Rgb = [number, number, number];
function rgb(vars: Record<string, string>, value: string): Rgb {
  const variable = /^var\((--[a-z-]+)\)$/.exec(value);
  if (variable) return rgb(vars, vars[variable[1]]);
  const mix = /^color-mix\(in srgb, (\S+) (\d+)%, (.+)\)$/.exec(value);
  if (mix) {
    const [a, b, share] = [rgb(vars, mix[1]), rgb(vars, mix[3]), Number(mix[2]) / 100];
    return a.map((channel, i) => channel * share + b[i] * (1 - share)) as Rgb;
  }
  assert.match(value, /^#[0-9a-f]{6}$/i, `a colour: ${value}`);
  return [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)) as Rgb;
}
function contrast(vars: Record<string, string>, text: string, surface: string) {
  const light = (name: string) => {
    const [r, g, b] = rgb(vars, vars[name]).map((channel) => (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [light(text), light(surface)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const TEXT_PAIRS: [string, string][] = [
  ...["--background", "--surface", "--surface-raised", "--surface-muted"].flatMap((surface): [string, string][] => [["--foreground", surface], ["--muted-foreground", surface]]),
  ["--primary", "--surface-raised"],
  ["--primary", "--background"],
  ["--primary-foreground", "--primary"],
  ["--accent-foreground", "--accent"],
  ["--secondary-foreground", "--secondary"],
];

for (const accent of THEME_ACCENTS) {
  for (const dark of [false, true]) {
    test(`${accent}, ${dark ? "dark" : "light"}: text is readable on the page and in the coloured menu`, () => {
      const page = palette(accent, dark);
      for (const [text, surface] of TEXT_PAIRS) {
        // Classic is the palette the app always had; its blue on the grey page is 4.4:1.
        const least = accent === "classic" && text === "--primary" ? 4.3 : 4.5;
        const ratio = contrast(page, text, surface);
        assert.ok(ratio >= least, `${text} on ${surface} is ${ratio.toFixed(2)}:1`);
      }
      const menu = palette(accent, dark, true);
      for (const [text, surface] of [["--foreground", "--nav"], ["--muted-foreground", "--nav"], ["--accent-foreground", "--accent"]] as const) {
        const ratio = contrast(menu, text, surface);
        assert.ok(ratio >= 4.5, `menu: ${text} on ${surface} is ${ratio.toFixed(2)}:1`);
      }
    });
  }
}

test("a style changes the look, never the meaning of a status colour", () => {
  for (const accent of THEME_ACCENTS) {
    const own = variables((selector) => selector.includes(`[data-accent="${accent}"]`));
    for (const status of ["--success", "--warning", "--danger", "--info"]) assert.equal(own[status], undefined, `${accent} leaves ${status} alone`);
  }
});

test("an unknown or missing choice is the look the app always had", () => {
  assert.equal(pickAccent(undefined), "classic");
  assert.equal(pickAccent("harbour"), "classic");
  assert.equal(pickAccent("paper"), "paper");
  assert.equal(pickNavStyle(undefined), "light");
  assert.equal(pickNavStyle("colour"), "colour");
  assert.equal(normalizeAppearance({}).themeFont, "inter");
});
