// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {IMLDSAVerifier} from "./mldsa/IMLDSAVerifier.sol";

/// @title  LetheQuantumWallet
/// @notice A smart wallet that only moves funds with a post-quantum signature.
///
///         Every action needs an ML-DSA-44 (FIPS 204) signature from the owner's key, checked on-chain
///         by the vendored MLDSA44Verifier. Optionally the owner also names an ECDSA cosigner, and then
///         every action needs both signatures ("hybrid"): safe against today's attacks through ECDSA
///         and against quantum attacks through ML-DSA.
///
///         Anyone may submit a signed action (usually Lethe's relayer). The owner signs a fee in HYPE
///         that the wallet pays to whoever submits it, so the owner never needs a gas-paying EOA.
///
///         Key material: the verifier reads the owner's expanded public key from a data contract
///         (`pkBlob`) built in the owner's browser from the owner's own key. The verifier cannot check
///         on-chain that a blob came from a genuine key (its SAFETY.md section 3.1), so the owner's
///         client re-derives the blob from its key and compares it with the deployed code before
///         trusting a wallet. `pkHash` (keccak256 of the 1,312-byte public key) lets anyone do the same.
///
/// @dev    UNAUDITED. The ML-DSA verifier it relies on is unaudited research code as well.
contract LetheQuantumWallet {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    /// @dev EIP-712-style type string, hashed into every digest so a signature for one wallet, chain
    ///      or action can never be replayed as another.
    bytes32 public constant EXECUTE_TYPEHASH = keccak256(
        "LetheQuantumWallet.Execute(uint256 chainId,address wallet,uint256 nonce,uint256 deadline,uint256 fee,bytes32 callsHash)"
    );
    bytes32 public constant MESSAGE_TYPEHASH =
        keccak256("LetheQuantumWallet.Message(uint256 chainId,address wallet,bytes32 hash)");
    uint256 public constant PK_BLOB_SIZE = 20545;

    IMLDSAVerifier public immutable verifier;

    address public pkBlob;
    bytes32 public pkHash;
    address public cosigner;
    uint256 public nonce;

    uint256 private _locked = 1;

    event Executed(uint256 indexed nonce, bytes32 digest, uint256 fee, address relayer);
    event KeyRotated(address pkBlob, bytes32 pkHash);
    event CosignerChanged(address cosigner);
    event Received(address indexed from, uint256 amount);

    error Expired();
    error BadSignature();
    error BadCosignature();
    error BadBlob();
    error OnlySelf();
    error Reentrant();
    error CallFailed(uint256 index, bytes reason);
    error FeeFailed();

    modifier onlySelf() {
        if (msg.sender != address(this)) revert OnlySelf();
        _;
    }

    constructor(IMLDSAVerifier verifier_, address pkBlob_, bytes32 pkHash_, address cosigner_) {
        verifier = verifier_;
        _setKey(pkBlob_, pkHash_);
        cosigner = cosigner_;
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    // ------------------------------------------------------------------ actions

    /// @notice Run `calls` in order, signed by the owner. Pays `fee` (in HYPE) to the submitter.
    /// @param pqSig  2,420-byte ML-DSA-44 signature over `executeDigest(...)` (as a 32-byte message)
    /// @param cosig  65-byte ECDSA personal_sign (EIP-191) signature over the same digest, required only
    ///               if a cosigner is set
    function execute(Call[] calldata calls, uint256 deadline, uint256 fee, bytes calldata pqSig, bytes calldata cosig)
        external
        returns (bytes[] memory results)
    {
        if (_locked != 1) revert Reentrant();
        _locked = 2;
        if (block.timestamp > deadline) revert Expired();

        uint256 n = nonce;
        bytes32 digest = executeDigest(calls, n, deadline, fee);
        nonce = n + 1; // consumed before any external call
        _authorize(digest, pqSig, cosig);

        results = new bytes[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) revert CallFailed(i, ret);
            results[i] = ret;
        }
        if (fee != 0) {
            (bool paid,) = payable(msg.sender).call{value: fee}("");
            if (!paid) revert FeeFailed();
        }
        emit Executed(n, digest, fee, msg.sender);
        _locked = 1;
    }

    /// @notice The digest the owner signs for an `execute`.
    function executeDigest(Call[] calldata calls, uint256 nonce_, uint256 deadline, uint256 fee)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(EXECUTE_TYPEHASH, block.chainid, address(this), nonce_, deadline, fee, hashCalls(calls)));
    }

    function hashCalls(Call[] calldata calls) public pure returns (bytes32) {
        bytes32[] memory hs = new bytes32[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            hs[i] = keccak256(abi.encode(calls[i].to, calls[i].value, keccak256(calls[i].data)));
        }
        return keccak256(abi.encodePacked(hs));
    }

    // ------------------------------------------------------------ settings (self-calls)

    /// @notice Move the wallet to a new ML-DSA key. Only through a signed `execute` to this wallet.
    function rotateKey(address newBlob, bytes32 newPkHash) external onlySelf {
        _setKey(newBlob, newPkHash);
    }

    /// @notice Turn hybrid mode on (an ECDSA cosigner) or off (address(0)). Only through `execute`.
    function setCosigner(address newCosigner) external onlySelf {
        cosigner = newCosigner;
        emit CosignerChanged(newCosigner);
    }

    // ------------------------------------------------------------------ ERC-1271

    /// @notice ERC-1271. `signature` is abi.encode(pqSig, cosig) over `messageDigest(hash)`.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (bytes memory pqSig, bytes memory cosig) = abi.decode(signature, (bytes, bytes));
        bytes32 d = messageDigest(hash);
        if (!verifier.verify(pkBlob, abi.encodePacked(d), pqSig)) return 0xffffffff;
        if (cosigner != address(0)) {
            (address who, ECDSA.RecoverError err,) = ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(d), cosig);
            if (err != ECDSA.RecoverError.NoError || who != cosigner) return 0xffffffff;
        }
        return 0x1626ba7e;
    }

    function messageDigest(bytes32 hash) public view returns (bytes32) {
        return keccak256(abi.encode(MESSAGE_TYPEHASH, block.chainid, address(this), hash));
    }

    // -------------------------------------------------------------- token hooks

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return 0x150b7a02;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return 0xf23a6e61;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return 0xbc197c81;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == 0x150b7a02 || id == 0x4e2312e0 || id == 0x1626ba7e;
    }

    // ------------------------------------------------------------------ internal

    function _authorize(bytes32 digest, bytes calldata pqSig, bytes calldata cosig) private view {
        // only the stored blob is ever passed to the verifier (SAFETY.md 3.1 shape (b))
        if (!verifier.verify(pkBlob, abi.encodePacked(digest), pqSig)) revert BadSignature();
        address c = cosigner;
        if (c != address(0)) {
            (address who, ECDSA.RecoverError err,) = ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(digest), cosig);
            if (err != ECDSA.RecoverError.NoError || who != c) revert BadCosignature();
        }
    }

    function _setKey(address blob, bytes32 hash) private {
        // a blob is exactly 20,545 bytes of code starting with 0x00 (prepare.py's EIP-3541 prefix)
        if (blob.code.length != PK_BLOB_SIZE || hash == bytes32(0)) revert BadBlob();
        bytes memory first = new bytes(1);
        assembly {
            extcodecopy(blob, add(first, 32), 0, 1)
        }
        if (first[0] != 0x00) revert BadBlob();
        pkBlob = blob;
        pkHash = hash;
        emit KeyRotated(blob, hash);
    }
}
