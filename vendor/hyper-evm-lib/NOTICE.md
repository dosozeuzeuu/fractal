# hyper-evm-lib (vendored)

Source: https://github.com/hyperliquid-dev/hyper-evm-lib
Commit: 4eb7ab044d0a368e0c01ec5b38d5ea48a3e3b427 (2026-06-24)
License: MIT (see LICENSE), Copyright (c) 2025 Obsidian Audits

Copied unchanged except `src/examples/` (removed): `src/` (CoreWriterLib, PrecompileLib, HLConstants, HLConversions, interfaces,
registry) and the Foundry HyperCore simulator (`test/simulation/`, `test/utils/RealL1Read.sol`).

Lethe uses `src/` only as a reference for HyperCore encodings (contracts/src/perps does not import
it) and the simulator only in tests (contracts/test/perps). Nothing here is deployed.
