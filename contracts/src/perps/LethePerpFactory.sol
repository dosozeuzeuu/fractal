// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LethePerpAccount} from "./LethePerpAccount.sol";

/// @title LethePerpFactory
/// @notice Creates Lethe perp accounts (minimal proxies of one LethePerpAccount implementation) at
///         an address fixed by the owner key: `accountAddress(owner)`. The app derives a fresh
///         one-time owner key per position, so the pool can pay margin to the account's address in a
///         private exit before the account exists. Creating an account is permissionless and
///         harmless: it can only ever be owned by `owner`.
contract LethePerpFactory {
    address public immutable implementation;

    event AccountCreated(address indexed account, address indexed owner);

    constructor(IERC20 feeToken) {
        implementation = address(new LethePerpAccount(feeToken, address(this)));
    }

    /// @notice The account address for a one-time owner key (whether or not it exists yet).
    function accountAddress(address owner) public view returns (address) {
        return Clones.predictDeterministicAddress(implementation, _salt(owner));
    }

    /// @notice Creates the account for `owner` if it does not exist yet. Returns its address.
    function createAccount(address owner) public returns (address account) {
        account = accountAddress(owner);
        if (account.code.length == 0) {
            Clones.cloneDeterministic(implementation, _salt(owner));
            LethePerpAccount(payable(account)).initialize(owner);
            emit AccountCreated(account, owner);
        }
    }

    /// @notice Creates the account if needed and runs its first signed batch, in one transaction.
    ///         The batch's fee goes to the caller.
    function createAndExecute(
        address owner,
        LethePerpAccount.Call[] calldata calls,
        uint256 deadline,
        uint256 fee,
        bytes calldata signature
    ) external payable returns (address account) {
        account = createAccount(owner);
        LethePerpAccount(payable(account)).executeFromFactory{value: msg.value}(calls, deadline, fee, signature, msg.sender);
    }

    function _salt(address owner) internal pure returns (bytes32) {
        return keccak256(abi.encode(owner));
    }
}
