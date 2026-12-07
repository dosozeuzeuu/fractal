// Packs dist/ into the zip the Chrome Web Store dashboard takes (manifest.json at the zip's root).
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, mkdirSync } from 'node:fs';

const root = new URL('../', import.meta.url).pathname;
const { version } = JSON.parse(readFileSync(root + 'dist/manifest.json', 'utf8'));
const out = `${root}release/lethe-wallet-${version}.zip`;
mkdirSync(root + 'release', { recursive: true });
rmSync(out, { force: true });
execFileSync('zip', ['-r', '-X', '-q', out, '.'], { cwd: root + 'dist', stdio: 'inherit' });
console.log('wrote', out);
