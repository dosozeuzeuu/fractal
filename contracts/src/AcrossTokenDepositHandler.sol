// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IAcrossMessageHandler} from "./interfaces/IAcrossSpokePool.sol";

interface ITokenShieldVault {
    function shieldToken(address token, uint256 amount, uint256 stub, bytes calldata ciphertext) external;
}

/// @title AcrossTokenDepositHandler
/// @notice Private bridge in for an ERC-20 (USDC on HyperEVM). Someone deposits the token into Across
///         on another chain with this contract as the recipient and `message = abi.encode(stub,
///         ciphertext)`. When a relayer fills on this chain, the SpokePool sends the token here and
///         calls this handler, which shields exactly the filled amount into the vault as the
///         depositor's note. On this chain the vault sees the handler as the shielder: the depositor's
///         address here never appears.
///
///         The app builds the note for the deposit's `outputAmount`, which is what an Across fill
///         delivers. If shielding fails (vault paused, cap reached), the call reverts, the fill fails,
///         and Across refunds the depositor on the origin chain after the fill deadline.
///         Holds nothing between calls.
contract AcrossTokenDepositHandler is IAcrossMessageHandler {
    using SafeERC20 for IERC20;

    address public immutable spokePool;
    IERC20 public immutable token;
    ITokenShieldVault public immutable vault;

    error OnlySpokePool();
    error BadToken();
    error ZeroAddress();

    constructor(address spokePool_, IERC20 token_, ITokenShieldVault vault_) {
        if (spokePool_ == address(0) || address(token_) == address(0) || address(vault_) == address(0)) revert ZeroAddress();
        spokePool = spokePool_;
        token = token_;
        vault = vault_;
    }

    function handleV3AcrossMessage(address tokenSent, uint256 amount, address, bytes calldata message) external {
        if (msg.sender != spokePool) revert OnlySpokePool();
        if (tokenSent != address(token)) revert BadToken();
        (uint256 stub, bytes memory ciphertext) = abi.decode(message, (uint256, bytes));
        token.forceApprove(address(vault), amount);
        vault.shieldToken(address(token), amount, stub, ciphertext);
    }
}
