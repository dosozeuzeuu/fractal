// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";

/// @dev Arbitrum's ArbSys precompile, present on every Orbit chain at address 100.
interface IArbSys {
    function withdrawEth(address destination) external payable returns (uint256);
}

/// @title OrbitBridgeAdapter
/// @notice Private bridge out over an Orbit chain's canonical bridge: the vault sends native gas
///         token from a private balance here, and this adapter withdraws it through ArbSys to
///         `destination` on the parent chain (for Elysium: HYPE to HyperEVM). On-chain the sender is
///         this adapter, called by the vault; nothing names the wallet whose notes were spent.
///
///         The withdrawal becomes claimable on the parent chain once the rollup confirms it; anyone
///         can then execute it through the parent chain's Outbox, and the value goes to `destination`.
///         `destination` must be able to receive the native token there (a wallet, not a contract that
///         rejects it). `data` is abi.encode(address destination), bound into the spender's proof.
///         Uses the vault's ISwapAdapter call shape with tokenIn = tokenOut = native; holds no funds.
contract OrbitBridgeAdapter is ISwapAdapter {
    IArbSys public constant ARB_SYS = IArbSys(address(100));
    address public immutable vault;

    error OnlyVault();
    error BadBridge();

    constructor(address vault_) {
        vault = vault_;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256, bytes calldata data)
        external
        payable
        returns (uint256)
    {
        if (msg.sender != vault) revert OnlyVault();
        if (tokenIn != address(0) || tokenOut != address(0) || msg.value != amountIn || amountIn == 0) revert BadBridge();
        if (data.length != 32) revert BadBridge();
        address destination = abi.decode(data, (address));
        if (destination == address(0)) revert BadBridge();
        return ARB_SYS.withdrawEth{value: amountIn}(destination);
    }
}
