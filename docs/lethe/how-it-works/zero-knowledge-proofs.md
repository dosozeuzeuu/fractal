# Zero-knowledge proofs

A zero-knowledge proof lets you convince someone a statement is true without showing why. In Lethe, your browser proves "I own these notes, they are unspent, the amounts balance, and my wallet approved this", and reveals nothing else.

## The circuit

Lethe's rules are written as a circuit in **Noir**. Each transaction can spend up to three notes and create up to three. The circuit has about **91,187 gates** and checks:

* each spent note's commitment is in the Poseidon2 Merkle tree,
* each nullifier is computed correctly from the note and your nullifier key,
* inputs equal outputs plus fees, per token,
* your wallet's EIP-712 signature over the action is valid.

## Proving in your browser

Proofs are built with **UltraHonk** (Barretenberg, `bb.js`) directly in your browser. Your notes and keys never leave your device to make a proof. Proving takes a few seconds on a typical laptop.

## Verifying on-chain

The vault calls an on-chain verifier contract that checks the proof in a single transaction. If the proof is valid, the vault records the nullifiers, adds the new commitments to the tree and carries out any transfer, swap or exit. If it is not, nothing happens.

The verification key is fixed in the deployment, so the rules cannot be changed without an upgrade the admin signs.
