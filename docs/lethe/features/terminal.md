# Private terminal

The terminal lets you trade Elysium tokens straight from your private balance. The swap happens inside the vault, so the chain sees the vault trading, never your wallet.

## Where it trades

| Venue | Notes |
| --- | --- |
| **Uniswap v4** | Native HYPE pools |
| **Ramses** (concentrated liquidity) | HYPE trades as WHYPE |
| **Uniswap v3** | HYPE trades as WHYPE |

Markets, prices and charts come from public market data. A market shows as tradable when the vault can route it privately: it must be paired with HYPE on one of the venues above.

## How a private trade works

1. You choose a market, an amount and a slippage limit. The terminal quotes the pool on-chain and shows what you will get after fees.
2. Your browser builds one proof that spends your HYPE note (or token note) and creates a note for what comes back.
3. The vault swaps through the venue's adapter and seals the output into a new note that only you can open.

If the price moves past your slippage limit, the whole transaction reverts and your notes are untouched.

## Fees

0.3% Lethe fee plus the pool's own fee. Gas is paid privately. See [Fees and limits](../getting-started/fees-and-limits.md).

{% hint style="info" %}
The pool itself is public: anyone can see that the vault bought or sold a token at a given time. What stays hidden is who asked for the trade and where the tokens went next.
{% endhint %}
