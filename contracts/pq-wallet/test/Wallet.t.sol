// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {Test} from "forge-std/Test.sol";
import {MLDSA44Verifier} from "../src/mldsa/MLDSA44Verifier.sol";
import {IMLDSAVerifier} from "../src/mldsa/IMLDSAVerifier.sol";
import {LetheQuantumWallet} from "../src/LetheQuantumWallet.sol";
import {LetheWalletFactory} from "../src/LetheWalletFactory.sol";

contract Token {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract WalletTest is Test {
    bytes32 constant SEED = bytes32(uint256(0x1111));
    bytes32 constant OTHER_SEED = bytes32(uint256(0x2222));

    MLDSA44Verifier verifier;
    LetheWalletFactory factory;
    bytes pk;
    bytes blob;
    bytes32 pkHash;
    address relayer = makeAddr("relayer");
    address alice = makeAddr("alice");

    function setUp() public {
        string memory hexHelper = vm.readFile("helpers/f1600_170.hex");
        bytes memory helperCode = vm.parseBytes(string.concat("0x", _trim(hexHelper)));
        address helper = _deployRaw(helperCode);
        verifier = new MLDSA44Verifier(helper);
        factory = new LetheWalletFactory(IMLDSAVerifier(address(verifier)));
        (pk, blob) = _key(SEED);
        pkHash = keccak256(pk);
    }

    // ------------------------------------------------------------- helpers

    function _trim(string memory s) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        uint256 n = b.length;
        while (n > 0 && (b[n - 1] == "\n" || b[n - 1] == " " || b[n - 1] == "\r")) n--;
        bytes memory out = new bytes(n);
        for (uint256 i = 0; i < n; i++) out[i] = b[i];
        return string(out);
    }

    function _deployRaw(bytes memory code) internal returns (address a) {
        bytes memory init = abi.encodePacked(hex"61", uint16(code.length), hex"80600e6000396000f3", hex"0000", code);
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
        require(a != address(0) && a.code.length == code.length, "raw deploy");
    }

    function _ffi(string memory cmd, bytes32 seed, bytes32 digest, bool withDigest) internal returns (bytes memory) {
        string[] memory args = new string[](withDigest ? 6 : 5);
        args[0] = "node";
        args[1] = "--no-warnings";
        args[2] = "test/ffi/pq.mts";
        args[3] = cmd;
        args[4] = vm.toString(seed);
        if (withDigest) args[5] = vm.toString(digest);
        return vm.ffi(args);
    }

    function _key(bytes32 seed) internal returns (bytes memory, bytes memory) {
        return abi.decode(_ffi("key", seed, 0, false), (bytes, bytes));
    }

    function _sign(bytes32 seed, bytes32 digest) internal returns (bytes memory) {
        return abi.decode(_ffi("sign", seed, digest, true), (bytes));
    }

    function _send(address to, uint256 value) internal pure returns (LetheQuantumWallet.Call[] memory calls) {
        calls = new LetheQuantumWallet.Call[](1);
        calls[0] = LetheQuantumWallet.Call(to, value, "");
    }

    function _wallet(address cosigner) internal returns (LetheQuantumWallet w) {
        address b = factory.deployBlob(blob);
        w = factory.createWallet(b, pkHash, cosigner, 0);
        vm.deal(address(w), 10 ether);
    }

    function _digest(LetheQuantumWallet w, LetheQuantumWallet.Call[] memory calls, uint256 deadline, uint256 fee)
        internal
        view
        returns (bytes32)
    {
        return w.executeDigest(calls, w.nonce(), deadline, fee);
    }

    // --------------------------------------------------------------- tests

    function test_addresses_are_counterfactual() public {
        address predictedBlob = factory.blobAddress(blob);
        address predicted = factory.walletAddress(predictedBlob, pkHash, address(0), 0);
        LetheQuantumWallet w = _wallet(address(0));
        assertEq(address(w), predicted);
        assertEq(w.pkBlob(), predictedBlob);
        assertEq(predictedBlob.code.length, 20545);
        assertEq(keccak256(predictedBlob.code), keccak256(blob));
    }

    function test_send_hype_with_pq_signature() public {
        LetheQuantumWallet w = _wallet(address(0));
        LetheQuantumWallet.Call[] memory calls = _send(alice, 1 ether);
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _sign(SEED, _digest(w, calls, deadline, 0.01 ether));

        vm.prank(relayer);
        uint256 g = gasleft();
        w.execute(calls, deadline, 0.01 ether, sig, "");
        emit log_named_uint("gas: execute (send HYPE)", g - gasleft());

        assertEq(alice.balance, 1 ether);
        assertEq(relayer.balance, 0.01 ether);
        assertEq(w.nonce(), 1);
    }

    function test_token_transfer() public {
        LetheQuantumWallet w = _wallet(address(0));
        Token t = new Token();
        t.mint(address(w), 100);
        LetheQuantumWallet.Call[] memory calls = new LetheQuantumWallet.Call[](1);
        calls[0] = LetheQuantumWallet.Call(address(t), 0, abi.encodeCall(Token.transfer, (alice, 40)));
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _sign(SEED, _digest(w, calls, deadline, 0));
        w.execute(calls, deadline, 0, sig, "");
        assertEq(t.balanceOf(alice), 40);
    }

    function test_rejects_wrong_key() public {
        LetheQuantumWallet w = _wallet(address(0));
        LetheQuantumWallet.Call[] memory calls = _send(alice, 1 ether);
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _sign(OTHER_SEED, _digest(w, calls, deadline, 0));
        vm.expectRevert(LetheQuantumWallet.BadSignature.selector);
        w.execute(calls, deadline, 0, sig, "");
    }

    function test_rejects_tampered_action() public {
        LetheQuantumWallet w = _wallet(address(0));
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _sign(SEED, _digest(w, _send(alice, 1 ether), deadline, 0));
        // same signature, different amount / recipient / fee
        vm.expectRevert(LetheQuantumWallet.BadSignature.selector);
        w.execute(_send(alice, 2 ether), deadline, 0, sig, "");
        vm.expectRevert(LetheQuantumWallet.BadSignature.selector);
        w.execute(_send(relayer, 1 ether), deadline, 0, sig, "");
        vm.expectRevert(LetheQuantumWallet.BadSignature.selector);
        w.execute(_send(alice, 1 ether), deadline, 1, sig, "");
    }

    function test_rejects_replay_and_expiry() public {
        LetheQuantumWallet w = _wallet(address(0));
        LetheQuantumWallet.Call[] memory calls = _send(alice, 1 ether);
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _sign(SEED, _digest(w, calls, deadline, 0));
        w.execute(calls, deadline, 0, sig, "");
        vm.expectRevert(LetheQuantumWallet.BadSignature.selector); // nonce moved on
        w.execute(calls, deadline, 0, sig, "");

        bytes memory sig2 = _sign(SEED, _digest(w, calls, deadline, 0));
        vm.warp(deadline + 1);
        vm.expectRevert(LetheQuantumWallet.Expired.selector);
        w.execute(calls, deadline, 0, sig2, "");
    }

    function test_signature_not_valid_on_another_wallet() public {
        LetheQuantumWallet w1 = _wallet(address(0));
        address b = factory.deployBlob(blob);
        LetheQuantumWallet w2 = factory.createWallet(b, pkHash, address(0), 1); // same key, other index
        vm.deal(address(w2), 10 ether);
        LetheQuantumWallet.Call[] memory calls = _send(alice, 1 ether);
        uint256 deadline = block.timestamp + 600;
        bytes memory sig = _sign(SEED, _digest(w1, calls, deadline, 0));
        vm.expectRevert(LetheQuantumWallet.BadSignature.selector);
        w2.execute(calls, deadline, 0, sig, "");
    }

    function test_hybrid_needs_both_signatures() public {
        (address co, uint256 coKey) = makeAddrAndKey("cosigner");
        LetheQuantumWallet w = _wallet(co);
        LetheQuantumWallet.Call[] memory calls = _send(alice, 1 ether);
        uint256 deadline = block.timestamp + 600;
        bytes32 d = _digest(w, calls, deadline, 0);
        bytes memory sig = _sign(SEED, d);

        vm.expectRevert(LetheQuantumWallet.BadCosignature.selector);
        w.execute(calls, deadline, 0, sig, "");

        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(coKey, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", d)));
        w.execute(calls, deadline, 0, sig, abi.encodePacked(r, s, v));
        assertEq(alice.balance, 1 ether);
    }

    function test_settings_only_through_signed_action() public {
        LetheQuantumWallet w = _wallet(address(0));
        vm.expectRevert(LetheQuantumWallet.OnlySelf.selector);
        w.setCosigner(alice);

        LetheQuantumWallet.Call[] memory calls = new LetheQuantumWallet.Call[](1);
        calls[0] = LetheQuantumWallet.Call(address(w), 0, abi.encodeCall(LetheQuantumWallet.setCosigner, (alice)));
        uint256 deadline = block.timestamp + 600;
        w.execute(calls, deadline, 0, _sign(SEED, _digest(w, calls, deadline, 0)), "");
        assertEq(w.cosigner(), alice);
    }

    function test_rotate_key() public {
        LetheQuantumWallet w = _wallet(address(0));
        (bytes memory pk2, bytes memory blob2) = _key(OTHER_SEED);
        address b2 = factory.deployBlob(blob2);
        LetheQuantumWallet.Call[] memory calls = new LetheQuantumWallet.Call[](1);
        calls[0] = LetheQuantumWallet.Call(address(w), 0, abi.encodeCall(LetheQuantumWallet.rotateKey, (b2, keccak256(pk2))));
        uint256 deadline = block.timestamp + 600;
        w.execute(calls, deadline, 0, _sign(SEED, _digest(w, calls, deadline, 0)), "");
        assertEq(w.pkBlob(), b2);

        // old key no longer works, new key does
        LetheQuantumWallet.Call[] memory send = _send(alice, 1 ether);
        bytes memory oldSig = _sign(SEED, _digest(w, send, deadline, 0));
        vm.expectRevert(LetheQuantumWallet.BadSignature.selector);
        w.execute(send, deadline, 0, oldSig, "");
        w.execute(send, deadline, 0, _sign(OTHER_SEED, _digest(w, send, deadline, 0)), "");
        assertEq(alice.balance, 1 ether);
    }

    function test_rejects_bad_blob() public {
        vm.expectRevert(LetheWalletFactory.BadBlob.selector);
        factory.deployBlob(hex"00");
        address notBlob = address(new Token());
        vm.expectRevert(LetheQuantumWallet.BadBlob.selector);
        factory.createWallet(notBlob, pkHash, address(0), 0);
    }

    function test_create_and_execute_first_action_pays_relayer() public {
        address predicted = factory.walletAddress(factory.blobAddress(blob), pkHash, address(0), 0);
        vm.deal(predicted, 5 ether); // funds arrive before the wallet exists
        LetheQuantumWallet.Call[] memory calls = _send(alice, 1 ether);
        uint256 deadline = block.timestamp + 600;
        // the digest binds the predicted wallet address; compute it the same way the client does
        bytes32 callsHash = keccak256(abi.encodePacked(keccak256(abi.encode(alice, uint256(1 ether), keccak256("")))));
        bytes32 typeHash = keccak256(
            "LetheQuantumWallet.Execute(uint256 chainId,address wallet,uint256 nonce,uint256 deadline,uint256 fee,bytes32 callsHash)"
        );
        bytes32 d = keccak256(abi.encode(typeHash, block.chainid, predicted, uint256(0), deadline, uint256(0.05 ether), callsHash));
        bytes memory sig = _sign(SEED, d);
        vm.prank(relayer);
        uint256 g = gasleft();
        address w = factory.createAndExecute(blob, pkHash, address(0), 0, calls, deadline, 0.05 ether, sig, "");
        emit log_named_uint("gas: create blob + wallet + first send", g - gasleft());
        assertEq(w, predicted);
        assertEq(alice.balance, 1 ether);
        assertEq(relayer.balance, 0.05 ether);
        assertEq(address(factory).balance, 0);
    }

    function test_erc1271() public {
        LetheQuantumWallet w = _wallet(address(0));
        bytes32 h = keccak256("hello");
        bytes memory sig = _sign(SEED, w.messageDigest(h));
        assertEq(w.isValidSignature(h, abi.encode(sig, bytes(""))), bytes4(0x1626ba7e));
        assertEq(w.isValidSignature(keccak256("other"), abi.encode(sig, bytes(""))), bytes4(0xffffffff));
    }
}
