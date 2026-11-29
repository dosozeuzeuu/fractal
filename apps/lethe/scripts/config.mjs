// Writes public/config.json for Lethe from a deployment file.
//   node scripts/config.mjs local [bundlerUrl]
//   node scripts/config.mjs elysium [bundlerUrl]   (default bundler: this site's /api/bundler)
import { readFileSync, writeFileSync } from 'fs';
const ZERO = '0x0000000000000000000000000000000000000000';
const NETWORKS = {
  local: { chainId: 31337, name: 'Local chain', rpc: 'http://127.0.0.1:8545', explorer: '' },
  elysium: { chainId: 99901, name: 'Elysium', rpc: 'https://rpc.elysium.kinetiq.xyz', explorer: 'https://elysium.kinetiq.xyz/explorer' },
};
// Uniswap v3 on Elysium (checked on-chain): QuoterV2 and WHYPE, the pair every pool trades against.
const ELYSIUM_QUOTER = '0x204FAca1764B154221e35c0d20aBb3c525710498';
const ELYSIUM_WHYPE = '0xbA876237B0F021A6c6D852d6c26E107997cC5E81';

const [net = 'local', bundlerArg] = process.argv.slice(2);
const bundlerUrl = bundlerArg ?? (net === 'local' ? '' : '/api/bundler');
const n = NETWORKS[net];
if (!n) throw new Error(`unknown network ${net}`);
const d = JSON.parse(readFileSync(new URL(`../../../contracts/deployments/${n.chainId}.json`, import.meta.url)));
const tokens = [{ address: ZERO, symbol: 'HYPE', decimals: 18 }];
let swap;
if (net === 'local') {
  tokens.push({ address: d.tokenA, symbol: 'tUSD', decimals: 6 }, { address: d.tokenB, symbol: 'tGOLD', decimals: 18 });
  if (d.tokenC) tokens.push({ address: d.tokenC, symbol: 'tMEME', decimals: 18 });
  swap = { adapter: d.swapAdapter, kind: 'mock' };
} else {
  // Other tokens are listed by the vault on their first private buy (autoList); add one here only after
  // vault.setToken(token, true, threshold, cap) for it.
  swap = d.swapAdapter && d.swapAdapter !== ZERO && { adapter: d.swapAdapter, kind: 'uniswap-v3', feeTier: 3000, quoter: ELYSIUM_QUOTER, weth: ELYSIUM_WHYPE };
}
// No bridge on Elysium yet (Across does not serve it).
const config = {
  ...n, vault: d.vault, entryPoint: d.entryPoint, feeCollector: d.feeCollector, startBlock: String(d.startBlock),
  devVerifier: d.devVerifier, bundlerUrl, tokens, swap: swap || undefined, swapFeeBps: 30,
  autoList: true, dexscreener: net === 'elysium' ? 'elysium' : '',
};
writeFileSync(new URL('../public/config.json', import.meta.url), JSON.stringify(config, null, 2) + '\n');
console.log(`public/config.json → ${n.name}, vault ${d.vault}`);
