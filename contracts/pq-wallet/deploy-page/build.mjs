// Builds apps/lethe/public/deploy-vault.html: a one-file page that deploys Lethe Vault to Elysium from a
// browser wallet. Run after `forge build` in contracts/pq-wallet.
import { readFileSync, writeFileSync } from 'fs';
import { keccak256 } from 'viem';

const here = (p) => new URL(p, import.meta.url);
const art = (f, n) => JSON.parse(readFileSync(here(`../out/${f}/${n}.json`), 'utf8'));
const helper = '0x' + readFileSync(here('../helpers/f1600_170.hex'), 'utf8').trim();
const helperHash = keccak256(helper);
const verifierSrc = readFileSync(here('../src/mldsa/MLDSA44Verifier.sol'), 'utf8');
if (!verifierSrc.toLowerCase().includes(helperHash.slice(2).toLowerCase())) throw new Error('helper hash does not match the verifier');
const verifier = art('MLDSA44Verifier.sol', 'MLDSA44Verifier').bytecode.object;
const factory = art('LetheWalletFactory.sol', 'LetheWalletFactory').bytecode.object;
for (const [n, b] of [['verifier', verifier], ['factory', factory]]) if (!/^0x[0-9a-f]+$/i.test(b)) throw new Error(`${n} bytecode missing or unlinked`);
const page = readFileSync(here('page.html'), 'utf8')
  .replace('__HELPER__', helper).replace('__HELPER_HASH__', helperHash)
  .replace('__VERIFIER__', verifier).replace('__FACTORY__', factory);
writeFileSync(here('../../../apps/lethe/public/deploy-vault.html'), page);
console.log(`deploy-vault.html written (${(page.length / 1024).toFixed(0)} KB), helper ${helperHash}`);
