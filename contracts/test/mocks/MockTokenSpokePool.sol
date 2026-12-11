// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAcrossMessageHandler} from "../../src/interfaces/IAcrossSpokePool.sol";

/// @dev Across SpokePool stand-in for ERC-20 routes: depositV3 pulls the input token and records the
///      arguments; `fill` plays a relayer on this chain (token to the recipient, then the message call);
///      `refund` plays an expired deposit's refund to its depositor.
contract MockTokenSpokePool {
    // The last deposit, field by field (a 12-field struct getter is too deep for the legacy pipeline).
    address public depositor;
    address public recipient;
    address public inputToken;
    address public outputToken;
    uint256 public inputAmount;
    uint256 public outputAmount;
    uint256 public destinationChainId;
    address public exclusiveRelayer;
    uint256 public deposits;

    /// @dev SpokePool.depositV3's selector and layout, parsed by hand (a 12-argument decoder is too
    ///      deep for the legacy pipeline).
    fallback() external payable {
        require(msg.sig == bytes4(keccak256(
            "depositV3(address,address,address,address,uint256,uint256,uint256,address,uint32,uint32,uint32,bytes)"
        )), "unknown call");
        require(msg.value == 0, "no native");
        IERC20(address(uint160(_arg(2)))).transferFrom(msg.sender, address(this), _arg(4));
        depositor = address(uint160(_arg(0)));
        recipient = address(uint160(_arg(1)));
        inputToken = address(uint160(_arg(2)));
        outputToken = address(uint160(_arg(3)));
        inputAmount = _arg(4);
        outputAmount = _arg(5);
        destinationChainId = _arg(6);
        exclusiveRelayer = address(uint160(_arg(7)));
        deposits++;
    }

    function _arg(uint256 i) internal pure returns (uint256 v) {
        v = uint256(bytes32(msg.data[4 + i * 32:4 + i * 32 + 32]));
    }

    function fill(address token, address recipient, uint256 amount, bytes calldata message) external {
        IERC20(token).transferFrom(msg.sender, recipient, amount);
        IAcrossMessageHandler(recipient).handleV3AcrossMessage(token, amount, msg.sender, message);
    }

    function refund(address token, address to, uint256 amount) external {
        IERC20(token).transfer(to, amount);
    }
}
