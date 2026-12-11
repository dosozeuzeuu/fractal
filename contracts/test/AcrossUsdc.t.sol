// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {Poseidon2Yul_BN254} from "poseidon2-evm/bn254/yul/Poseidon2Yul.sol";

import {PrivateVault} from "../src/PrivateVault.sol";
import {FeeCollector} from "../src/FeeCollector.sol";
import {Poseidon2Sponge} from "../src/Poseidon2Sponge.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {IPoseidon2, IPoseidon2Sponge} from "../src/interfaces/IPoseidon2.sol";
import {IAcrossSpokePool} from "../src/interfaces/IAcrossSpokePool.sol";
import {AcrossTokenDepositHandler, ITokenShieldVault} from "../src/AcrossTokenDepositHandler.sol";
import {AcrossExitForwarder, AcrossExitForwarderFactory} from "../src/AcrossExitForwarder.sol";
import {MockERC20} from "./mocks/MockERC20.sol";
import {MockTokenSpokePool} from "./mocks/MockTokenSpokePool.sol";

contract AcceptAll is IVerifier {
    function verify(bytes calldata, bytes32[] calldata) external pure returns (bool) { return true; }
}

/// @notice USDC private bridge over Across: in through AcrossTokenDepositHandler, out through
///         AcrossExitForwarder. Uses the real vault (with a stand-in verifier) and a mock SpokePool.
contract AcrossUsdcTest is Test {
    PrivateVault vault;
    MockERC20 usdc;
    MockTokenSpokePool spoke;
    AcrossTokenDepositHandler handler;
    AcrossExitForwarderFactory factory;

    address admin = makeAddr("admin");
    address relayer = makeAddr("relayer");
    address alice = makeAddr("alice"); // the recipient on the other chain
    address stranger = makeAddr("stranger");
    address constant ARB_USDC = 0xaf88d065e77c8cC2239327C5EDb3A432268e5831;
    uint256 constant ARB = 42161;

    function setUp() public {
        IPoseidon2 hasher = IPoseidon2(address(new Poseidon2Yul_BN254()));
        IPoseidon2Sponge sponge = IPoseidon2Sponge(address(new Poseidon2Sponge()));
        EntryPoint ep = new EntryPoint();
        FeeCollector collector = new FeeCollector(admin, admin, admin);
        PrivateVault impl = new PrivateVault(new AcceptAll(), hasher, sponge, IEntryPoint(address(ep)), "Lethe");
        vault = PrivateVault(payable(address(new ERC1967Proxy(
            address(impl), abi.encodeCall(PrivateVault.initialize, (admin, address(collector), 10 ether, 50 ether, 30))
        ))));
        usdc = new MockERC20("USD Coin", "USDC", 6);
        vm.prank(admin);
        vault.setToken(address(usdc), true, 25_000e6, 0);
        spoke = new MockTokenSpokePool();
        handler = new AcrossTokenDepositHandler(address(spoke), IERC20(address(usdc)), ITokenShieldVault(address(vault)));
        factory = new AcrossExitForwarderFactory(IAcrossSpokePool(address(spoke)), IERC20(address(usdc)));
        usdc.mint(relayer, 1_000_000e6);
        vm.prank(relayer);
        usdc.approve(address(spoke), type(uint256).max);
    }

    // ------------------------------------------------------------------ in

    function test_fillShieldsTheFilledAmount() public {
        vm.expectEmit(true, true, true, true, address(vault));
        emit PrivateVault.Shielded(address(handler), address(usdc), 0, 49_993_785);
        vm.prank(relayer);
        spoke.fill(address(usdc), address(handler), 49_993_785, abi.encode(uint256(777), bytes("ct")));
        assertEq(vault.backing(address(usdc)), 49_993_785);
        assertEq(usdc.balanceOf(address(vault)), 49_993_785);
        assertEq(usdc.balanceOf(address(handler)), 0);
        assertEq(usdc.allowance(address(handler), address(vault)), 0);
    }

    function test_onlySpokePoolAndOnlyTheToken() public {
        vm.expectRevert(AcrossTokenDepositHandler.OnlySpokePool.selector);
        handler.handleV3AcrossMessage(address(usdc), 1, address(0), abi.encode(uint256(1), bytes("")));
        MockERC20 other = new MockERC20("x", "x", 6);
        other.mint(relayer, 10);
        vm.startPrank(relayer);
        other.approve(address(spoke), 10);
        vm.expectRevert(AcrossTokenDepositHandler.BadToken.selector);
        spoke.fill(address(other), address(handler), 10, abi.encode(uint256(1), bytes("")));
        vm.stopPrank();
    }

    function test_pausedVaultFailsTheFill() public {
        vm.prank(admin);
        vault.setEntriesPaused(true);
        vm.prank(relayer);
        vm.expectRevert(PrivateVault.EntriesArePaused.selector);
        spoke.fill(address(usdc), address(handler), 5e6, abi.encode(uint256(5), bytes("")));
        assertEq(usdc.balanceOf(address(handler)), 0);
    }

    // ----------------------------------------------------------------- out

    function _quote() internal view returns (uint32 qt, uint32 fd) {
        qt = uint32(block.timestamp);
        fd = uint32(block.timestamp + 2 hours);
    }

    function test_addressIsKnownBeforeDeployAndForwardsToTheFixedRecipient() public {
        address f = factory.forwarderAddress(ARB, alice, ARB_USDC, 100);
        assertEq(f.code.length, 0);
        usdc.mint(f, 99e6); // the private withdrawal lands here
        (uint32 qt, uint32 fd) = _quote();
        vm.prank(stranger);
        uint256 sent = factory.forward(ARB, alice, ARB_USDC, 100, 98_990_000, relayer, qt, fd, 3);
        assertEq(sent, 99e6);
        assertGt(f.code.length, 0);
        assertEq(usdc.balanceOf(f), 0);
        assertEq(usdc.balanceOf(address(spoke)), 99e6);
        assertEq(spoke.depositor(), f);
        assertEq(spoke.recipient(), alice);
        assertEq(spoke.inputToken(), address(usdc));
        assertEq(spoke.outputToken(), ARB_USDC);
        assertEq(spoke.inputAmount(), 99e6);
        assertEq(spoke.outputAmount(), 98_990_000);
        assertEq(spoke.destinationChainId(), ARB);
        assertEq(spoke.exclusiveRelayer(), relayer);
        // A different destination is a different address.
        assertTrue(factory.forwarderAddress(ARB, stranger, ARB_USDC, 100) != f);
        assertTrue(factory.forwarderAddress(8453, alice, ARB_USDC, 100) != f);
        assertTrue(factory.forwarderAddress(ARB, alice, ARB_USDC, 50) != f);
    }

    function test_rejectsBadQuotes() public {
        address f = factory.forwarderAddress(ARB, alice, ARB_USDC, 100);
        AcrossExitForwarder fw = factory.deploy(ARB, alice, ARB_USDC, 100);
        assertEq(address(fw), f);
        vm.expectRevert(AcrossExitForwarder.Empty.selector);
        fw.forward(1, address(0), 0, uint32(block.timestamp + 1 hours), 0);
        usdc.mint(f, 100e6);
        (uint32 qt, uint32 fd) = _quote();
        // more than the 1% fee bound
        vm.expectRevert(AcrossExitForwarder.BadQuote.selector);
        fw.forward(98_999_999, address(0), qt, fd, 0);
        // more out than in
        vm.expectRevert(AcrossExitForwarder.BadQuote.selector);
        fw.forward(100e6 + 1, address(0), qt, fd, 0);
        // fill deadline too far, or already past
        vm.expectRevert(AcrossExitForwarder.BadQuote.selector);
        fw.forward(99e6, address(0), qt, uint32(block.timestamp + 7 hours), 0);
        vm.expectRevert(AcrossExitForwarder.BadQuote.selector);
        fw.forward(99e6, address(0), qt, uint32(block.timestamp), 0);
        // long exclusivity, or a relayer without a deadline
        vm.expectRevert(AcrossExitForwarder.BadQuote.selector);
        fw.forward(99e6, relayer, qt, fd, 601);
        vm.expectRevert(AcrossExitForwarder.BadQuote.selector);
        fw.forward(99e6, relayer, qt, fd, 0);
        // exactly at the bound is fine
        fw.forward(99e6, address(0), qt, fd, 0);
        assertEq(usdc.balanceOf(f), 0);
    }

    function test_badDestinationsCannotBeCreated() public {
        vm.expectRevert(AcrossExitForwarder.BadDestination.selector);
        factory.deploy(block.chainid, alice, ARB_USDC, 100);
        vm.expectRevert(AcrossExitForwarder.BadDestination.selector);
        factory.deploy(ARB, address(0), ARB_USDC, 100);
        vm.expectRevert(AcrossExitForwarder.BadDestination.selector);
        factory.deploy(ARB, alice, address(0), 100);
        vm.expectRevert(AcrossExitForwarder.BadDestination.selector);
        factory.deploy(ARB, alice, ARB_USDC, 1_001);
    }

    function test_refundIsForwardedAgain() public {
        address f = factory.forwarderAddress(ARB, alice, ARB_USDC, 100);
        usdc.mint(f, 10e6);
        (uint32 qt, uint32 fd) = _quote();
        factory.forward(ARB, alice, ARB_USDC, 100, 9_950_000, address(0), qt, fd, 0);
        // Across never filled: after the deadline it refunds the depositor, the forwarder.
        spoke.refund(address(usdc), f, 10e6);
        vm.warp(block.timestamp + 3 hours);
        (qt, fd) = _quote();
        factory.forward(ARB, alice, ARB_USDC, 100, 9_960_000, address(0), qt, fd, 0);
        assertEq(spoke.deposits(), 2);
        assertEq(usdc.balanceOf(f), 0);
    }

    function test_rescueOnlyAfterAQuietWaitAndOnlyToTheRecipient() public {
        AcrossExitForwarder fw = factory.deploy(ARB, alice, ARB_USDC, 100);
        vm.expectRevert(AcrossExitForwarder.Empty.selector);
        fw.requestRescue();
        usdc.mint(address(fw), 7e6);
        vm.expectRevert(AcrossExitForwarder.TooEarly.selector);
        fw.rescue();
        vm.prank(stranger);
        fw.requestRescue();
        vm.warp(block.timestamp + 13 days);
        vm.expectRevert(AcrossExitForwarder.TooEarly.selector);
        fw.rescue();
        // A forward in between cancels the rescue.
        (uint32 qt, uint32 fd) = _quote();
        fw.forward(7e6, address(0), qt, fd, 0);
        usdc.mint(address(fw), 7e6);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(AcrossExitForwarder.TooEarly.selector);
        fw.rescue();
        fw.requestRescue();
        vm.warp(block.timestamp + 14 days);
        vm.prank(stranger);
        assertEq(fw.rescue(), 7e6);
        assertEq(usdc.balanceOf(alice), 7e6);
        assertEq(usdc.balanceOf(stranger), 0);
    }

    function testFuzz_forwardNeverSendsLessThanTheBound(uint96 bal, uint16 feeBps, uint256 out) public {
        feeBps = uint16(bound(feeBps, 0, 1_000));
        bal = uint96(bound(bal, 1, 1e15));
        AcrossExitForwarder fw = factory.deploy(ARB, alice, ARB_USDC, feeBps);
        usdc.mint(address(fw), bal);
        (uint32 qt, uint32 fd) = _quote();
        out = bound(out, 0, uint256(bal) * 2);
        bool ok = out != 0 && out <= bal && out * 10_000 >= uint256(bal) * (10_000 - feeBps);
        if (!ok) vm.expectRevert(AcrossExitForwarder.BadQuote.selector);
        fw.forward(out, address(0), qt, fd, 0);
        if (ok) {
            assertEq(spoke.outputAmount(), out);
        }
    }
}
