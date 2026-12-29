// Builds both extensions into installers/. Run: npm ci && npm run build
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

const targets = { icloud: 'My-iCloud', infomaniak: 'My-Infomaniak-Mail' };
rmSync('build', { recursive: true, force: true });
mkdirSync('installers', { recursive: true });

// The installers contain other people's open-source code, so their licenses go in too.
function licenses(inputs) {
  const dirs = new Set(inputs.map((p) => p.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean));
  return [...dirs].sort().map((dir) => {
    const p = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
    const text = file ? readFileSync(`${dir}/${file}`, 'utf8').trim() : 'No license file in the package.';
    return `${p.name} ${p.version}\nLicense: ${p.license}\nSource: https://www.npmjs.com/package/${p.name}/v/${p.version}\n\n${text}`;
  }).join(`\n\n${'-'.repeat(70)}\n\n`) + '\n';
}

for (const [provider, name] of Object.entries(targets)) {
  const out = `build/${provider}`;
  const { metafile } = await build({
    entryPoints: ['src/index.js'], bundle: true, platform: 'node', target: 'node18', format: 'esm',
    outfile: `${out}/server/index.mjs`, metafile: true, logLevel: 'warning',
    define: { __PROVIDER__: JSON.stringify(provider) },
    banner: { js: "import{createRequire as __cr}from'module';const require=__cr(import.meta.url);" },
  });
  copyFileSync(`manifest-${provider}.json`, `${out}/manifest.json`);
  copyFileSync('LICENSE', `${out}/LICENSE`);
  writeFileSync(`${out}/THIRD-PARTY-LICENSES.txt`, licenses(Object.keys(metafile.inputs)));
  execFileSync('npx', ['mcpb', 'pack', out, `installers/${name}.mcpb`], { stdio: 'inherit' });
}
