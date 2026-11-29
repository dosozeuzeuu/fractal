// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolKey, SwapParams} from "../../src/adapters/UniswapV4Adapter.sol";
import {IRamsesSwapRouter} from "../../src/adapters/RamsesV3Adapter.sol";

/// @dev WETH9-style wrapped native token with full ERC-20 (approve/transferFrom).
contract MockWETH9 is ERC20 {
    constructor() ERC20("Wrapped HYPE", "WHYPE") {}

    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        _burn(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "weth: send");
    }

    receive() external payable {
        _mint(msg.sender, msg.value);
    }
}

interface IUnlockCallback {
    function unlockCallback(bytes calldata data) external returns (bytes memory);
}

/// @dev Uniswap v4 PoolManager stand-in with flash accounting: a swap fills `fillBps` of the input at
///      `num/den` output per input, and `unlock` reverts unless every delta is settled.
contract MockPoolManager {
    uint256 public num = 2;
    uint256 public den = 1;
    uint256 public fillBps = 10_000;
    bool public unlocked;
    address public synced;
    uint256 public syncedReserve;
    mapping(address => int256) public delta; // per currency, from the locker's side (negative = owed)
    int256 public lastAmountSpecified;
    bool public lastZeroForOne;

    error NotUnlocked();
    error AlreadyUnlocked();
    error Unsettled();

    function setRate(uint256 num_, uint256 den_, uint256 fillBps_) external {
        num = num_;
        den = den_;
        fillBps = fillBps_;
    }

    function unlock(bytes calldata data) external returns (bytes memory r) {
        if (unlocked) revert AlreadyUnlocked();
        unlocked = true;
        r = IUnlockCallback(msg.sender).unlockCallback(data);
        unlocked = false;
        // Every currency touched must net to zero.
        if (delta[address(0)] != 0) revert Unsettled();
        if (synced != address(0) && delta[synced] != 0) revert Unsettled();
    }

    function swap(PoolKey memory key, SwapParams memory p, bytes calldata) external returns (int256) {
        if (!unlocked) revert NotUnlocked();
        lastAmountSpecified = p.amountSpecified;
        lastZeroForOne = p.zeroForOne;
        uint256 amountIn = uint256(-p.amountSpecified) * fillBps / 10_000;
        uint256 amountOut = amountIn * num / den;
        (address cin, address cout) = p.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        delta[cin] -= int256(amountIn);
        delta[cout] += int256(amountOut);
        _touch(cin);
        _touch(cout);
        int128 dIn = -int128(int256(amountIn));
        int128 dOut = int128(int256(amountOut));
        (int128 a0, int128 a1) = p.zeroForOne ? (dIn, dOut) : (dOut, dIn);
        return (int256(a0) << 128) | int256(uint256(uint128(a1)));
    }

    address[] internal touched;

    function _touch(address c) internal {
        for (uint256 i = 0; i < touched.length; i++) if (touched[i] == c) return;
        touched.push(c);
    }

    function sync(address currency) external {
        synced = currency;
        syncedReserve = IERC20(currency).balanceOf(address(this));
    }

    function settle() external payable returns (uint256 paid) {
        if (!unlocked) revert NotUnlocked();
        if (msg.value > 0) {
            paid = msg.value;
            delta[address(0)] += int256(paid);
        } else {
            paid = IERC20(synced).balanceOf(address(this)) - syncedReserve;
            delta[synced] += int256(paid);
            syncedReserve += paid;
        }
    }

    function take(address currency, address to, uint256 amount) external {
        if (!unlocked) revert NotUnlocked();
        delta[currency] -= int256(amount);
        if (currency == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            require(ok, "pm: send");
        } else {
            IERC20(currency).transfer(to, amount);
        }
    }

    receive() external payable {}
}

/// @dev Ramses V3 SwapRouter stand-in: pulls tokenIn, pays `num/den` of tokenOut, remembers the call.
contract MockRamsesRouter {
    uint256 public num = 3;
    uint256 public den = 1;
    int24 public lastTickSpacing;
    uint256 public lastDeadline;

    function exactInputSingle(IRamsesSwapRouter.ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        lastTickSpacing = p.tickSpacing;
        lastDeadline = p.deadline;
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        out = p.amountIn * num / den;
        require(out >= p.amountOutMinimum, "Too little received");
        IERC20(p.tokenOut).transfer(p.recipient, out);
    }
}

/// @dev ArbSys precompile stand-in (etched at address 100): records withdrawals.
contract MockArbSys {
    address public lastDestination;
    uint256 public lastValue;
    address public lastCaller;
    uint256 public count;

    function withdrawEth(address destination) external payable returns (uint256) {
        lastDestination = destination;
        lastValue = msg.value;
        lastCaller = msg.sender;
        return count++;
    }
}
