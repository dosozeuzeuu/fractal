# The big picture

Lethe keeps everyone's funds in one shared vault on Elysium. Inside it, balances are not accounts but **notes**: sealed records that say "this owner holds this amount of this token", hidden behind a cryptographic commitment.

## Notes

When you shield, the vault stores a commitment:

```
C = H(owner, amount, token, randomness)
```

`H` is the Poseidon2 hash. The commitment reveals nothing about the owner, the amount or the token. Only someone with your keys can open the matching note, which is stored encrypted on-chain so your browser can find and read it later (see [Note encryption](encryption.md)).

## One shared tree

Every commitment joins one Merkle tree, built with Poseidon2 and 24 levels deep, with room for **16,777,216 notes**. To spend a note you prove it is somewhere in that tree, without saying where. The more notes there are, the larger the crowd you hide in.

## Spending: proofs and nullifiers

Every move (send, trade, withdraw, bridge) is a transaction that spends up to three notes and creates up to three new ones. Your browser builds a [zero-knowledge proof](zero-knowledge-proofs.md) that:

* the notes you spend exist in the tree and belong to you,
* the amounts balance (what goes in equals what comes out, plus any fee),
* your wallet signed this exact action.

Each spent note also reveals a **nullifier**, a value derived from the note and your nullifier key. The vault records it, so the same note can never be spent twice, yet nobody can link the nullifier back to the note it came from.

## What the chain sees, and what it forgets

| The chain sees | It forgets |
| --- | --- |
| a valid proof | who you are |
| a nullifier, burned once | how much you moved |
| new commitments | which token |
| the fee, paid | who you paid |

Deposits into the vault and exits out of it are public, because tokens enter and leave the contract. Everything in between is private.
