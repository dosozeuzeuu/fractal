// Builds apps/lethe/public/deploy-hyperevm.html: one self-contained page (no external scripts) that
// deploys the Lethe Black Pool and the perps factory to HyperEVM. Run after
// `FOUNDRY_PROFILE=hyperevm forge build` in contracts/ (HyperEVM runs Cancun).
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

const v = out('HonkVerifier.sol', 'HonkVerifier');
if (v.metadata.settings.evmVersion !== 'cancun') throw new Error('HonkVerifier was not built for Cancun');
const links = v.bytecode.linkReferences['src/verifier/HonkVerifier.sol'];
const offsets = (lib) => {
  const refs = links?.[lib];
  if (!refs?.length) throw new Error(`no link references for ${lib}`);
  return refs.map((r) => {
    if (r.length !== 20) throw new Error('unexpected link length');
    return r.start;
  });
};
if (Object.keys(links).sort().join() !== 'RelationsLib,ZKTranscriptLib') throw new Error('verifier links changed');
// Every placeholder in the verifier bytecode must be covered by the offsets we patch.
const placeholders = (v.bytecode.object.match(/__\$[0-9a-f]{34}\$__/g) ?? []).length;
if (placeholders !== offsets('RelationsLib').length + offsets('ZKTranscriptLib').length) throw new Error('placeholder count mismatch');

const commit = execSync('git rev-parse --short HEAD', { cwd: here('.') }).toString().trim();
const art = {
  zkTranscriptLib: bytecode('HonkVerifier.sol', 'ZKTranscriptLib'),
  relationsLib: bytecode('HonkVerifier.sol', 'RelationsLib'),
  verifier: v.bytecode.object,
  verifierLinks: { zkTranscriptLib: offsets('ZKTranscriptLib'), relationsLib: offsets('RelationsLib') },
  poseidon2: bytecode('Poseidon2Yul.sol', 'Poseidon2Yul_BN254'),
  sponge: bytecode('Poseidon2Sponge.sol', 'Poseidon2Sponge'),
  feeCollector: bytecode('FeeCollector.sol', 'FeeCollector'),
  vault: bytecode('PrivateVault.sol', 'PrivateVault'),
  proxy: bytecode('ERC1967Proxy.sol', 'ERC1967Proxy'),
  perpFactory: bytecode('LethePerpFactory.sol', 'LethePerpFactory'),
  commit,
};

const result = await build({
  entryPoints: [here('main.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  write: false,
  define: { __ART__: JSON.stringify(art) },
  legalComments: 'none',
});
const js = result.outputFiles[0].text;
if (js.includes('</script')) throw new Error('bundle contains a closing script tag');
const page = readFileSync(here('page.html'), 'utf8').replace('/*__SCRIPT__*/', () => js);
writeFileSync(here('../../public/deploy-hyperevm.html'), page);
console.log(`deploy-hyperevm.html written (${(page.length / 1024).toFixed(0)} KB) from commit ${commit}`);
