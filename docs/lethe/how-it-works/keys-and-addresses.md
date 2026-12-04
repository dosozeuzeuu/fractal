# Keys and private addresses

## One signature, every key

When you turn on privacy, your wallet signs one message. Your browser derives three keys from that signature:

| Key | What it does |
| --- | --- |
| **Spending key** | Authorises spending your notes. Every spend also needs an EIP-712 signature from your wallet, checked inside the proof. |
| **Nullifier key** | Produces the nullifiers that mark your notes as spent, without revealing which notes they were. |
| **Viewing key** | An X25519 key that decrypts the notes sent to you, so your browser can find your balance. |

The signature and the keys never leave your browser. The same wallet on any device derives the same keys, so there is no new seed phrase to back up: your wallet is your backup.

## Registering

The first time, one small transaction publishes your public keys on-chain. After that, anyone can pay your `0x` address privately: the app looks up your registered keys and encrypts the note to you.

## Private addresses (`lth1…`)

Your **private address** starts with `lth1` and packs your public keys into one string. Payments to it reveal nothing on-chain, not even that your wallet was paid. Share it like an account number for private payments.
