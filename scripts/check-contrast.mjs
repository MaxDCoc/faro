// WCAG 2.x colour contrast check for the status page and the admin.
//
//   npm run check:contrast
//
// The colour tokens are read from apps/web/src/styles.css, and the pairs below are the ones the stylesheet really
// uses: text on its background, status colours on their tinted pills, form borders, the focus ring and the uptime bars.
// Change a colour without re-checking it and this script, which also runs in CI, fails.
//
// color-mix(in srgb, A p%, B) in CSS interpolates the gamma-encoded sRGB channels, which is what mix() does below.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const css = readFileSync(fileURLToPath(new URL('../apps/web/src/styles.css', import.meta.url)), 'utf8');

function readTokens(pattern) {
  const block = css.match(pattern)?.[1];
  if (!block) throw new Error(`styles.css: block not found: ${pattern}`);
  const found = [...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)];
  return Object.fromEntries(found.map(([, name, value]) => [name, value]));
}

const themes = {
  light: readTokens(/:root\s*\{([^}]*)\}/),
  dark: readTokens(/:root\[data-theme='dark'\]\s*\{([^}]*)\}/),
};

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const linear = (c) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};
const mix = (a, b, shareOfA) => a.map((v, i) => v * shareOfA + b[i] * (1 - shareOfA));

const NEEDED = ['bg', 'surface', 'ink', 'ink-2', 'muted', 'line', 'up', 'warn', 'down'];

let checked = 0;
let failures = 0;

for (const [name, tokens] of Object.entries(themes)) {
  const missing = NEEDED.filter((token) => !tokens[token]);
  if (missing.length > 0) throw new Error(`styles.css: ${name} theme is missing ${missing.join(', ')}`);

  const c = Object.fromEntries(Object.entries(tokens).map(([key, value]) => [key, hex(value)]));
  const rows = [];
  const check = (pair, foreground, background, need = 4.5) => {
    const value = ratio(foreground, background);
    rows.push({ pair, ratio: Number(value.toFixed(2)), need, result: value >= need ? 'ok' : 'FAIL' });
    checked += 1;
    if (value < need) failures += 1;
  };

  // Text needs 4.5:1.
  check('ink on bg', c.ink, c.bg);
  check('ink on surface', c.ink, c.surface);
  check('ink-2 on bg (hero text)', c['ink-2'], c.bg);
  check('ink-2 on surface', c['ink-2'], c.surface);
  check('muted on bg (hero meta, footer, live)', c.muted, c.bg);
  check('muted on surface (foot, kind, table head)', c.muted, c.surface);
  check('ink-2 on notice box', c['ink-2'], mix(c.surface, c.bg, 0.7));
  for (const status of ['up', 'warn', 'down']) {
    check(`${status} text on surface (state line, buttons)`, c[status], c.surface);
    check(`${status} pill text on its 9% tint`, c[status], mix(c[status], c.surface, 0.09));
  }
  check('muted pill (Pending) on its 9% tint', c.muted, mix(c.muted, c.surface, 0.09));
  const openIncident = mix(c.down, c.surface, 0.06);
  check('ink on open-incident box', c.ink, openIncident);
  check('muted on open-incident box', c.muted, openIncident);
  check('ink-2 on cause chip (surface)', c['ink-2'], mix(c.ink, c.surface, 0.07));
  check('ink-2 on cause chip (open incident)', c['ink-2'], mix(c.ink, openIncident, 0.07));
  check('bg on ink (tooltip, primary button, skip link)', c.bg, c.ink);

  // Non-text parts that identify a control or carry meaning need 3:1 (WCAG 1.4.11).
  // Buttons are identified by their text or icon, so their borders are decorative and not checked.
  check('focus ring (ink) on bg', c.ink, c.bg, 3);
  for (const status of ['up', 'warn', 'down']) check(`uptime bar ${status} on surface`, c[status], c.surface, 3);
  const inputBorder = mix(c.muted, c.line, 0.8);
  check('input border on bg', inputBorder, c.bg, 3);
  check('input border on surface', inputBorder, c.surface, 3);

  console.log(`\n${name} theme`);
  console.table(rows);
}

console.log(`\n${checked} pairs checked in ${Object.keys(themes).length} themes, ${failures} below the WCAG minimum.`);
process.exitCode = failures > 0 ? 1 : 0;
