# Vendored: ML-DSA-44 verifier

The files in this folder are copied unchanged from
[fireblocks-labs/evm-ml-dsa-verifier](https://github.com/fireblocks-labs/evm-ml-dsa-verifier)
(commit `cca262b537a5ac2ee55efb427e5c61de0308e566`), MIT License, Copyright (c) 2026 Fireblocks Ltd. `helpers/f1600_170.hex` is the
Keccak-f[1600] helper runtime from the same repository.

Upstream status: research code, **not audited**. Read its docs/SAFETY.md before any deployment.
The Lethe wallet follows deployment shape (b) of SAFETY.md section 3.1: each wallet stores the address
of a key blob that its owner's browser derived from the owner's own key (see
apps/lethe/src/lib/pq/blob.ts), and the verifier is only ever called with that stored address.
