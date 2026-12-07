// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title LethePerpAccount
/// @notice A single-use trading account for Lethe private perps on HyperEVM. One account per
///         position: the Lethe Black Pool pays margin to it in a private exit, and it trades on
///         Hyperliquid as its own HyperCore user (CoreWriter actions run as the calling contract).
///         When the position is closed, its USDC is deposited back into the pool as a new private
///         note. Nothing on-chain links the account to the wallet whose notes paid for it.
///
///         The account does only one thing: run a batch of calls signed by its owner, a one-time
///         secp256k1 key the Lethe app derives from the user's Lethe keys. It holds no Hyperliquid
///         logic of its own; the app builds the calls (CoreWriter actions, the USDC deposit to
///         HyperCore, the deposit back into the pool), so the flow can follow HyperCore's real
///         behaviour without redeploying anything.
///
///         Anyone may submit a signed batch and pays the gas; the signed `fee` (in `feeToken`,
///         USDC) goes to the submitter. Batches are ordered by `nonce` and expire at `deadline`.
///
///         Accounts are minimal proxies (EIP-1167) of one implementation, created by
///         LethePerpFactory at an address fixed by the owner, so the pool can pay an account before
///         it exists.
contract LethePerpAccount {
    using SafeERC20 for IERC20;

    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    bytes32 public constant EXECUTE_TYPEHASH =
        keccak256("Execute(bytes32 callsHash,uint256 nonce,uint256 deadline,uint256 fee)");
    bytes32 internal constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant NAME_HASH = keccak256("Lethe Perp Account");
    bytes32 internal constant VERSION_HASH = keccak256("1");

    /// @notice Token the submitter's fee is paid in (USDC on HyperEVM).
    IERC20 public immutable feeToken;
    /// @notice The only address allowed to initialize an account (and to submit with a fee payee).
    address public immutable factory;

    /// @notice The one-time key that signs this account's batches.
    address public owner;
    /// @notice Number of batches run so far; the next batch must be signed over this value.
    uint256 public nonce;

    event Executed(uint256 indexed nonce, address indexed payee, uint256 fee);

    error AlreadyInitialized();
    error OnlyFactory();
    error ZeroOwner();
    error Expired();
    error BadSignature();
    error CallFailed(uint256 index, bytes reason);

    constructor(IERC20 feeToken_, address factory_) {
        feeToken = feeToken_;
        factory = factory_;
        // The implementation itself can never be initialized or used.
        owner = address(0xdead);
    }

    /// @notice Sets the owner. Called once by the factory, in the same transaction as the clone.
    function initialize(address owner_) external {
        if (msg.sender != factory) revert OnlyFactory();
        if (owner != address(0)) revert AlreadyInitialized();
        if (owner_ == address(0)) revert ZeroOwner();
        owner = owner_;
    }

    /// @notice Runs a batch signed by the owner. The fee goes to the caller.
    function execute(Call[] calldata calls, uint256 deadline, uint256 fee, bytes calldata signature)
        external
        payable
    {
        _execute(calls, deadline, fee, signature, msg.sender);
    }

    /// @notice Same as `execute`, for the factory's create-and-execute path: the fee goes to `payee`,
    ///         the account that called the factory.
    function executeFromFactory(
        Call[] calldata calls,
        uint256 deadline,
        uint256 fee,
        bytes calldata signature,
        address payee
    ) external payable {
        if (msg.sender != factory) revert OnlyFactory();
        _execute(calls, deadline, fee, signature, payee);
    }

    function _execute(Call[] calldata calls, uint256 deadline, uint256 fee, bytes calldata signature, address payee)
        internal
    {
        if (block.timestamp > deadline) revert Expired();
        uint256 n = nonce;
        bytes32 digest = executeDigest(calls, n, deadline, fee);
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer != owner || signer == address(0)) revert BadSignature();
        nonce = n + 1; // before any external call: a batch can run only once

        if (fee != 0) feeToken.safeTransfer(payee, fee);
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory reason) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) revert CallFailed(i, reason);
        }
        emit Executed(n, payee, fee);
    }

    /// @notice EIP-712 digest the owner signs for a batch.
    function executeDigest(Call[] calldata calls, uint256 nonce_, uint256 deadline, uint256 fee)
        public
        view
        returns (bytes32)
    {
        bytes32 structHash = keccak256(abi.encode(EXECUTE_TYPEHASH, keccak256(abi.encode(calls)), nonce_, deadline, fee));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    /// @notice EIP-712 domain: "Lethe Perp Account", version "1", this chain, this account.
    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)));
    }

    /// @notice Accepts HYPE: from the pool (a HYPE exit), from HyperCore withdrawals, or sent along
    ///         with a batch to fund HyperCore gas.
    receive() external payable {}
}
