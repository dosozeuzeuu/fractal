// Builds a one-file page that deploys fractal to Robinhood Chain mainnet from a browser wallet.
//   node tools/deploy-page/build.mjs      (after circuits/scripts/build.sh and `forge build`)
// Refuses to build from a dev verifier. Output: tools/deploy-page/dist/index.html
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { toFunctionSelector } from 'viem';

const root = new URL('../../', import.meta.url);
const art = (file, name) => JSON.parse(readFileSync(new URL(`contracts/out/${file}/${name}.json`, root), 'utf8'));
const src = readFileSync(new URL('contracts/src/verifier/HonkVerifier.sol', root), 'utf8');
if (src.includes('DEV-ONLY VERIFIER')) throw new Error('dev verifier: rebuild with Aztec CRS first');
const build = JSON.parse(readFileSync(new URL('packages/sdk/circuit/build.json', root), 'utf8'));
if (build.mode !== 'official') throw new Error('circuit build is not official');

const bc = (a) => a.bytecode.object;
const honk = art('HonkVerifier.sol', 'HonkVerifier');
const links = [];
for (const [, libs] of Object.entries(honk.bytecode.linkReferences)) {
  for (const [lib, refs] of Object.entries(libs)) links.push({ lib, offsets: refs.map((r) => r.start) });
}
const A = {
  RelationsLib: bc(art('HonkVerifier.sol', 'RelationsLib')),
  ZKTranscriptLib: bc(art('HonkVerifier.sol', 'ZKTranscriptLib')),
  HonkVerifier: bc(honk),
  Poseidon2Yul: bc(art('Poseidon2Yul.sol', 'Poseidon2Yul_BN254')),
  Poseidon2Sponge: bc(art('Poseidon2Sponge.sol', 'Poseidon2Sponge')),
  FeeCollector: bc(art('FeeCollector.sol', 'FeeCollector')),
  PrivateVault: bc(art('PrivateVault.sol', 'PrivateVault')),
  ERC1967Proxy: bc(art('ERC1967Proxy.sol', 'ERC1967Proxy')),
  UniswapV3Adapter: bc(art('UniswapV3Adapter.sol', 'UniswapV3Adapter')),
  AcrossBridgeAdapter: bc(art('AcrossBridgeAdapter.sol', 'AcrossBridgeAdapter')),
  AcrossDepositHandler: bc(art('AcrossDepositHandler.sol', 'AcrossDepositHandler')),
  RamsesV3Adapter: bc(art('RamsesV3Adapter.sol', 'RamsesV3Adapter')),
  UniswapV4Adapter: bc(art('UniswapV4Adapter.sol', 'UniswapV4Adapter')),
  OrbitBridgeAdapter: bc(art('OrbitBridgeAdapter.sol', 'OrbitBridgeAdapter')),
};
for (const [k, v] of Object.entries(A)) if (k !== 'HonkVerifier' && v.includes('__$')) throw new Error(`${k} needs linking`);
if (links.map((l) => l.lib).sort().join() !== 'RelationsLib,ZKTranscriptLib') throw new Error('unexpected verifier libraries');

const SEL = Object.fromEntries(Object.entries({
  initialize: 'initialize(address,address,uint128,uint128,uint256)',
  setSwapAdapter: 'setSwapAdapter(address,bool,bool)',
  setToken: 'setToken(address,bool,uint128,uint128)',
  swapAdapters: 'swapAdapters(address)',
  bridgeAdapters: 'bridgeAdapters(address)',
  autoList: 'autoList()',
  hasRole: 'hasRole(bytes32,address)',
}).map(([k, sig]) => [k, toFunctionSelector(sig)]));
// Every selector must exist in the vault's ABI.
const vaultAbi = art('PrivateVault.sol', 'PrivateVault').methodIdentifiers;
for (const [k, sel] of Object.entries(SEL)) if (!Object.values(vaultAbi).includes(sel.slice(2))) throw new Error(`vault has no ${k}`);

const template = readFileSync(new URL('./page.html', import.meta.url), 'utf8');
const ENTRY_POINT_V08 = '0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108';
const PRODUCTS = {
  fractal: {
    name: 'fractal', tag: 'fractal', accent: '#a6ff00', chainName: 'Robinhood Chain', currency: 'ETH',
    rpc: 'https://rpc.mainnet.chain.robinhood.com', explorer: 'https://robinhoodchain.blockscout.com',
    largeExit: (10n * 10n ** 18n).toString(), cap: (50n * 10n ** 18n).toString(),
    net: {
      chainId: 4663, entryPoint: ENTRY_POINT_V08,
      router: '0xCaf681a66D020601342297493863E78C959E5cb2', weth: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73',
      spokePool: '0xD29C85F15DF544bA632C9E25829fd29d767d7978', usdg: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
    },
    out: 'apps/site/public/deploy.html',
  },
  // Elysium addresses checked on-chain (chain 99901): EntryPoint v0.8 present, SwapRouter02.WETH9() = WHYPE,
  // Ramses SwapRouter.WETH9() = WHYPE (exactInputSingle with tick spacing), Uniswap v4 PoolManager has
  // unlock/swap. Adapters were simulated against live pools with eth_call state overrides.
  lethe: {
    name: 'Lethe', tag: 'lethe', accent: '#9ad8cf', chainName: 'Elysium', currency: 'HYPE',
    rpc: 'https://rpc.elysium.kinetiq.xyz', explorer: 'https://elysium.kinetiq.xyz/explorer',
    largeExit: (1000n * 10n ** 18n).toString(), cap: (5000n * 10n ** 18n).toString(),
    net: {
      chainId: 99901, entryPoint: ENTRY_POINT_V08,
      router: '0x2d01411773c8C24805306E89A41F7855C3c4Fe65', weth: '0xbA876237B0F021A6c6D852d6c26E107997cC5E81',
      ramsesRouter: '0x0B4478e810D48B5882D4019D435A2f864Bab4F39', poolManager: '0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1',
      orbit: true, spokePool: null, usdg: null,
    },
    out: 'apps/lethe/public/deploy.html',
  },
};
mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
for (const [key, product] of Object.entries(PRODUCTS)) {
  const { out, ...cfg } = product;
  const html = template.replace('/*__ARTIFACTS__*/', `const ART = ${JSON.stringify(A)};\nconst SEL = ${JSON.stringify(SEL)};\nconst LINKS = ${JSON.stringify(links)};\nconst VK_HASH = ${JSON.stringify(build.vkHash)};\nconst PRODUCT = ${JSON.stringify(cfg)};`);
  writeFileSync(new URL(`./dist/${key}.html`, import.meta.url), html);
  // Served by each site at /deploy.html (noindex). It holds only public bytecode.
  mkdirSync(new URL(out.replace(/[^/]+$/, ''), root), { recursive: true });
  writeFileSync(new URL(out, root), html);
  console.log(`${key}: ${out} (${(html.length / 1024).toFixed(0)} KB)`);
}
