#!/usr/bin/env bash
# Starts a local HyperEVM stand-in (anvil, chain 999) with the Lethe pool deployed by
# DeployHyperEVM.s.sol, plus the RPC proxy. Writes test/.hyperevm-local.json; leaves
# contracts/deployments/999.json (the mainnet record) untouched.
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"; ROOT="$(cd "$APP/../.." && pwd)"
export PATH="$ROOT/.toolchain/bin:$PATH"
ANVIL=http://127.0.0.1:8549; PROXY=8550
pkill -f "anvil --port 8549" 2>/dev/null || true; pkill -f "hyperevm-proxy.mjs" 2>/dev/null || true
anvil --port 8549 --chain-id 999 --gas-limit 60000000 --base-fee 1000 --silent >/dev/null 2>&1 &
sleep 2
K=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
cd "$ROOT/contracts"
# EntryPoint v0.8 and USDC at their mainnet addresses
EP=$(cast send --rpc-url $ANVIL --private-key $K --create "$(jq -r .bytecode.object out/EntryPoint.sol/EntryPoint.json)" --json | jq -r .contractAddress)
cast rpc --rpc-url $ANVIL anvil_setCode 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108 "$(cast code --rpc-url $ANVIL $EP)" >/dev/null
TOK=$(cast send --rpc-url $ANVIL --private-key $K --create "$(jq -r .bytecode.object out/MockERC20.sol/MockERC20.json)$(cast abi-encode 'c(string,string,uint8)' 'USD Coin' USDC 6 | cut -c3-)" --json | jq -r .contractAddress)
cast rpc --rpc-url $ANVIL anvil_setCode 0xb88339CB7199b77E23DB6E890353E22632Ba630f "$(cast code --rpc-url $ANVIL $TOK)" >/dev/null
cast rpc --rpc-url $ANVIL anvil_setCode 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24 "$(jq -r .deployedBytecode.object out/HyperEVMMocks.sol/MockCoreDepositWalletForPage.json)" >/dev/null
cp deployments/999.json /tmp/999.mainnet.json
FOUNDRY_PROFILE=hyperevm PRIVATE_KEY=$K forge script script/DeployHyperEVM.s.sol --rpc-url $ANVIL --broadcast --offline --use "$ROOT/.toolchain/bin/solc" >/dev/null
cp deployments/999.json "$APP/test/.hyperevm-local.json"
cp /tmp/999.mainnet.json deployments/999.json
git -C "$ROOT" diff --quiet -- contracts/deployments/999.json || { echo "mainnet record changed!"; exit 1; }
node "$APP/test/hyperevm-proxy.mjs" $PROXY $ANVIL >/dev/null 2>&1 &
sleep 1
echo "chain 999 stand-in ready: vault $(jq -r .vault "$APP/test/.hyperevm-local.json"), proxy http://127.0.0.1:$PROXY"
