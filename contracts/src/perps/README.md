# Lethe private perps (HyperEVM)

Private access to Hyperliquid perpetuals. A position is opened from a single-use account funded by
a private exit from the Lethe Black Pool. It trades on HyperCore's order book under its own address,
and its proceeds go back into the pool as a new private note. The position is public on Hyperliquid;
who owns it is not.

## Why HyperEVM, not Elysium

- Elysium contracts can't reach HyperCore yet. Kinetiq's market-data precompile and
  ElysiumCoreWriter are announced but not live, and no ABI or address is published.
- Even then, margin must sit in a HyperCore account. From Elysium that means the canonical
  withdrawal to HyperEVM, which takes the rollup's challenge period (about 5.5 days). That's
  unusable for opening a trade.
- HyperEVM contracts trade on HyperCore today through CoreWriter (`0x3333…3333`). The calling
  contract is the HyperCore user. USDC moves between HyperEVM and HyperCore through Circle's
  CoreDepositWallet and the USDC system address, in about a block.

So private perps live next to a second Lethe Black Pool deployed on HyperEVM (chain 999): the same
`PrivateVault`, verifier and circuit as on Elysium, with no changes.

## Contracts

| Contract | What it does |
| --- | --- |
| `LethePerpAccount` | Runs batches of calls signed (EIP-712) by its owner, a one-time secp256k1 key. It pays the signed USDC `fee` to the submitter. Batches are ordered by `nonce` and expire at `deadline`. It contains no Hyperliquid logic. |
| `LethePerpFactory` | Deploys accounts as EIP-1167 clones at `accountAddress(owner)` (CREATE2, salt = keccak(owner)). `createAndExecute` creates the account and runs its first batch in one transaction. |

The account is deliberately generic: the app (`packages/sdk/src/perps.ts`) builds every call. If a
detail of HyperCore behaves differently on mainnet than documented, the calls change and no
contract is redeployed.

## A private trade, step by step

1. **Margin out of the pool.** A private transaction with `exitAmount` in USDC and
   `recipient = factory.accountAddress(ownerKey(n))`. The proof binds the recipient. The pool takes
   its 1% exit fee. Exits above `USDC_LARGE_EXIT` wait 24 hours, as on Elysium.
2. **Open** (`factory.createAndExecute`, one small-block transaction, about 0.35M gas on chain), a
   batch of:
   - `USDC.approve(CoreDepositWallet, m)` and `CoreDepositWallet.deposit(m, 0)`: margin to the
     account's HyperCore perp balance.
   - `HYPE_SYSTEM.call{value: x}`: a little HYPE to HyperCore spot. HyperCore charges a USDC
     withdrawal to HyperEVM 200k gas, in HYPE, from this balance.
   - `CoreWriter.sendRawAction(limit order)`: IOC at mark ± slippage, on the tick grid.
   - A small USDC reserve stays on HyperEVM to pay later relayer fees.
3. **Manage.** Signed batches with reduce-only orders, TP/SL as resting GTC orders, cancels.
   HyperCore liquidates as for anyone. One account holds one position, so cross margin behaves
   like isolated margin with all the account's margin.
4. **Close.** A reduce-only IOC order for the full size.
5. **Withdraw.** `usdClassTransfer(ntl, toPerp = false)` then `sendAsset` to the USDC system
   address (or a direct perp→EVM `sendAsset`, Circle's documented path). USDC lands on the account
   on HyperEVM in about a block.
6. **Home.** `USDC.approve(vault)` and `vault.shieldToken(USDC, amount, stub, ciphertext)`. The
   stub and ciphertext come from the user's keys, so the result is a new note only they can spend.

All steps after 1 are submitted by Lethe's relayer, which pays the gas in HYPE and is repaid in
USDC from the account. Anyone else can submit a signed batch too, including the user.

## Keys and recovery

`perpOwnerKey(keys, n)` = `sha256("lethe/v1/perp-owner/n" ‖ sk) mod (N−1) + 1`. It is deterministic
from the user's Lethe root secret, distinct per position index, and never reused. Recovery scans
n = 0, 1, 2, … and reads each `accountAddress`.

## What is private and what isn't

- **Public:** the exit amount and that it went to an account. The account's HyperCore activity:
  market, size, entry, leverage, PnL, liquidation. The amount deposited back into the pool.
- **Private:** which pool notes paid for the margin, so who owns the account, and who owns the
  note the proceeds become.
- **Leaks to design against:**
  - A deposit followed closely by an exit of the same amount.
  - Unusual sizes.
  - A small pool early on.

  The app should add delays and suggest round amounts.

## Gas and HyperEVM blocks

HyperEVM small blocks hold 3M gas at the time of writing (checked on chain 999). A pool deposit
(~1.0M) and every account batch (≤ ~1.0M) fit. A private pool transaction with the real UltraHonk
check is ~4.3M (2.54M verifier + vault). It goes in big blocks (30M gas, about one per minute):
the relayer's and bundler's EOAs set HyperCore's `evmUserModify {usingBigBlocks: true}` once.
Deploying the verifier and vault needs big blocks too.

## Fees

The pool's 1% exit fee on margin going out, deposits back free, and the relayer's USDC fee per
batch, plus Hyperliquid's own trading fees and funding. A 0.3% route (a perps adapter on the pool's
swap path) would need a vault change and is left for later.

