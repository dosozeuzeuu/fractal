// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";

interface IWETHv4 {
    function deposit() external payable;
    function withdraw(uint256) external;
}

/// @dev Uniswap v4 pool identity. Currency address(0) is the chain's native token.
struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified; // negative = exact input
    uint160 sqrtPriceLimitX96;
}

/// @dev The parts of Uniswap v4's PoolManager this adapter uses (v4-core). On Elysium at
///      0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1.
interface IPoolManagerV4 {
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData)
        external
        returns (int256 swapDelta);
    function sync(address currency) external;
    function settle() external payable returns (uint256 paid);
    function take(address currency, address to, uint256 amount) external;
}

/// @title UniswapV4Adapter
/// @notice Swaps through one Uniswap v4 pool for the vault, directly against the PoolManager.
///         `data` is abi.encode(PoolKey). The vault's native token (address(0)) trades in pools whose
///         currency0 is native, or in WHYPE pools (wrapped on the way in, unwrapped on the way out).
///         The pool's hooks run as in any swap; whatever they do, the vault only accepts the output it
///         measures and refunds the note if the swap fails. Input a pool does not take (a partial fill)
///         goes back to the vault. Holds no funds between calls; only the vault may call `swap`.
contract UniswapV4Adapter is ISwapAdapter {
    using SafeERC20 for IERC20;

    uint160 internal constant MIN_SQRT_PRICE = 4295128739;
    uint160 internal constant MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342;

    IPoolManagerV4 public immutable poolManager;
    IWETHv4 public immutable weth;
    address public immutable vault;

    bool private transient swapping;

    error OnlyVault();
    error OnlyPoolManager();
    error BadValue();
    error BadPool();
    error BadDelta();
    error TooLittleReceived();
    error TransferFailed();

    constructor(IPoolManagerV4 poolManager_, IWETHv4 weth_, address vault_) {
        poolManager = poolManager_;
        weth = weth_;
        vault = vault_;
    }

    receive() external payable {
        if (msg.sender != address(poolManager) && msg.sender != address(weth)) revert TransferFailed();
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, bytes calldata data)
        external
        payable
        returns (uint256 amountOut)
    {
        if (msg.sender != vault) revert OnlyVault();
        if (data.length != 160) revert BadPool();
        PoolKey memory key = abi.decode(data, (PoolKey));
        if (tokenIn == tokenOut || amountIn == 0 || amountIn > uint256(uint128(type(int128).max))) revert BadValue();
        address cin = _currency(key, tokenIn);
        address cout = _currency(key, tokenOut);
        if (!((cin == key.currency0 && cout == key.currency1) || (cin == key.currency1 && cout == key.currency0))) {
            revert BadPool();
        }

        if (tokenIn == address(0)) {
            if (msg.value != amountIn) revert BadValue();
            if (cin == address(weth)) weth.deposit{value: amountIn}();
        } else if (msg.value != 0) {
            revert BadValue();
        }

        swapping = true;
        (uint256 paid, uint256 got) = abi.decode(
            poolManager.unlock(abi.encode(key, cin == key.currency0, amountIn, cin, cout)), (uint256, uint256)
        );
        swapping = false;
        if (got < minOut || got == 0) revert TooLittleReceived();

        // Input the pool did not take goes back to the vault, then the output.
        if (paid < amountIn) _pay(tokenIn, cin, amountIn - paid);
        _pay(tokenOut, cout, got);
        return got;
    }

    /// @dev Called by the PoolManager inside `unlock`, only while this adapter is swapping.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || !swapping) revert OnlyPoolManager();
        (PoolKey memory key, bool zeroForOne, uint256 amountIn, address cin, address cout) =
            abi.decode(data, (PoolKey, bool, uint256, address, address));

        int256 delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_PRICE + 1 : MAX_SQRT_PRICE - 1
            }),
            ""
        );
        // BalanceDelta: amount0 in the high 128 bits, amount1 in the low 128 bits, from this caller's side.
        int128 d0 = int128(delta >> 128);
        int128 d1 = int128(delta);
        (int128 dIn, int128 dOut) = zeroForOne ? (d0, d1) : (d1, d0);
        if (dIn > 0 || dOut < 0) revert BadDelta();
        uint256 paid = uint256(uint128(-dIn));
        uint256 got = uint256(uint128(dOut));
        if (paid > amountIn) revert BadDelta();

        if (paid > 0) {
            if (cin == address(0)) {
                poolManager.settle{value: paid}();
            } else {
                poolManager.sync(cin);
                IERC20(cin).safeTransfer(address(poolManager), paid);
                poolManager.settle();
            }
        }
        if (got > 0) poolManager.take(cout, address(this), got);
        return abi.encode(paid, got);
    }

    /// @dev The pool currency that carries `token` for the vault.
    function _currency(PoolKey memory key, address token) internal view returns (address) {
        if (token != address(0)) {
            if (token != key.currency0 && token != key.currency1) revert BadPool();
            return token;
        }
        if (key.currency0 == address(0)) return address(0);
        if (key.currency0 == address(weth) || key.currency1 == address(weth)) return address(weth);
        revert BadPool();
    }

    /// @dev Sends `amount` of the vault's `token` (held here as pool currency `c`) to the vault.
    function _pay(address token, address c, uint256 amount) internal {
        if (token == address(0)) {
            if (c == address(weth)) weth.withdraw(amount);
            (bool ok,) = vault.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(token).safeTransfer(vault, amount);
        }
    }
}
