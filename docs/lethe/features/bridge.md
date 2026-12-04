# Private bridge

Lethe connects to **HyperEVM** through Elysium's own canonical bridge (an Arbitrum Orbit rollup bridge with HyperEVM as its parent chain). No third-party bridge holds your funds.

## Bridge in (free)

Send HYPE from any HyperEVM wallet. It arrives on Elysium straight into a private note for you, without first touching an Elysium wallet. Deposits usually land within minutes.

## Bridge out (1%)

Choose an amount and any HyperEVM address. Your browser proves the spend, and the vault sends the HYPE through the canonical bridge to that address. Nothing on-chain links the HyperEVM address to your Elysium wallet or your notes.

Bridging out takes time: the rollup must confirm the withdrawal on HyperEVM first, usually a day or two. After that the **Claim** tab shows the withdrawal as ready, and anyone can execute it on HyperEVM to pay it out. A claim only pays the address chosen when bridging out.

{% hint style="info" %}
Tip: bridge out to a fresh HyperEVM address, and avoid sending the exact amount you deposited. Unique amounts and quick round trips are the easiest things to link.
{% endhint %}

## Coming next

Cross-chain routes beyond HyperEVM (Base, Arbitrum, Ethereum) and automatic claiming are on the [roadmap](../reference/roadmap.md).