## Before mainnet money: verify on HyperEVM testnet

The offline simulator (`vendor/hyper-evm-lib`) doesn't model these. Check each with small amounts:

1. **Default leverage.** CoreWriter has no leverage action, so a new account trades at HyperCore's
   default. Confirm an order at the app's maximum effective leverage fills.
2. **New accounts.** Does `CoreDepositWallet.deposit(m, 0)` to an address with no HyperCore account
   create it and credit the perp balance, and what activation fee (if any) is taken? The
   simulator charges 1 USDC. *Seen on mainnet:* the deploy page's 2 USDC spot deposit
   (`deposit(2e6, spot)`) to a new address created its HyperCore account with 1 USDC left, so the
   fee is 1 USDC. The perp-dex deposit is still to be confirmed.
3. **Withdrawal gas.** Confirm the HYPE amount HyperCore needs on spot for a USDC withdrawal to
   HyperEVM, and the direct perp→EVM `sendAsset`.
4. **Timing.** Confirm CoreWriter order delay (documented: a few seconds) and the arrival of USDC
   on HyperEVM.
5. **Account mode.** HyperCore has account abstractions (CoreWriter action 16: disabled, unified
   account, portfolio margin). Check which one a new account starts in and that the
   perp-balance flow above (deposit to perp dex, usdClassTransfer, withdrawal) works in it, or set
   the mode in the open batch.

## Tests

- `contracts/test/perps/PrivatePerps.t.sol` (16 tests) runs against a real `PrivateVault` and the
  HyperCore simulator:
  - a full round trip (private exit → open → +10% → close → withdraw → new note), with solvency
    checked;
  - a liquidation;
  - wrong signer, replay, expiry, changed fee or calls, high-s signatures, signatures bound to one
    account;
  - atomic failure, factory-only init, an unusable implementation, and a fuzz test;
  - an FFI test where the TypeScript SDK builds and signs a batch that the contract and simulator
    accept.
- `packages/sdk/test/perps.test.ts` covers keys, Hyperliquid tick and lot rules (using the docs'
  own examples), the CoreWriter encodings and signature recovery.

## Deploy

`FOUNDRY_PROFILE=hyperevm forge script script/DeployHyperEVM.s.sol --rpc-url https://rpc.hyperliquid.xyz/evm --broadcast --slow`
(Cancun build; big blocks enabled for the deployer). It writes `deployments/999.json`.

## In the app

- `apps/lethe/api/bundler-hyperevm.js` relays the pool's private transactions (big blocks).
- `apps/lethe/api/perps-relay.js` relays account batches: Lethe factory accounts only, simulated
  first, USDC fee checked; it fronts 0.0003 HYPE to a new account for HyperCore withdrawal gas.
- `apps/lethe/src/Perps.tsx` and `src/lib/perps.ts`: the Perps tab on HyperEVM. Each account card
  shows what the account holds and offers the next step (fund margin, order, close, withdraw to
  spot, move to HyperEVM, back to the pool), so an interrupted flow resumes from where it stopped.
- `apps/lethe/test/hyperevm-it.mts` runs the pool and the perps batches end to end on a local
  chain-999 stand-in.

## Not yet

- TP/SL orders and partial closes in the app.
- An audit.
