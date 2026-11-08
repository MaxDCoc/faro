// Bundles one Node app (entry -> a single ESM file).
//   - Workspace packages (@faro/*) are inlined, because they ship as TypeScript source.
//   - Third-party dependencies stay external; the Docker image installs them with
//     `npm ci --omit=dev`, so the runtime image never contains devDependencies.
//
// Usage (from an app folder): node ../../scripts/build-node.mjs src/main.ts dist/main.js
import { build } from 'esbuild';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [entry, outfile] = process.argv.slice(2);
if (!entry || !outfile) {
  console.error('usage: build-node.mjs <entry.ts> <outfile.js>');
  process.exit(1);
}

const repoRoot = resolve(import.meta.dirname, '..');
const external = new Set();

function collectDeps(pkgJsonPath) {
  if (!existsSync(pkgJsonPath)) return;
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    if (!name.startsWith('@faro/')) external.add(name);
  }
}

collectDeps(resolve('package.json'));
for (const dir of readdirSync(join(repoRoot, 'packages'))) {
  collectDeps(join(repoRoot, 'packages', dir, 'package.json'));
}

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  external: [...external].flatMap((name) => [name, `${name}/*`]),
  logLevel: 'info',
});
