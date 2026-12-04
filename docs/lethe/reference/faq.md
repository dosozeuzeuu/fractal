# FAQ

<details>

<summary>Is Lethe a mixer?</summary>

No. A mixer takes fixed deposits and pays them back out. Lethe is a private balance: you can hold, send, trade and pay inside it for as long as you like, and only touch the public chain when you choose to leave.

</details>

<details>

<summary>Can the team see my balance or freeze my funds?</summary>

No one can see your balance without your viewing key, which never leaves your browser. The team cannot spend your notes. The guardian can pause the vault or stop a held exit as a safety measure, and the vault can be upgraded. See [Security](security.md).

</details>

<details>

<summary>What if Lethe's website goes down?</summary>

Your notes live on-chain in the vault, and your keys come from your wallet signature, so your funds are never stored on a website. The app is what builds proofs in your browser, so moves wait until it is back.

</details>

<details>

<summary>Do I need a new wallet or a seed phrase?</summary>

No. Your Lethe keys come from one signature by the wallet you already use. The same wallet derives the same keys on any device.

</details>

<details>

<summary>Why is my withdrawal waiting?</summary>

Exits above 1,000 HYPE wait 24 hours. Bridging out to HyperEVM also waits for the rollup to confirm, usually a day or two, before you can claim.

</details>

<details>

<summary>How fast is a private move?</summary>

Building the proof takes a few seconds in your browser. The transaction then confirms on Elysium like any other.

</details>

<details>

<summary>Is Lethe post-quantum secure?</summary>

Not yet. Notes are encrypted with X25519 today. A hybrid X25519 + ML-KEM upgrade is next on the [roadmap](roadmap.md); see [Note encryption](../how-it-works/encryption.md).

</details>

<details>

<summary>Has Lethe been audited?</summary>

Not yet. An audit is on the roadmap. Until then, only use what you can afford to lose.

</details>
