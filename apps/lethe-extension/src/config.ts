import { defineChain, type Address } from 'viem';

// Lethe Wallet on Elysium (chain 99901). Same contracts as the web wallet at letheprivacy.xyz/wallet,
// from contracts/pq-wallet/deployments/99901.json.
export const NET = {
  chainId: 99901,
  name: 'Elysium',
  rpc: 'https://rpc.elysium.kinetiq.xyz',
  explorer: 'https://elysium.kinetiq.xyz/explorer',
  factory: '0x928f2fc344fdb4e12acef7b9e3e1da5b7d7a6d72' as Address,
  verifier: '0x35372d4700b9c45dc88004ae6dc2bb19e172a763' as Address,
  // The relayer pays gas and is repaid from the wallet with a fee the owner signs. It only ever sees
  // signed actions, never keys. This host is the extension's only host permission.
  relayUrl: 'https://www.letheprivacy.xyz/api/qwallet',
} as const;

export const TOKENS = [
  { address: '0x0000000000000000000000000000000000000000' as Address, symbol: 'HYPE', decimals: 18 },
  { address: '0x4dc6fb57cd7af23d928b2ab29bd4f43b300ea402' as Address, symbol: 'LETHE', decimals: 18 },
];
export type Token = (typeof TOKENS)[number];

export const chain = defineChain({
  id: NET.chainId,
  name: NET.name,
  nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: [NET.rpc] } },
});
