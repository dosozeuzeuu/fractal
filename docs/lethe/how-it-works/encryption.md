# Note encryption

Every new note is posted on-chain encrypted, so the recipient's browser can find it and nobody else can read it.

## How a note is sealed today

1. Your browser creates a fresh one-time X25519 key pair.
2. It performs an X25519 key exchange with the recipient's viewing key to get a shared secret.
3. It turns that secret into an encryption key with HKDF.
4. It encrypts the note (owner, amount, token, randomness) with **ChaCha20-Poly1305**.

The recipient's browser scans new notes with its viewing key and decrypts the ones meant for it. Anyone else sees random bytes.

## Coming next: post-quantum notes (X25519 + ML-KEM)

Encrypted notes stay on-chain forever. Someone could save them today and try to decrypt them years from now with a large quantum computer, which could break X25519. This is called "harvest now, decrypt later".

The next encryption upgrade seals every note **twice**:

* Each `lth1` address will carry two public keys: X25519 and **ML-KEM-768**, the post-quantum standard NIST approved in 2024 (FIPS 203).
* Your browser makes one shared secret with each key, then mixes both into a single key with HKDF.
* To read the note, an attacker must break both. Today's computers can't break either; a quantum computer can't break ML-KEM.

Signal, iMessage and Chrome already use this hybrid approach. Each note gets about 1 KB larger, so private moves will cost slightly more gas. Notes sealed before the upgrade stay readable by their owners.

{% hint style="info" %}
Status: planned, not yet live. This page will say so when it ships.
{% endhint %}
