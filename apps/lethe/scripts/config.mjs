// Writes public/config.json for Lethe from a deployment file.
//   node scripts/config.mjs local [bundlerUrl]
//   node scripts/config.mjs elysium [bundlerUrl]   (default bundler: this site's /api/bundler)
//   node scripts/config.mjs hyperevm                (writes public/config-hyperevm.json)
import { existsSync, readFileSync, writeFileSync } from 'fs';
const ZERO = '0x0000000000000000000000000000000000000000';
const NETWORKS = {
  local: { chainId: 31337, name: 'Local chain', rpc: 'http://127.0.0.1:8545', explorer: '' },
  elysium: { chainId: 99901, name: 'Elysium', rpc: 'https://rpc.elysium.kinetiq.xyz', explorer: 'https://elysium.kinetiq.xyz/explorer' },
  // HyperEVM: HypurrScan's public RPC first (CORS open, no per-IP throttle seen), Hyperliquid's after it
  // (100 requests a minute per IP, shared with the user's wallet).
  hyperevm: { chainId: 999, name: 'HyperEVM', rpc: 'https://rpc.hypurrscan.io', rpcFallbacks: ['https://rpc.hyperliquid.xyz/evm'], explorer: 'https://hyperevmscan.io' },
};
// Elysium contracts, all checked on-chain (see the deploy page's build notes):
const ELYSIUM_WHYPE = '0xbA876237B0F021A6c6D852d6c26E107997cC5E81';
const ELYSIUM_QUOTER = '0x204FAca1764B154221e35c0d20aBb3c525710498'; // Uniswap v3 QuoterV2
const ELYSIUM_V4_QUOTER = '0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5'; // Uniswap v4 V4Quoter
const ELYSIUM_POOL_MANAGER = '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1'; // Uniswap v4 PoolManager
const ELYSIUM_RAMSES_QUOTER = '0xAdAe75447D112cfC401C952744de3E6d32456465'; // Ramses V3 QuoterV2
// Elysium's canonical bridge on HyperEVM: Inbox -> Bridge -> Rollup (chainId 99901), Outbox on the same Bridge.
const HYPEREVM = {
  parentChainId: 999, parentName: 'HyperEVM', parentRpc: 'https://rpc.hyperliquid.xyz/evm', parentExplorer: 'https://hyperevmscan.io',
  inbox: '0xce59f8B65ad41C9DAE4c07A0571a39824bD92cff', outbox: '0xeC6B106DfA14428FE5Eec2a4065a7be599f02728',
  rollup: '0x508C173dFe5F737B3493195Bf785d71fA76fD217',
};

const [net = 'local', bundlerArg] = process.argv.slice(2);
if (net === 'hyperevm') {
  // HyperEVM (chain 999): the Black Pool and the perps factory from contracts/deployments/999.json.
  // Private transactions use ~6M gas, above HyperEVM's 3M small blocks, so they go through this site's
  // relayer, whose address is in big-block mode.
  const d = JSON.parse(readFileSync(new URL('../../../contracts/deployments/999.json', import.meta.url)));
  const config = {
    ...NETWORKS.hyperevm, vault: d.vault, entryPoint: d.entryPoint, feeCollector: d.feeCollector, startBlock: String(d.startBlock),
    devVerifier: false, bundlerUrl: bundlerArg ?? '/api/bundler-hyperevm', bigBlocks: true, logsUrl: '/api/vault-logs',
    tokens: [{ address: ZERO, symbol: 'HYPE', decimals: 18 }, { address: d.usdc, symbol: 'USDC', decimals: 6 }],
    swapFeeBps: 30, autoList: false, dexscreener: '',
    // Private USDC bridge over Across, once deploy-across.html has deployed its two contracts.
    across: d.acrossHandler && d.acrossForwarderFactory
      ? { spokePool: d.acrossSpokePool, handler: d.acrossHandler, forwarderFactory: d.acrossForwarderFactory, apiUrl: '/api/across', maxFeeBps: 100 }
      : undefined,
    perps: {
      factory: d.perpFactory, accountImplementation: d.perpAccountImplementation, usdc: d.usdc,
      coreDepositWallet: d.coreDepositWallet, relayUrl: '/api/perps-relay', infoUrl: 'https://api.hyperliquid.xyz/info',
    },
  };
  writeFileSync(new URL('../public/config-hyperevm.json', import.meta.url), JSON.stringify(config, null, 2) + '\n');
  console.log(`public/config-hyperevm.json → HyperEVM, vault ${d.vault}`);
  process.exit(0);
}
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
const has = (a) => a && a !== ZERO;
const routes = net === 'local' ? undefined : {
  ...(has(d.swapAdapter) ? { 'uniswap-v3': { adapter: d.swapAdapter, quoter: ELYSIUM_QUOTER } } : {}),
  ...(has(d.v4Adapter) ? { 'uniswap-v4': { adapter: d.v4Adapter, quoter: ELYSIUM_V4_QUOTER, poolManager: ELYSIUM_POOL_MANAGER } } : {}),
  ...(has(d.ramsesAdapter) ? { 'ramses-v3': { adapter: d.ramsesAdapter, quoter: ELYSIUM_RAMSES_QUOTER } } : {}),
};
const orbit = net === 'elysium' && has(d.orbitAdapter) ? { adapter: d.orbitAdapter, ...HYPEREVM } : undefined;
// Lethe Vault (post-quantum wallet): contracts/pq-wallet/deployments/<chainId>.json, if deployed.
const qwPath = new URL(`../../../contracts/pq-wallet/deployments/${n.chainId}.json`, import.meta.url);
const qw = existsSync(qwPath) ? JSON.parse(readFileSync(qwPath)) : undefined;
const qwallet = qw && has(qw.factory) ? { factory: qw.factory, verifier: qw.verifier, relayUrl: '/api/qwallet' } : undefined;
const config = {
  ...n, vault: d.vault, entryPoint: d.entryPoint, feeCollector: d.feeCollector, startBlock: String(d.startBlock),
  devVerifier: d.devVerifier, bundlerUrl, tokens, swap: swap || undefined, swapFeeBps: 30,
  autoList: true, dexscreener: net === 'elysium' ? 'elysium' : '',
  weth: net === 'local' ? undefined : ELYSIUM_WHYPE, routes, orbit, qwallet,
};
writeFileSync(new URL('../public/config.json', import.meta.url), JSON.stringify(config, null, 2) + '\n');
console.log(`public/config.json → ${n.name}, vault ${d.vault}`);
