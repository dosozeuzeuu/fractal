// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {Poseidon2Yul_BN254} from "poseidon2-evm/bn254/yul/Poseidon2Yul.sol";

import {PrivateVault} from "../src/PrivateVault.sol";
import {FeeCollector} from "../src/FeeCollector.sol";
import {Poseidon2Sponge} from "../src/Poseidon2Sponge.sol";
import {HonkVerifier} from "../src/verifier/HonkVerifier.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {IPoseidon2, IPoseidon2Sponge} from "../src/interfaces/IPoseidon2.sol";
import {LethePerpFactory} from "../src/perps/LethePerpFactory.sol";

/// @notice Deploys the Lethe Black Pool on HyperEVM and the private-perps account factory.
///
///   FOUNDRY_PROFILE=hyperevm forge script script/DeployHyperEVM.s.sol --rpc-url https://rpc.hyperliquid.xyz/evm --broadcast --slow
///
/// HyperEVM has two block types: small blocks (3M gas at the time of writing, every ~1 s) and big
/// blocks (30M gas, every ~1 min). The verifier and the vault are larger than a small block, so the
/// deployer must first switch its HyperCore account to big blocks (HyperCore action
/// {"type": "evmUserModify", "usingBigBlocks": true}) and switch back afterwards. See docs/perps.
///
/// Env: PRIVATE_KEY (deployer), ADMIN (default deployer), TEAM (default ADMIN), BUYBACK_SINK
/// (default TEAM), USDC_LARGE_EXIT (6 dp, default 25,000 USDC: bigger exits wait 24 h), USDC_CAP
/// (default 100,000 USDC, 0 = none), HYPE_LARGE_EXIT (wei, default 1,000 HYPE), HYPE_CAP (wei,
/// default 5,000 HYPE), SWAP_FEE_BPS (default 30). On testnet (998): USDC, CORE_DEPOSIT_WALLET and
/// ENTRY_POINT may be overridden.
contract DeployHyperEVM is Script {
    uint256 constant HYPEREVM = 999;
    uint256 constant HYPEREVM_TESTNET = 998;
    // HyperEVM mainnet, checked on-chain (chain 999, block 53,277,844): USDC (6 decimals), Circle's
    // CoreDepositWallet (the linked EVM contract of HyperCore token 0), the v0.8 EntryPoint.
    address constant USDC_MAINNET = 0xb88339CB7199b77E23DB6E890353E22632Ba630f;
    address constant CORE_DEPOSIT_WALLET_MAINNET = 0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24;
    address constant USDC_TESTNET = 0x2B3370eE501B4a559b57D449569354196457D8Ab;
    address constant CORE_DEPOSIT_WALLET_TESTNET = 0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206;
    address constant ENTRY_POINT_V08 = 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108;

    function run() external {
        require(block.chainid == HYPEREVM || block.chainid == HYPEREVM_TESTNET, "HyperEVM only (999 or 998)");
        bool main = block.chainid == HYPEREVM;
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address admin = vm.envOr("ADMIN", vm.addr(pk));
        address team = vm.envOr("TEAM", admin);
        address usdc = main ? USDC_MAINNET : vm.envOr("USDC", USDC_TESTNET);
        address cdw = main ? CORE_DEPOSIT_WALLET_MAINNET : vm.envOr("CORE_DEPOSIT_WALLET", CORE_DEPOSIT_WALLET_TESTNET);
        address entryPoint = main ? ENTRY_POINT_V08 : vm.envOr("ENTRY_POINT", ENTRY_POINT_V08);
        require(entryPoint.code.length > 0, "no EntryPoint on this chain");
        require(usdc.code.length > 0 && cdw.code.length > 0, "USDC or CoreDepositWallet missing");

        vm.startBroadcast(pk);
        address collector = address(new FeeCollector(admin, team, vm.envOr("BUYBACK_SINK", team)));
        PrivateVault impl = new PrivateVault(
            IVerifier(address(new HonkVerifier())),
            IPoseidon2(address(new Poseidon2Yul_BN254())),
            IPoseidon2Sponge(address(new Poseidon2Sponge())),
            IEntryPoint(entryPoint),
            "Lethe"
        );
        // The deployer initializes as admin so it can list USDC, then hands every role to ADMIN.
        address deployer = vm.addr(pk);
        PrivateVault vault = PrivateVault(payable(address(new ERC1967Proxy(
            address(impl),
            abi.encodeCall(PrivateVault.initialize, (
                deployer,
                collector,
                uint128(vm.envOr("HYPE_LARGE_EXIT", uint256(1_000 ether))),
                uint128(vm.envOr("HYPE_CAP", uint256(5_000 ether))),
                vm.envOr("SWAP_FEE_BPS", uint256(30))
            ))
        ))));
        vault.setToken(usdc, true, uint128(vm.envOr("USDC_LARGE_EXIT", uint256(25_000e6))), uint128(vm.envOr("USDC_CAP", uint256(100_000e6))));
        if (admin != deployer) {
            vault.grantRole(vault.DEFAULT_ADMIN_ROLE(), admin);
            vault.grantRole(vault.UPGRADER_ROLE(), admin);
            vault.grantRole(vault.GUARDIAN_ROLE(), admin);
            vault.renounceRole(vault.GUARDIAN_ROLE());
            vault.renounceRole(vault.UPGRADER_ROLE());
            vault.renounceRole(vault.DEFAULT_ADMIN_ROLE());
        }
        LethePerpFactory factory = new LethePerpFactory(IERC20(usdc));
        vm.stopBroadcast();

        console2.log("vault", address(vault));
        console2.log("perpFactory", address(factory));
        string memory j = "hyperevm";
        vm.serializeUint(j, "chainId", block.chainid);
        vm.serializeUint(j, "startBlock", block.number);
        vm.serializeAddress(j, "implementation", address(impl));
        vm.serializeAddress(j, "verifier", address(impl.verifier()));
        vm.serializeAddress(j, "feeCollector", collector);
        vm.serializeAddress(j, "entryPoint", entryPoint);
        vm.serializeAddress(j, "usdc", usdc);
        vm.serializeAddress(j, "coreDepositWallet", cdw);
        vm.serializeAddress(j, "perpFactory", address(factory));
        vm.serializeAddress(j, "perpAccountImplementation", factory.implementation());
        vm.serializeAddress(j, "admin", admin);
        string memory json = vm.serializeAddress(j, "vault", address(vault));
        vm.writeJson(json, string.concat("deployments/", vm.toString(block.chainid), ".json"));
    }
}
