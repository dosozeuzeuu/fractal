// SPDX-License-Identifier: MIT
pragma solidity 0.8.38;

import {IMLDSAVerifier} from "./mldsa/IMLDSAVerifier.sol";
import {LetheQuantumWallet} from "./LetheQuantumWallet.sol";

/// @title  LetheWalletFactory
/// @notice Deploys post-quantum key blobs and LetheQuantumWallets at addresses fixed by the owner's key,
///         so a wallet can receive funds before it exists on-chain. The first signed action deploys it
///         (`createAndExecute`), paying the relayer from the wallet's own balance.
contract LetheWalletFactory {
    uint256 public constant PK_BLOB_SIZE = 20545;
    IMLDSAVerifier public immutable verifier;

    event BlobDeployed(address indexed blob);
    event WalletCreated(address indexed wallet, address indexed blob, bytes32 pkHash, address cosigner, uint256 index);

    error BadBlob();
    error DeployFailed();

    constructor(IMLDSAVerifier verifier_) {
        verifier = verifier_;
    }

    // ----------------------------------------------------------------- blobs

    /// @dev Init code that returns everything after itself as the runtime code:
    ///      PUSH2 len, DUP1, PUSH1 0x0e, PUSH1 0, CODECOPY, PUSH1 0, RETURN, (pad) + blob.
    function blobInitCode(bytes memory blob) public pure returns (bytes memory) {
        return abi.encodePacked(hex"61", uint16(blob.length), hex"80600e6000396000f3", hex"0000", blob);
    }

    function blobAddress(bytes memory blob) public view returns (address) {
        return _create2Address(bytes32(0), keccak256(blobInitCode(blob)));
    }

    /// @notice Deploy a key blob (idempotent). The blob must come from prepare(pk) of the owner's key.
    function deployBlob(bytes calldata blob) public returns (address addr) {
        if (blob.length != PK_BLOB_SIZE || blob[0] != 0x00) revert BadBlob();
        addr = blobAddress(blob);
        if (addr.code.length != 0) return addr;
        bytes memory init = blobInitCode(blob);
        assembly {
            addr := create2(0, add(init, 32), mload(init), 0)
        }
        if (addr == address(0) || addr.code.length != PK_BLOB_SIZE) revert DeployFailed();
        emit BlobDeployed(addr);
    }

    // --------------------------------------------------------------- wallets

    function walletAddress(address blob, bytes32 pkHash, address cosigner, uint256 index)
        public
        view
        returns (address)
    {
        bytes memory init =
            abi.encodePacked(type(LetheQuantumWallet).creationCode, abi.encode(verifier, blob, pkHash, cosigner));
        return _create2Address(_salt(blob, pkHash, cosigner, index), keccak256(init));
    }

    function createWallet(address blob, bytes32 pkHash, address cosigner, uint256 index)
        public
        returns (LetheQuantumWallet wallet)
    {
        address predicted = walletAddress(blob, pkHash, cosigner, index);
        if (predicted.code.length != 0) return LetheQuantumWallet(payable(predicted));
        wallet = new LetheQuantumWallet{salt: _salt(blob, pkHash, cosigner, index)}(verifier, blob, pkHash, cosigner);
        emit WalletCreated(address(wallet), blob, pkHash, cosigner, index);
    }

    /// @notice Deploy the blob and the wallet if needed, then run the wallet's first signed action.
    ///         The wallet pays `fee` to msg.sender, which is how a relayer is repaid for deploying it.
    function createAndExecute(
        bytes calldata blob,
        bytes32 pkHash,
        address cosigner,
        uint256 index,
        LetheQuantumWallet.Call[] calldata calls,
        uint256 deadline,
        uint256 fee,
        bytes calldata pqSig,
        bytes calldata cosig
    ) external returns (address walletAddr) {
        address b = deployBlob(blob);
        LetheQuantumWallet w = createWallet(b, pkHash, cosigner, index);
        walletAddr = address(w);
        // the wallet pays the fee to its caller (this factory); pass it on to the relayer
        uint256 before = address(this).balance;
        w.execute(calls, deadline, fee, pqSig, cosig);
        uint256 got = address(this).balance - before;
        if (got != 0) {
            (bool ok,) = payable(msg.sender).call{value: got}("");
            if (!ok) revert DeployFailed();
        }
    }

    receive() external payable {}

    function _salt(address blob, bytes32 pkHash, address cosigner, uint256 index) private pure returns (bytes32) {
        return keccak256(abi.encode(blob, pkHash, cosigner, index));
    }

    function _create2Address(bytes32 salt, bytes32 initHash) private view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initHash)))));
    }
}
