// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";

interface IWETHLike {
    function deposit() external payable;
    function withdraw(uint256) external;
}

/// @dev Ramses V3 SwapRouter: Uniswap v3's router with pools keyed by tick spacing instead of fee.
///      On Elysium at 0x0B4478e810D48B5882D4019D435A2f864Bab4F39 (exactInputSingle selector 0xa026383e).
interface IRamsesSwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        int24 tickSpacing;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title RamsesV3Adapter
/// @notice Swaps through one Ramses V3 pool for the vault. Native HYPE is wrapped to WHYPE on the way
///         in and unwrapped on the way out. `data` is abi.encode(int24 tickSpacing): the pool is the
///         Ramses pool for (tokenIn, tokenOut, tickSpacing). Holds no funds between calls; only the
///         vault may call it.
contract RamsesV3Adapter is ISwapAdapter {
    using SafeERC20 for IERC20;

    IRamsesSwapRouter public immutable router;
    IWETHLike public immutable weth;
    address public immutable vault;

    error OnlyVault();
    error BadValue();
    error BadPath();
    error TransferFailed();

    constructor(IRamsesSwapRouter router_, IWETHLike weth_, address vault_) {
        router = router_;
        weth = weth_;
        vault = vault_;
    }

    receive() external payable {
        if (msg.sender != address(weth)) revert TransferFailed();
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, bytes calldata data)
        external
        payable
        returns (uint256 amountOut)
    {
        if (msg.sender != vault) revert OnlyVault();
        if (data.length != 32) revert BadPath();
        int24 tickSpacing = abi.decode(data, (int24));
        if (tickSpacing <= 0) revert BadPath();
        address inToken = tokenIn == address(0) ? address(weth) : tokenIn;
        address outToken = tokenOut == address(0) ? address(weth) : tokenOut;
        if (inToken == outToken) revert BadPath();
        if (tokenIn == address(0)) {
            if (msg.value != amountIn) revert BadValue();
            weth.deposit{value: amountIn}();
        } else if (msg.value != 0) {
            revert BadValue();
        }

        IERC20(inToken).forceApprove(address(router), amountIn);
        amountOut = router.exactInputSingle(
            IRamsesSwapRouter.ExactInputSingleParams({
                tokenIn: inToken,
                tokenOut: outToken,
                tickSpacing: tickSpacing,
                recipient: address(this),
                deadline: block.timestamp,
                amountIn: amountIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );
        IERC20(inToken).forceApprove(address(router), 0);

        if (tokenOut == address(0)) {
            weth.withdraw(amountOut);
            (bool ok,) = vault.call{value: amountOut}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(outToken).safeTransfer(vault, amountOut);
        }
    }
}
