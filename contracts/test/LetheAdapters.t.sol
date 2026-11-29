// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockWETH9, MockPoolManager, MockRamsesRouter, MockArbSys} from "./mocks/MockDexV4.sol";
import {UniswapV4Adapter, IPoolManagerV4, IWETHv4, PoolKey} from "../src/adapters/UniswapV4Adapter.sol";
import {RamsesV3Adapter, IRamsesSwapRouter, IWETHLike} from "../src/adapters/RamsesV3Adapter.sol";
import {OrbitBridgeAdapter} from "../src/adapters/OrbitBridgeAdapter.sol";

/// @notice Unit tests for Lethe's Elysium adapters. This test contract plays the vault.
contract LetheAdaptersTest is Test {
    address constant NATIVE = address(0);
    MockWETH9 weth;
    MockERC20 meme;
    MockPoolManager pm;
    MockRamsesRouter ramses;
    UniswapV4Adapter v4;
    RamsesV3Adapter rv3;
    OrbitBridgeAdapter orbit;
    address stranger = makeAddr("stranger");

    receive() external payable {}

    function setUp() public {
        weth = new MockWETH9();
        meme = new MockERC20("Meme", "MEME", 18);
        pm = new MockPoolManager();
        ramses = new MockRamsesRouter();
        v4 = new UniswapV4Adapter(IPoolManagerV4(address(pm)), IWETHv4(address(weth)), address(this));
        rv3 = new RamsesV3Adapter(IRamsesSwapRouter(address(ramses)), IWETHLike(address(weth)), address(this));
        orbit = new OrbitBridgeAdapter(address(this));
        // Liquidity for the mocks.
        meme.mint(address(pm), 1_000_000 ether);
        meme.mint(address(ramses), 1_000_000 ether);
        vm.deal(address(pm), 1_000 ether);
        vm.deal(address(this), 1_000 ether);
        weth.deposit{value: 100 ether}();
        weth.transfer(address(pm), 50 ether);
        weth.transfer(address(ramses), 50 ether);
        vm.etch(address(100), address(new MockArbSys()).code);
    }

    function _nativeKey() internal view returns (PoolKey memory) {
        return PoolKey(NATIVE, address(meme), 3000, 60, address(0));
    }

    function _wethKey() internal view returns (PoolKey memory k) {
        (address a, address b) = address(weth) < address(meme) ? (address(weth), address(meme)) : (address(meme), address(weth));
        k = PoolKey(a, b, 100, 1, address(0xB00C));
    }

    // ------------------------------------------------------------- Uniswap v4

    function test_v4_buyFromNativePool() public {
        uint256 before = meme.balanceOf(address(this));
        uint256 out = v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1.9 ether, abi.encode(_nativeKey()));
        assertEq(out, 2 ether);
        assertEq(meme.balanceOf(address(this)) - before, 2 ether);
        assertTrue(pm.lastZeroForOne(), "native is currency0");
        assertEq(pm.lastAmountSpecified(), -1 ether, "exact input");
        assertEq(address(v4).balance, 0);
        assertEq(meme.balanceOf(address(v4)), 0);
    }

    function test_v4_sellIntoNativePool() public {
        meme.mint(address(this), 10 ether);
        meme.transfer(address(v4), 10 ether); // the vault sends the input first
        uint256 before = address(this).balance;
        uint256 out = v4.swap(address(meme), NATIVE, 10 ether, 1, abi.encode(_nativeKey()));
        assertEq(out, 20 ether);
        assertEq(address(this).balance - before, 20 ether);
        assertFalse(pm.lastZeroForOne());
    }

    function test_v4_nativeTradesInWhypePools() public {
        PoolKey memory k = _wethKey();
        uint256 out = v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(k));
        assertEq(out, 2 ether);
        assertEq(pm.lastZeroForOne(), k.currency0 == address(weth));
        // And back to native: WHYPE out is unwrapped for the vault.
        meme.mint(address(this), 4 ether);
        meme.transfer(address(v4), 4 ether);
        uint256 before = address(this).balance;
        v4.swap(address(meme), NATIVE, 4 ether, 1, abi.encode(k));
        assertEq(address(this).balance - before, 8 ether);
        assertEq(weth.balanceOf(address(v4)), 0);
    }

    function test_v4_partialFillReturnsTheRest() public {
        pm.setRate(2, 1, 6_000); // the pool takes 60% of the input
        uint256 before = address(this).balance;
        uint256 out = v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(_nativeKey()));
        assertEq(out, 1.2 ether);
        assertEq(before - address(this).balance, 0.6 ether, "unused input came back");
        // Same through a WHYPE pool: the leftover is unwrapped.
        before = address(this).balance;
        v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(_wethKey()));
        assertEq(before - address(this).balance, 0.6 ether);
        assertEq(weth.balanceOf(address(v4)), 0);
    }

    function test_v4_minOutAndPoolChecks() public {
        vm.expectRevert(UniswapV4Adapter.TooLittleReceived.selector);
        v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 2.1 ether, abi.encode(_nativeKey()));

        MockERC20 other = new MockERC20("Other", "O", 18);
        vm.expectRevert(UniswapV4Adapter.BadPool.selector); // token not in the pool
        v4.swap{value: 1 ether}(NATIVE, address(other), 1 ether, 1, abi.encode(_nativeKey()));

        PoolKey memory noNative = PoolKey(address(meme), address(other), 3000, 60, address(0));
        vm.expectRevert(UniswapV4Adapter.BadPool.selector); // native needs a native or WHYPE pool
        v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(noNative));

        vm.expectRevert(UniswapV4Adapter.BadValue.selector);
        v4.swap{value: 0.5 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(_nativeKey()));

        vm.expectRevert(UniswapV4Adapter.BadPool.selector);
        v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(uint24(3000)));
    }

    function test_v4_guards() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        vm.expectRevert(UniswapV4Adapter.OnlyVault.selector);
        v4.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(_nativeKey()));

        // The callback only runs inside the adapter's own swap.
        vm.prank(address(pm));
        vm.expectRevert(UniswapV4Adapter.OnlyPoolManager.selector);
        v4.unlockCallback(abi.encode(_nativeKey(), true, uint256(1), NATIVE, address(meme)));
        vm.prank(stranger);
        vm.expectRevert(UniswapV4Adapter.OnlyPoolManager.selector);
        v4.unlockCallback("");

        vm.prank(stranger);
        (bool ok,) = address(v4).call{value: 0}("");
        assertFalse(ok, "refuses stray native");
    }

    // --------------------------------------------------------------- Ramses v3

    function test_ramses_buyAndSell() public {
        uint256 out = rv3.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(int24(50)));
        assertEq(out, 3 ether);
        assertEq(meme.balanceOf(address(this)), 3 ether);
        assertEq(ramses.lastTickSpacing(), 50);
        assertEq(ramses.lastDeadline(), block.timestamp);

        meme.transfer(address(rv3), 3 ether);
        uint256 before = address(this).balance;
        out = rv3.swap(address(meme), NATIVE, 3 ether, 1, abi.encode(int24(50)));
        assertEq(out, 9 ether);
        assertEq(address(this).balance - before, 9 ether, "WHYPE unwrapped");
        assertEq(meme.allowance(address(rv3), address(ramses)), 0);
        assertEq(weth.balanceOf(address(rv3)), 0);
    }

    function test_ramses_checks() public {
        vm.expectRevert(RamsesV3Adapter.BadPath.selector);
        rv3.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, abi.encode(int24(0)));
        vm.expectRevert(RamsesV3Adapter.BadPath.selector);
        rv3.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 1, "");
        vm.expectRevert(RamsesV3Adapter.BadPath.selector);
        rv3.swap{value: 1 ether}(NATIVE, address(weth), 1 ether, 1, abi.encode(int24(1)));
        vm.expectRevert(RamsesV3Adapter.BadValue.selector);
        rv3.swap{value: 1}(NATIVE, address(meme), 1 ether, 1, abi.encode(int24(50)));
        vm.expectRevert("Too little received");
        rv3.swap{value: 1 ether}(NATIVE, address(meme), 1 ether, 4 ether, abi.encode(int24(50)));
        vm.prank(stranger);
        vm.expectRevert(RamsesV3Adapter.OnlyVault.selector);
        rv3.swap(address(meme), NATIVE, 1, 1, abi.encode(int24(50)));
    }

    // ------------------------------------------------------------ Orbit bridge

    function test_orbit_withdrawsToDestination() public {
        address dest = makeAddr("hyperevm wallet");
        uint256 position = orbit.swap{value: 2 ether}(NATIVE, NATIVE, 2 ether, 0, abi.encode(dest));
        MockArbSys arb = MockArbSys(address(100));
        assertEq(position, 0);
        assertEq(arb.lastDestination(), dest);
        assertEq(arb.lastValue(), 2 ether);
        assertEq(arb.lastCaller(), address(orbit), "the adapter, never the user, is the sender");
        assertEq(address(orbit).balance, 0);
    }

    function test_orbit_checks() public {
        address dest = makeAddr("d");
        vm.expectRevert(OrbitBridgeAdapter.BadBridge.selector);
        orbit.swap{value: 1 ether}(NATIVE, NATIVE, 1 ether, 0, abi.encode(address(0)));
        vm.expectRevert(OrbitBridgeAdapter.BadBridge.selector);
        orbit.swap{value: 1 ether}(NATIVE, NATIVE, 2 ether, 0, abi.encode(dest));
        vm.expectRevert(OrbitBridgeAdapter.BadBridge.selector);
        orbit.swap(address(meme), NATIVE, 1 ether, 0, abi.encode(dest));
        vm.expectRevert(OrbitBridgeAdapter.BadBridge.selector);
        orbit.swap{value: 1 ether}(NATIVE, NATIVE, 1 ether, 0, abi.encodePacked(dest));
        vm.expectRevert(); // dirty high bits are not an address
        orbit.swap{value: 1 ether}(NATIVE, NATIVE, 1 ether, 0, abi.encode(uint256(1) << 200));
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        vm.expectRevert(OrbitBridgeAdapter.OnlyVault.selector);
        orbit.swap{value: 1 ether}(NATIVE, NATIVE, 1 ether, 0, abi.encode(dest));
    }
}
