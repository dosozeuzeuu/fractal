// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Script, console2} from "forge-std/Script.sol";
import {MLDSA44Verifier} from "../src/mldsa/MLDSA44Verifier.sol";
import {IMLDSAVerifier} from "../src/mldsa/IMLDSAVerifier.sol";
import {LetheWalletFactory} from "../src/LetheWalletFactory.sol";

/// @notice Deploys the Lethe Quantum Wallet stack: the Keccak-f[1600] helper (raw code), the ML-DSA-44
///         verifier, and the wallet factory. Writes deployments/<chainId>.json.
///
///   Elysium:  PRIVATE_KEY=... forge script script/Deploy.s.sol --rpc-url https://rpc.elysium.kinetiq.xyz --broadcast
///   Local:    PRIVATE_KEY=<anvil key> forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        bytes memory helperCode = vm.parseBytes(string.concat("0x", vm.trim(vm.readFile("helpers/f1600_170.hex"))));
        bytes memory init = abi.encodePacked(hex"61", uint16(helperCode.length), hex"80600e6000396000f3", hex"0000", helperCode);

        vm.startBroadcast(pk);
        address helper;
        assembly {
            helper := create(0, add(init, 32), mload(init))
        }
        require(helper != address(0), "helper deploy failed");
        MLDSA44Verifier verifier = new MLDSA44Verifier(helper); // reverts unless the helper's code hash matches
        LetheWalletFactory factory = new LetheWalletFactory(IMLDSAVerifier(address(verifier)));
        vm.stopBroadcast();

        string memory o = "deploy";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeUint(o, "startBlock", block.number);
        vm.serializeAddress(o, "keccakHelper", helper);
        vm.serializeAddress(o, "verifier", address(verifier));
        string memory json = vm.serializeAddress(o, "factory", address(factory));
        vm.writeJson(json, string.concat("deployments/", vm.toString(block.chainid), ".json"));
        console2.log("keccak helper", helper);
        console2.log("verifier     ", address(verifier));
        console2.log("factory      ", address(factory));
    }
}
