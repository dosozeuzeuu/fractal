# Lethe Vault: the post-quantum wallet

A smart wallet on Elysium that only moves funds with an **ML-DSA-44** (FIPS 204) signature, the
post-quantum signature standard NIST published in 2024. The signature is checked on-chain by a
vendored verifier ([fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier), MIT).

> **Beta, not audited.** Neither this wallet nor the verifier it uses has had an independent audit.
> Do not advertise it for large amounts before one.

## How it works

| Piece | What it does |
| --- | --- |
| `src/LetheQuantumWallet.sol` | The wallet. `execute(calls, deadline, fee, pqSig, cosig)` runs any calls signed by the owner's ML-DSA key, and pays `fee` in HYPE to whoever submitted it. Optional ECDSA cosigner for hybrid mode. Key rotation and settings only through a signed action. ERC-1271. |
| `src/LetheWalletFactory.sol` | Deploys each owner's key blob and wallet at CREATE2 addresses fixed by the key, so a wallet can receive before it exists. `createAndExecute` creates it on the first send. |
| `src/mldsa/` | The ML-DSA-44 verifier (vendored, unchanged) plus `helpers/f1600_170.hex`, its Keccak helper. |
| `apps/lethe/src/lib/pq/blob.ts` | Builds the verifier's 20,545-byte key blob in the owner's browser (byte-for-byte port of the upstream `prepare.py`), and refuses degenerate keys. |
| `apps/lethe/src/lib/pq/wallet.ts` | Recovery phrase → ML-DSA key, encrypted local storage, addresses, digests, signing, relaying. |
| `apps/lethe/src/Wallet.tsx` | The web wallet at `/wallet`. |
| `apps/lethe/api/qwallet.js` | The relayer. Simulates every action, checks the signed fee covers gas, then submits. |

What a signature covers: chain id, wallet address, nonce, deadline, fee and every call (target, value,
data). A signature can't be replayed on another wallet, another chain, or after it was used.

Key blob safety (verifier SAFETY.md §3.1, shape (b)): the verifier can't check on-chain that a blob
came from a genuine key, so the blob is only ever built by the owner's own browser from the owner's own
key, the wallet stores its address, and the app re-checks the deployed blob against the key on every
unlock before it lets the owner sign.

## Gas (measured)

| Action | Gas |
| --- | --- |
| Send (deployed wallet) | ~1.32M |
| First send (creates key blob + wallet, then sends) | ~7.2M |

On Elysium at ~0.5 gwei, plus Elysium's parent-chain data cost for the signature (2.4 KB) and, on the
first send, the key (20.5 KB).

## Test

```bash
forge test                               # 13 tests, real ML-DSA keys and signatures via node (ffi)
node apps/lethe/scripts/pq-blob-check.mts /path/to/evm-ml-dsa-verifier 20   # blob.ts == prepare.py
# full stack on anvil: see apps/lethe/scripts/qwallet-e2e.mts
```

## Deploy on Elysium

1. Fund a deployer wallet with a little HYPE (about 0.01 HYPE is plenty).
2. From this folder:
   ```bash
   PRIVATE_KEY=<deployer key> forge script script/Deploy.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz --broadcast
   ```
   This writes `deployments/99901.json` (helper, verifier, factory). Commit it.
3. In Vercel (project `lethe`), add `QWALLET_FACTORY` and `QWALLET_VERIFIER` from that file.
   `RELAYER_PRIVATE_KEY` is shared with the private-gas relayer; keep a little HYPE on it.
4. Redeploy. `/wallet` turns on automatically once `deployments/99901.json` exists.
