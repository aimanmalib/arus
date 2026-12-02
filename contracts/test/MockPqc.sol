// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";

/// Stand-in for both post-quantum precompiles. Copied from aimanmalib/ikrar contracts/test/MockPqc.sol (Apache-2.0, built
/// during the fest; pattern from aimanmalib/sisir). Etched at 0x…0a01 (pqcVerify) and 0x…0a02 (pqcKeyStatus); keys are
/// set on the 0x…0a02 copy. ML-DSA-87 is not computed here: a "signature" is valid when it is 4627 bytes long and starts
/// with keccak256(pubkey, message). The real precompiles run on the testnet (evidence/).
contract MockPqc {
    struct Key {
        bool registered;
        uint8 algorithmId;
        bytes pubkey;
        bool possessionProven;
    }

    mapping(address => Key) internal keys;

    function setKey(address account, bool registered, uint8 algorithmId, bytes calldata pubkey, bool proven) external {
        keys[account] = Key(registered, algorithmId, pubkey, proven);
    }

    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool) {
        Key storage k = keys[account];
        return (k.registered, k.algorithmId, k.pubkey, k.possessionProven);
    }

    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        pure
        returns (bool)
    {
        if (pubkey.length != 2592 || signature.length != 4627) return false;
        return bytes32(signature[:32]) == keccak256(abi.encode(pubkey, message));
    }
}

/// Test helper: registers mock keys and makes mock signatures.
abstract contract PqcSigner {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address internal constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address internal constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;
    MockPqc internal pqc = MockPqc(PQC_KEY_STATUS);
    mapping(address => bytes) internal pubkeyOf;

    function installMock() internal {
        VM.etch(PQC_VERIFY, type(MockPqc).runtimeCode);
        VM.etch(PQC_KEY_STATUS, type(MockPqc).runtimeCode);
    }

    function keyOf(uint256 seed) internal pure returns (bytes memory k) {
        k = new bytes(2592);
        bytes32 h = keccak256(abi.encode(seed));
        for (uint256 i = 0; i < 32; i++) {
            k[i] = h[i];
        }
    }

    function register(address account, uint256 seed) internal {
        pubkeyOf[account] = keyOf(seed);
        pqc.setKey(account, true, 1, pubkeyOf[account], true);
    }

    function sign(address account, bytes memory message) internal view returns (bytes memory sig) {
        sig = new bytes(4627);
        bytes32 h = keccak256(abi.encode(pubkeyOf[account], message));
        for (uint256 i = 0; i < 32; i++) {
            sig[i] = h[i];
        }
    }
}
