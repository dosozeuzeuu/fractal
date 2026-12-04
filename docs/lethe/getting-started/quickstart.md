# Quickstart

You need a browser wallet (MetaMask, Rabby or similar) and some HYPE on Elysium. Lethe asks your wallet to switch to Elysium if needed.

## 1. Connect and sign once

Open the app and press **Connect wallet**, then **Sign and turn on privacy**. Your wallet asks you to sign a message (the first time it asks twice, to check it signs consistently). That signature never leaves your browser: your spending, nullifier and viewing keys are derived from it there. The same wallet on any device gives you the same keys.

The first time, one small transaction registers your public keys so others can pay you privately.

## 2. Shield

Choose **Shield**, enter an amount of HYPE and confirm. Your HYPE becomes a **sealed note** in the Lethe vault that only your keys can open. Shielding has no Lethe fee.

The deposit itself is public: the chain sees that your wallet shielded an amount. What you do afterwards is not.

## 3. Send

Choose **Send** and enter a recipient: a registered `0x` address or a private `lth1…` address. Your browser builds a zero-knowledge proof, and a relayer submits it. On-chain, nobody can see who paid whom or how much.

## 4. Trade

Open the **Terminal** to buy or sell any Elysium token straight from your private balance. Trades route through Uniswap v4, Ramses or Uniswap v3. On-chain, the buyer is the Lethe vault, never you. See [Private terminal](../features/terminal.md).

## 5. Withdraw or bridge

Choose **Withdraw** to send funds to any Elysium address, or **Bridge** to move them to HyperEVM over Elysium's own bridge. Both take a 1% exit fee. Use a fresh address if you don't want the exit linked to you. See [Private bridge](../features/bridge.md).
