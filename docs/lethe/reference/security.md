# Security and what stays hidden

{% hint style="warning" %}
Lethe is new and **has not been audited yet**. An audit is on the [roadmap](roadmap.md). Only put in what you can afford to lose.
{% endhint %}

## What is hidden

* **Who** sent a private payment or made a private trade.
* **How much** moved inside the vault, and **which token**.
* **Who received** a private payment.
* The link between the wallet that deposited and the address that withdrew.

## What is public

* **Entering and leaving.** Shielding from a wallet, bridging in, withdrawing and bridging out are visible, because tokens enter or leave the vault contract. The amount and the outside address of those moves are public.
* **Trades against the pool.** That the vault swapped a token, when, and for how much.
* **That something happened.** Each private move is a transaction from the relayer with a proof, nullifiers and new commitments.

## How to keep your privacy strong

* Leave funds in the vault for a while before withdrawing. The bigger the crowd and the longer the wait, the harder it is to link deposits to exits.
* Avoid withdrawing the exact amount you deposited, or round amounts right after a deposit.
* Withdraw to a fresh address.
* Keep private gas on, so your wallet never pays for a private move.

## Safety controls

The vault (a UUPS upgradeable contract) has three roles, currently held by the Lethe team:

| Role         | Can                                                                                                                                               | Cannot                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Guardian** | Pause the vault; pause new deposits; stop or resume a held exit                                                                                   | Move or spend anyone's notes                                                          |
| **Admin**    | List tokens and set per-token caps and exit thresholds; allow swap and bridge adapters; set the trade fee (never above 1%); set the fee collector | Spend notes; raise the trade fee above 1%; change the 1% exit fee or the 24-hour hold |
| **Upgrader** | Upgrade the vault's code                                                                                                                          | —                                                                                     |

* Exits above 1,000 HYPE wait 24 hours, so a guardian has time to stop an exit that looks like an attack.
* The vault holds at most 5,000 HYPE in total for now.
* A pause stops every vault action, exits included, until it is lifted.

Because the vault can be upgraded, you are trusting the team holding the upgrade role, as with most new protocols. Watch the contract for `Upgraded` events.

## Cryptography

| Part               | Used                                                                             |
| ------------------ | -------------------------------------------------------------------------------- |
| Proofs             | Noir circuit, UltraHonk (Barretenberg), verified on-chain                        |
| Hashes and tree    | Poseidon2, 24-level Merkle tree                                                  |
| Authorisation      | EIP-712 wallet signature, checked inside the proof                               |
| Note encryption    | X25519 + HKDF + ChaCha20-Poly1305                                                |
| Post-quantum notes | ML-KEM-768 hybrid: planned, see [Note encryption](../how-it-works/encryption.md) |

Found a problem? Please report it privately to the team on X before sharing it anywhere.
