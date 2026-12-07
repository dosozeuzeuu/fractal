// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {EntryPoint} from "@account-abstraction/contracts/core/EntryPoint.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {Poseidon2Yul_BN254} from "poseidon2-evm/bn254/yul/Poseidon2Yul.sol";

import {HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {PrivateVault} from "../../src/PrivateVault.sol";
import {FeeCollector} from "../../src/FeeCollector.sol";
import {Poseidon2Sponge} from "../../src/Poseidon2Sponge.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {IPoseidon2, IPoseidon2Sponge} from "../../src/interfaces/IPoseidon2.sol";
import {LethePerpAccount} from "../../src/perps/LethePerpAccount.sol";
import {LethePerpFactory} from "../../src/perps/LethePerpFactory.sol";
import {MockERC20} from "../mocks/MockERC20.sol";

contract AcceptAllVerifier is IVerifier {
    function verify(bytes calldata, bytes32[] calldata) external pure returns (bool) {
        return true;
    }
}

/// @dev Stand-in for Circle's CoreDepositWallet on HyperEVM (deposit / depositFor, destinationDex 0 =
///      default perp dex). The real contract credits HyperCore through Circle's bridge; here it credits
///      the simulator directly. A first deposit to an address with no HyperCore account pays the
///      simulator's 1 USDC activation fee (whether the real path charges one is to be confirmed on
///      testnet; the app keeps a margin for it either way).
contract MockCoreDepositWallet {
    HyperCore constant core = HyperCore(payable(0x9999999999999999999999999999999999999999));
    IERC20 public immutable usdc;

    constructor(IERC20 usdc_) {
        usdc = usdc_;
    }

    function deposit(uint256 amount, uint32 destinationDex) external {
        _deposit(msg.sender, msg.sender, amount, destinationDex);
    }

    function depositFor(address recipient, uint256 amount, uint32 destinationDex) external {
        _deposit(msg.sender, recipient, amount, destinationDex);
    }

    function _deposit(address from, address to, uint256 amount, uint32 destinationDex) internal {
        require(destinationDex == 0, "mock: perp dex only");
        usdc.transferFrom(from, address(this), amount);
        uint64 usd = uint64(amount); // USDC on HyperEVM and HyperCore perp balances both use 6 decimals
        if (!PrecompileLib.coreUserExists(to)) {
            require(usd >= 1e6, "mock: below activation fee");
            usd -= 1e6;
            core.forceAccountActivation(to);
        }
        core.forcePerpBalance(to, core.readPerpBalance(to) + usd);
    }
}

contract PrivatePerpsTest is Test {
    uint32 constant HYPE_PERP = 150; // HYPE perp asset (registered by the simulator's offline setup)
    address constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    address constant USDC_SYSTEM = 0x2000000000000000000000000000000000000000;
    address constant HYPE_SYSTEM = 0x2222222222222222222222222222222222222222;
    uint32 constant SPOT_DEX = type(uint32).max;
    uint8 constant TIF_IOC = 3;

    HyperCore core;
    PrivateVault vault;
    MockERC20 usdc;
    MockCoreDepositWallet cdw;
    LethePerpFactory factory;

    address admin = makeAddr("admin");
    address user = makeAddr("user");
    address relayer = makeAddr("relayer");
    address ownerAddr;
    uint256 ownerKey;
    uint256 seed = 1;

    function setUp() public {
        core = CoreSimulatorLib.init();
        core.setUseRealL1Read(false);

        usdc = new MockERC20("USD Coin", "USDC", 6);
        // USDC is HyperCore token 0; its EVM side is our mock (EVM 6 decimals, HyperCore wei 8).
        core.registerTokenInfo(
            0,
            PrecompileLib.TokenInfo({
                name: "USDC",
                spots: new uint64[](0),
                deployerTradingFeeShare: 0,
                deployer: address(0),
                evmContract: address(usdc),
                szDecimals: 8,
                weiDecimals: 8,
                evmExtraWeiDecimals: -2
            })
        );
        CoreSimulatorLib.setRevertOnFailure(true);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 400_000); // $40.00 (perp price = px * 10^(6 - szDecimals 2))

        cdw = new MockCoreDepositWallet(usdc);
        factory = new LethePerpFactory(usdc);

        FeeCollector collector = new FeeCollector(admin, admin, admin);
        PrivateVault impl = new PrivateVault(
            new AcceptAllVerifier(),
            IPoseidon2(address(new Poseidon2Yul_BN254())),
            IPoseidon2Sponge(address(new Poseidon2Sponge())),
            IEntryPoint(address(new EntryPoint())),
            "Lethe"
        );
        vault = PrivateVault(payable(address(new ERC1967Proxy(
            address(impl), abi.encodeCall(PrivateVault.initialize, (admin, address(collector), 1_000 ether, 0, 30))
        ))));
        vm.prank(admin);
        vault.setToken(address(usdc), true, 25_000e6, 0);

        (ownerAddr, ownerKey) = makeAddrAndKey("one-time perp key");
        usdc.mint(user, 10_000e6);
        vm.prank(user);
        usdc.approve(address(vault), type(uint256).max);
        vm.deal(relayer, 1 ether);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev EIP-712 digest computed independently of the contract, the way the app computes it.
    function _digest(address account, LethePerpAccount.Call[] memory calls, uint256 nonce, uint256 deadline, uint256 fee)
        internal
        view
        returns (bytes32)
    {
        bytes32 domain = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("Lethe Perp Account"), keccak256("1"), block.chainid, account
        ));
        bytes32 structHash = keccak256(abi.encode(
            keccak256("Execute(bytes32 callsHash,uint256 nonce,uint256 deadline,uint256 fee)"),
            keccak256(abi.encode(calls)), nonce, deadline, fee
        ));
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function _sign(uint256 key, address account, LethePerpAccount.Call[] memory calls, uint256 nonce, uint256 deadline, uint256 fee)
        internal
        view
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, _digest(account, calls, nonce, deadline, fee));
        return abi.encodePacked(r, s, v);
    }

    function _call(address to, uint256 value, bytes memory data) internal pure returns (LethePerpAccount.Call memory) {
        return LethePerpAccount.Call(to, value, data);
    }

    function _action(uint24 id, bytes memory args) internal pure returns (LethePerpAccount.Call memory) {
        return LethePerpAccount.Call(CORE_WRITER, 0, abi.encodeWithSignature("sendRawAction(bytes)", abi.encodePacked(uint8(1), id, args)));
    }

    function _limitOrder(bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint128 cloid)
        internal
        pure
        returns (LethePerpAccount.Call memory)
    {
        return _action(1, abi.encode(HYPE_PERP, isBuy, limitPx, sz, reduceOnly, TIF_IOC, cloid));
    }

    /// @dev A private exit from the pool to `recipient` (proof accepted by the stand-in verifier).
    function _privateExit(address recipient, uint256 amount) internal {
        PrivateVault.Transaction memory t;
        t.root = vault.getLastRoot();
        uint256 f = vault.FIELD();
        t.nullifiers = [
            uint256(keccak256(abi.encode("a", seed))) % f,
            uint256(keccak256(abi.encode("b", seed))) % f,
            uint256(keccak256(abi.encode("c", seed))) % f
        ];
        t.commitments = [seed * 7, seed * 11, seed * 13];
        seed++;
        t.token = address(usdc);
        t.exitAmount = amount;
        t.ext.recipient = recipient;
        vm.prank(relayer);
        vault.transact(t, "");
    }

    /// @dev CoreWriter has no leverage action, so a new account trades at HyperCore's default
    ///      leverage. The offline simulator starts accounts at zero leverage; give it the asset's max
    ///      (10x for HYPE here). The app sizes orders so effective leverage stays well below it.
    function _defaultLeverage(address a) internal {
        CoreSimulatorLib.forcePerpLeverage(a, HYPE_PERP, 10);
    }

    function _solvent() internal view {
        assertEq(
            usdc.balanceOf(address(vault)),
            vault.backing(address(usdc)) + vault.pendingExitTotal(address(usdc)) + vault.pendingSwapTotal(address(usdc))
                + vault.feesAccrued(address(usdc)),
            "vault solvency"
        );
    }

    // ------------------------------------------------------- full private trade

    address account;
    uint256 deadline;
    uint256 margin;

    function test_privateTradeRoundTrip() public {
        _stepDepositAndExit();
        _stepOpen();
        _stepClose();
        uint256 evmUsdc = _stepWithdraw();
        _stepBackIntoPool(evmUsdc);
    }

    /// 1. A user deposits 1,000 USDC into the Black Pool (public: just a deposit).
    /// 2. A private exit pays 500 USDC of margin to a fresh account address (before it exists).
    function _stepDepositAndExit() internal {
        vm.prank(user);
        vault.shieldToken(address(usdc), 1_000e6, 456, "");
        account = factory.accountAddress(ownerAddr);
        assertEq(account.code.length, 0);
        _privateExit(account, 500e6);
        assertEq(usdc.balanceOf(account), 495e6, "margin after the 1% exit fee");
        deadline = block.timestamp + 1 hours;
    }

    /// 3. Open: fund HyperCore perp margin, bridge a little HYPE for HyperCore gas, buy 30 HYPE (IOC).
    ///    Keeps 2 USDC on the EVM side to pay later relayer fees.
    function _stepOpen() internal {
        uint256 fee = 0.5e6;
        margin = 495e6 - fee - 2e6;
        LethePerpAccount.Call[] memory open = new LethePerpAccount.Call[](4);
        open[0] = _call(address(usdc), 0, abi.encodeCall(IERC20.approve, (address(cdw), margin)));
        open[1] = _call(address(cdw), 0, abi.encodeCall(MockCoreDepositWallet.deposit, (margin, 0)));
        open[2] = _call(HYPE_SYSTEM, 0.01 ether, "");
        open[3] = _limitOrder(true, 41e8, 30e8, false, 1); // up to $41.00, 30 HYPE
        bytes memory sig = _sign(ownerKey, account, open, 0, deadline, fee);

        vm.prank(relayer);
        address created = factory.createAndExecute{value: 0.01 ether}(ownerAddr, open, deadline, fee, sig);
        assertEq(created, account);
        assertEq(LethePerpAccount(payable(account)).owner(), ownerAddr);
        assertEq(LethePerpAccount(payable(account)).nonce(), 1);
        assertEq(usdc.balanceOf(relayer), fee, "relayer paid in USDC");
        assertEq(usdc.balanceOf(account), 2e6, "fee reserve stays on the EVM side");

        _defaultLeverage(account);
        CoreSimulatorLib.nextBlock();
        assertEq(PrecompileLib.position(account, HYPE_PERP).szi, 3_000, "long 30.00 HYPE (szDecimals 2)");
        assertGt(PrecompileLib.spotBalance(account, 150).total, 0, "HYPE on HyperCore for withdrawal gas");
    }

    /// 4. HYPE rises 10%; close with a reduce-only IOC sell.
    function _stepClose() internal {
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 440_000);
        LethePerpAccount.Call[] memory close = new LethePerpAccount.Call[](1);
        close[0] = _limitOrder(false, 43e8, 30e8, true, 2); // down to $43.00
        bytes memory sig = _sign(ownerKey, account, close, 1, deadline, 0.25e6);
        vm.prank(relayer);
        LethePerpAccount(payable(account)).execute(close, deadline, 0.25e6, sig);
        CoreSimulatorLib.nextBlock();
        assertEq(PrecompileLib.position(account, HYPE_PERP).szi, 0, "position closed");
    }

    /// 5. Withdraw everything to the account on HyperEVM: perp -> spot, then spot -> EVM.
    function _stepWithdraw() internal returns (uint256 evmUsdc) {
        uint64 perpUsd = core.readPerpBalance(account);
        assertGt(perpUsd, margin - 1e6, "closed in profit");
        LethePerpAccount.Call[] memory out = new LethePerpAccount.Call[](2);
        out[0] = _action(7, abi.encode(perpUsd, false)); // usdClassTransfer(ntl, toPerp = false)
        out[1] = _action(13, abi.encode(USDC_SYSTEM, address(0), SPOT_DEX, SPOT_DEX, uint64(0), uint64(perpUsd) * 100)); // sendAsset, wei 8 dp
        bytes memory sig = _sign(ownerKey, account, out, 2, deadline, 0.25e6);
        vm.prank(relayer);
        LethePerpAccount(payable(account)).execute(out, deadline, 0.25e6, sig);
        CoreSimulatorLib.nextBlock();
        evmUsdc = usdc.balanceOf(account);
        assertEq(evmUsdc, 1.5e6 + perpUsd, "USDC back on HyperEVM");
    }

    /// 6. Deposit it back into the Black Pool as a new private note (pays the last fee).
    function _stepBackIntoPool(uint256 evmUsdc) internal {
        uint256 back = evmUsdc - 0.25e6;
        LethePerpAccount.Call[] memory home = new LethePerpAccount.Call[](2);
        home[0] = _call(address(usdc), 0, abi.encodeCall(IERC20.approve, (address(vault), back)));
        home[1] = _call(address(vault), 0, abi.encodeCall(PrivateVault.shieldToken, (address(usdc), back, 789, bytes(""))));
        bytes memory sig = _sign(ownerKey, account, home, 3, deadline, 0.25e6);
        uint256 backingBefore = vault.backing(address(usdc));
        vm.prank(relayer);
        LethePerpAccount(payable(account)).execute(home, deadline, 0.25e6, sig);

        assertEq(usdc.balanceOf(account), 0, "account emptied");
        assertEq(vault.backing(address(usdc)), backingBefore + back, "new private note");
        assertEq(usdc.balanceOf(relayer), 1.25e6, "relayer fees");
        assertGt(back, 495e6, "user ends with more than the margin they put in");
        _solvent();
    }

    function test_liquidationLeavesAccountUsable() public {
        account = factory.accountAddress(ownerAddr);
        usdc.mint(account, 100e6);
        LethePerpAccount.Call[] memory open = new LethePerpAccount.Call[](3);
        open[0] = _call(address(usdc), 0, abi.encodeCall(IERC20.approve, (address(cdw), 100e6)));
        open[1] = _call(address(cdw), 0, abi.encodeCall(MockCoreDepositWallet.deposit, (100e6, 0)));
        open[2] = _limitOrder(true, 41e8, 20e8, false, 1); // 20 HYPE = $800 on ~$99: ~8x
        deadline = block.timestamp + 1 hours;
        vm.prank(relayer);
        factory.createAndExecute(ownerAddr, open, deadline, 0, _sign(ownerKey, account, open, 0, deadline, 0));
        _defaultLeverage(account);
        CoreSimulatorLib.nextBlock();
        assertEq(PrecompileLib.position(account, HYPE_PERP).szi, 2_000);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, 340_000); // -15%: below maintenance margin
        CoreSimulatorLib.nextBlock();
        assertEq(PrecompileLib.position(account, HYPE_PERP).szi, 0, "liquidated by HyperCore");

        // The owner can still sign batches (e.g. to withdraw whatever margin is left).
        LethePerpAccount.Call[] memory none = new LethePerpAccount.Call[](0);
        vm.prank(relayer);
        LethePerpAccount(payable(account)).execute(none, deadline, 0, _sign(ownerKey, account, none, 1, deadline, 0));
        assertEq(LethePerpAccount(payable(account)).nonce(), 2);
    }

    // ------------------------------------------------------------- account rules

    function _deployed() internal returns (LethePerpAccount a) {
        a = LethePerpAccount(payable(factory.createAccount(ownerAddr)));
    }

    function _noop() internal pure returns (LethePerpAccount.Call[] memory calls) {
        calls = new LethePerpAccount.Call[](0);
    }

    function test_addressIsFixedByOwnerAndCreationIsIdempotent() public {
        address predicted = factory.accountAddress(ownerAddr);
        vm.prank(makeAddr("anyone"));
        address a = factory.createAccount(ownerAddr);
        assertEq(a, predicted);
        assertEq(factory.createAccount(ownerAddr), predicted, "second create is a no-op");
        assertEq(LethePerpAccount(payable(a)).owner(), ownerAddr, "only ever owned by the key it was derived for");
        assertTrue(factory.accountAddress(makeAddr("other key")) != predicted);
    }

    function test_rejectsWrongSigner() public {
        LethePerpAccount a = _deployed();
        (, uint256 otherKey) = makeAddrAndKey("attacker");
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _sign(otherKey, address(a), _noop(), 0, dl, 0);
        vm.expectRevert(LethePerpAccount.BadSignature.selector);
        a.execute(_noop(), dl, 0, sig);
    }

    function test_rejectsReplay() public {
        LethePerpAccount a = _deployed();
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _sign(ownerKey, address(a), _noop(), 0, dl, 0);
        a.execute(_noop(), dl, 0, sig);
        vm.expectRevert(LethePerpAccount.BadSignature.selector);
        a.execute(_noop(), dl, 0, sig);
    }

    function test_rejectsExpired() public {
        LethePerpAccount a = _deployed();
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _sign(ownerKey, address(a), _noop(), 0, dl, 0);
        vm.warp(dl + 1);
        vm.expectRevert(LethePerpAccount.Expired.selector);
        a.execute(_noop(), dl, 0, sig);
    }

    function test_rejectsChangedFeeOrCalls() public {
        LethePerpAccount a = _deployed();
        usdc.mint(address(a), 10e6);
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _sign(ownerKey, address(a), _noop(), 0, dl, 1e6);
        vm.expectRevert(LethePerpAccount.BadSignature.selector);
        a.execute(_noop(), dl, 2e6, sig); // fee raised by the submitter

        LethePerpAccount.Call[] memory steal = new LethePerpAccount.Call[](1);
        steal[0] = _call(address(usdc), 0, abi.encodeCall(IERC20.transfer, (relayer, 10e6)));
        vm.expectRevert(LethePerpAccount.BadSignature.selector);
        a.execute(steal, dl, 1e6, sig); // calls swapped by the submitter
    }

    function test_rejectsHighSSignature() public {
        LethePerpAccount a = _deployed();
        uint256 dl = block.timestamp + 60;
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, _digest(address(a), _noop(), 0, dl, 0));
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes memory malleated = abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(LethePerpAccount.BadSignature.selector);
        a.execute(_noop(), dl, 0, malleated);
    }

    function test_signatureIsBoundToTheAccount() public {
        LethePerpAccount a = _deployed();
        (address owner2, uint256 key2) = makeAddrAndKey("second position key");
        LethePerpAccount b = LethePerpAccount(payable(factory.createAccount(owner2)));
        uint256 dl = block.timestamp + 60;
        bytes memory sigForA = _sign(key2, address(a), _noop(), 0, dl, 0);
        vm.expectRevert(LethePerpAccount.BadSignature.selector);
        b.execute(_noop(), dl, 0, sigForA);
        assertTrue(a.domainSeparator() != b.domainSeparator());
    }

    function test_feeGoesToSubmitter() public {
        LethePerpAccount a = _deployed();
        usdc.mint(address(a), 5e6);
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _sign(ownerKey, address(a), _noop(), 0, dl, 1e6);
        address submitter = makeAddr("submitter");
        vm.prank(submitter);
        a.execute(_noop(), dl, 1e6, sig);
        assertEq(usdc.balanceOf(submitter), 1e6);
    }

    function test_failedCallRevertsTheWholeBatch() public {
        LethePerpAccount a = _deployed();
        usdc.mint(address(a), 5e6);
        LethePerpAccount.Call[] memory calls = new LethePerpAccount.Call[](2);
        calls[0] = _call(address(usdc), 0, abi.encodeCall(IERC20.transfer, (user, 1e6)));
        calls[1] = _call(address(usdc), 0, abi.encodeCall(IERC20.transfer, (user, 100e6))); // more than it has
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _sign(ownerKey, address(a), calls, 0, dl, 1e6);
        vm.prank(relayer);
        vm.expectRevert();
        a.execute(calls, dl, 1e6, sig);
        assertEq(usdc.balanceOf(address(a)), 5e6, "nothing moved, no fee");
        assertEq(usdc.balanceOf(relayer), 0);
        assertEq(a.nonce(), 0, "nonce not used");
    }

    function test_onlyFactoryInitializesAndPassesPayee() public {
        LethePerpAccount a = _deployed();
        vm.expectRevert(LethePerpAccount.OnlyFactory.selector);
        a.initialize(user);
        vm.prank(address(factory));
        vm.expectRevert(LethePerpAccount.AlreadyInitialized.selector);
        a.initialize(user);
        vm.expectRevert(LethePerpAccount.OnlyFactory.selector);
        a.executeFromFactory(_noop(), block.timestamp, 0, "", relayer);
    }

    function test_implementationCannotBeUsed() public {
        LethePerpAccount impl = LethePerpAccount(payable(factory.implementation()));
        assertEq(impl.owner(), address(0xdead));
        vm.prank(address(factory));
        vm.expectRevert(LethePerpAccount.AlreadyInitialized.selector);
        impl.initialize(user);
    }

    function test_acceptsHype() public {
        LethePerpAccount a = _deployed();
        vm.prank(relayer);
        (bool ok,) = address(a).call{value: 0.1 ether}("");
        assertTrue(ok);
        assertEq(address(a).balance, 0.1 ether);
    }

    function testFuzz_onlyOwnerSignatureWorks(uint256 key) public {
        key = bound(key, 1, 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364140);
        vm.assume(key != ownerKey);
        LethePerpAccount a = _deployed();
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _sign(key, address(a), _noop(), 0, dl, 0);
        vm.expectRevert(LethePerpAccount.BadSignature.selector);
        a.execute(_noop(), dl, 0, sig);
    }

    // ------------------------------------------------- app SDK <-> contract (FFI)

    /// The batch is built and signed by the Lethe SDK (TypeScript) exactly as the app does it; the
    /// contract must accept the signature and HyperCore must read the order as intended.
    function test_sdkBuiltBatchExecutes() public {
        uint256 dl = block.timestamp + 1 hours;
        // The SDK's owner key for the test seed, position 0 (derived in TypeScript).
        string[] memory probe = new string[](6);
        probe[0] = "../node_modules/.bin/tsx";
        probe[1] = "test/perps/ffi/perps.mts";
        probe[2] = vm.toString(block.chainid);
        probe[3] = vm.toString(address(0));
        probe[4] = vm.toString(dl);
        probe[5] = "0";
        (address sdkOwner,,) = abi.decode(vm.ffi(probe), (address, LethePerpAccount.Call[], bytes));

        address a = factory.accountAddress(sdkOwner);
        probe[3] = vm.toString(a);
        (address owner2, LethePerpAccount.Call[] memory calls, bytes memory sig) =
            abi.decode(vm.ffi(probe), (address, LethePerpAccount.Call[], bytes));
        assertEq(owner2, sdkOwner);

        core.forcePerpBalance(a, 500e6);
        vm.prank(relayer);
        factory.createAndExecute(sdkOwner, calls, dl, 0, sig);
        _defaultLeverage(a);
        CoreSimulatorLib.nextBlock();
        assertEq(PrecompileLib.position(a, HYPE_PERP).szi, 3_000, "30.00 HYPE long from the SDK-encoded order");
    }
}
