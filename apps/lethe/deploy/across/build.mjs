// Builds apps/lethe/public/deploy-across.html (self-contained) for the private USDC bridge over Across.
// Run after `FOUNDRY_PROFILE=hyperevm forge build` in contracts/ (HyperEVM runs Cancun).
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { build } from 'esbuild';

const here = (p) => new URL(p, import.meta.url).pathname;
const out = (f, n) => JSON.parse(readFileSync(here(`../../../../contracts/out/${f}/${n}.json`), 'utf8'));
function bytecode(f, n) {
  const a = out(f, n);
  if (a.metadata.settings.evmVersion !== 'cancun') throw new Error(`${n} was not built for Cancun: run FOUNDRY_PROFILE=hyperevm forge build`);
  const b = a.bytecode.object;
  if (!/^0x[0-9a-f]+$/i.test(b)) throw new Error(`${n} bytecode missing or unlinked`);
  return b;
}
const art = {
  handler: bytecode('AcrossTokenDepositHandler.sol', 'AcrossTokenDepositHandler'),
  factory: bytecode('AcrossExitForwarder.sol', 'AcrossExitForwarderFactory'),
  commit: execSync('git rev-parse --short HEAD', { cwd: here('.') }).toString().trim(),
};
const result = await build({ entryPoints: [here('main.ts')], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, write: false, define: { __ART__: JSON.stringify(art) }, legalComments: 'none' });
const js = result.outputFiles[0].text;
if (js.includes('</script')) throw new Error('bundle contains a closing script tag');
const page = readFileSync(here('page.html'), 'utf8').replace('/*__SCRIPT__*/', () => js);
writeFileSync(here('../../public/deploy-across.html'), page);
console.log(`deploy-across.html written (${(page.length / 1024).toFixed(0)} KB) from commit ${art.commit}`);
