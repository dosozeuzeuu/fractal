// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IAcrossSpokePool} from "./interfaces/IAcrossSpokePool.sol";

/// @title AcrossExitForwarder
/// @notice Private bridge out without touching the vault: a private withdrawal pays the token to this
///         contract, and `forward` deposits its whole balance into Across for one fixed destination
///         (chain, recipient, output token). The destination is part of this contract's address (it is
///         created with CREATE2 by AcrossExitForwarderFactory), so the withdrawal's recipient, bound
///         into the spender's proof, already fixes where the money can go.
///
///         Anyone may call `forward` with a fresh Across quote: the money can only go to the fixed
///         recipient, and only for at least (10,000 - maxFeeBps) / 10,000 of the balance. Short
///         deadlines bound how long a bad quote can hold it up. If Across never fills, it refunds this
///         contract after the fill deadline and `forward` can be called again. If a route stops
///         working, anyone may ask for a rescue; if nothing is forwarded for RESCUE_AFTER after that,
///         anyone may send the balance to the recipient's address on this chain, so it is never
///         stranded. A forward cancels a pending rescue.
contract AcrossExitForwarder {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_FEE_BPS = 1_000; // a forwarder never accepts more than a 10% bridge fee
    uint32 public constant MAX_FILL_WINDOW = 6 hours;
    uint32 public constant MAX_EXCLUSIVITY = 10 minutes; // Across reads small values as an offset from now
    uint256 public constant RESCUE_AFTER = 14 days;

    IAcrossSpokePool public immutable spokePool;
    IERC20 public immutable token;
    uint256 public immutable destinationChainId;
    address public immutable recipient;
    address public immutable outputToken;
    uint256 public immutable maxFeeBps;

    uint64 public rescueRequestedAt;

    event Forwarded(uint256 amount, uint256 outputAmount);
    event RescueRequested(uint256 requestedAt);
    event Rescued(uint256 amount);

    error BadDestination();
    error Empty();
    error BadQuote();
    error TooEarly();

    constructor(
        IAcrossSpokePool spokePool_,
        IERC20 token_,
        uint256 destinationChainId_,
        address recipient_,
        address outputToken_,
        uint256 maxFeeBps_
    ) {
        if (
            destinationChainId_ == 0 || destinationChainId_ == block.chainid || recipient_ == address(0)
                || outputToken_ == address(0) || maxFeeBps_ > MAX_FEE_BPS
        ) revert BadDestination();
        spokePool = spokePool_;
        token = token_;
        destinationChainId = destinationChainId_;
        recipient = recipient_;
        outputToken = outputToken_;
        maxFeeBps = maxFeeBps_;
    }

    /// @notice Deposits the whole balance into Across for the fixed destination. The quote fields come
    ///         from Across's suggested-fees API; `exclusivityDeadline` is an offset in seconds.
    function forward(
        uint256 outputAmount,
        address exclusiveRelayer,
        uint32 quoteTimestamp,
        uint32 fillDeadline,
        uint32 exclusivityDeadline
    ) external returns (uint256 amount) {
        amount = token.balanceOf(address(this));
        if (amount == 0) revert Empty();
        if (
            outputAmount == 0 || outputAmount > amount || outputAmount * 10_000 < amount * (10_000 - maxFeeBps)
                || fillDeadline <= block.timestamp || fillDeadline > block.timestamp + MAX_FILL_WINDOW
                || exclusivityDeadline > MAX_EXCLUSIVITY || (exclusivityDeadline == 0) != (exclusiveRelayer == address(0))
        ) revert BadQuote();
        rescueRequestedAt = 0;
        token.forceApprove(address(spokePool), amount);
        // The forwarder is the depositor, so an unfilled deposit is refunded here.
        spokePool.depositV3(
            address(this),
            recipient,
            address(token),
            outputToken,
            amount,
            outputAmount,
            destinationChainId,
            exclusiveRelayer,
            quoteTimestamp,
            fillDeadline,
            exclusivityDeadline,
            ""
        );
        emit Forwarded(amount, outputAmount);
    }

    /// @notice Starts the rescue clock. Only does something when there is a balance to rescue.
    function requestRescue() external {
        if (token.balanceOf(address(this)) == 0) revert Empty();
        if (rescueRequestedAt == 0) {
            rescueRequestedAt = uint64(block.timestamp);
            emit RescueRequested(block.timestamp);
        }
    }

    /// @notice RESCUE_AFTER after a rescue request with no forward since, sends the balance to the
    ///         recipient's address on this chain.
    function rescue() external returns (uint256 amount) {
        if (rescueRequestedAt == 0 || block.timestamp < rescueRequestedAt + RESCUE_AFTER) revert TooEarly();
        amount = token.balanceOf(address(this));
        if (amount == 0) revert Empty();
        rescueRequestedAt = 0;
        token.safeTransfer(recipient, amount);
        emit Rescued(amount);
    }
}

/// @title AcrossExitForwarderFactory
/// @notice Gives every destination its AcrossExitForwarder address before anything is deployed (the
///         app withdraws to it), deploys it on first use, and forwards in one call.
contract AcrossExitForwarderFactory {
    IAcrossSpokePool public immutable spokePool;
    IERC20 public immutable token;

    event ForwarderDeployed(address indexed forwarder, uint256 destinationChainId, address recipient, address outputToken, uint256 maxFeeBps);

    constructor(IAcrossSpokePool spokePool_, IERC20 token_) {
        spokePool = spokePool_;
        token = token_;
    }

    function forwarderAddress(uint256 destinationChainId, address recipient, address outputToken, uint256 maxFeeBps)
        public
        view
        returns (address)
    {
        bytes32 h = keccak256(
            abi.encodePacked(
                bytes1(0xff),
                address(this),
                bytes32(0),
                keccak256(_initCode(destinationChainId, recipient, outputToken, maxFeeBps))
            )
        );
        return address(uint160(uint256(h)));
    }

    function deploy(uint256 destinationChainId, address recipient, address outputToken, uint256 maxFeeBps)
        public
        returns (AcrossExitForwarder f)
    {
        address a = forwarderAddress(destinationChainId, recipient, outputToken, maxFeeBps);
        if (a.code.length != 0) return AcrossExitForwarder(a);
        f = new AcrossExitForwarder{salt: bytes32(0)}(spokePool, token, destinationChainId, recipient, outputToken, maxFeeBps);
        emit ForwarderDeployed(address(f), destinationChainId, recipient, outputToken, maxFeeBps);
    }

    /// @notice Deploys the destination's forwarder if needed and forwards its balance.
    function forward(
        uint256 destinationChainId,
        address recipient,
        address outputToken,
        uint256 maxFeeBps,
        uint256 outputAmount,
        address exclusiveRelayer,
        uint32 quoteTimestamp,
        uint32 fillDeadline,
        uint32 exclusivityDeadline
    ) external returns (uint256) {
        return deploy(destinationChainId, recipient, outputToken, maxFeeBps).forward(
            outputAmount, exclusiveRelayer, quoteTimestamp, fillDeadline, exclusivityDeadline
        );
    }

    function _initCode(uint256 destinationChainId, address recipient, address outputToken, uint256 maxFeeBps)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodePacked(
            type(AcrossExitForwarder).creationCode,
            abi.encode(spokePool, token, destinationChainId, recipient, outputToken, maxFeeBps)
        );
    }
}
