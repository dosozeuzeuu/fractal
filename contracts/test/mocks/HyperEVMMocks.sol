// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Stand-ins for the deploy page's browser test: Circle's CoreDepositWallet (records that the
///      depositor now has a HyperCore account) and the coreUserExists precompile (0x...0810).
contract MockCoreDepositWalletForPage {
    IERC20 constant USDC = IERC20(0xb88339CB7199b77E23DB6E890353E22632Ba630f);
    mapping(address => bool) public created;

    function deposit(uint256 amount, uint32) external {
        require(USDC.transferFrom(msg.sender, address(this), amount), "transfer");
        require(amount >= 1e6, "too small");
        created[msg.sender] = true;
    }
}

contract MockCoreUserExists {
    fallback(bytes calldata data) external returns (bytes memory) {
        address a = abi.decode(data, (address));
        return abi.encode(MockCoreDepositWalletForPage(0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24).created(a));
    }
}
