# Private gas

If you paid gas for a private move from your own wallet, your wallet would appear as the sender, and the privacy would be gone.

Lethe uses **ERC-4337** instead. Your browser packages the proof as a standard user operation, and a relayer (bundler) submits it to the chain. The gas cost is paid from your private balance as part of the same proof. On-chain, the sender is the relayer, never your wallet.

Because private moves are standard ERC-4337 operations, anyone can run a bundler; Lethe runs one by default. The relayer only carries your move: it cannot change it, and it cannot spend your notes.
