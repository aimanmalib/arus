// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ArusSettlement} from "../src/ArusSettlement.sol";
import {PqcSigner} from "./MockPqc.sol";

/// Shared set-up and a batch builder that mirrors the TypeScript sequencer (src/core/batch.ts).
abstract contract ArusBase is Test, PqcSigner {
    ArusSettlement internal arus;

    address internal operator = makeAddr("operator");
    address internal sequencer = makeAddr("sequencer");
    address internal watchtower = makeAddr("watchtower");
    address internal relayer = makeAddr("relayer");
    address[3] internal houses = [makeAddr("house1"), makeAddr("house2"), makeAddr("house3")];
    address[3] internal meters = [makeAddr("meter1"), makeAddr("meter2"), makeAddr("meter3")];

    uint64 internal constant WINDOW = 120;
    uint64 internal constant PERIOD = 3600;
    uint256 internal constant TARIFF = 1e12; // wei per Wh
    uint256 internal constant SLASH = 0.5 ether;
    uint256 internal constant CBOND = 0.05 ether;
    uint64 internal constant RESPONSE = 60;
    uint64 internal constant START = 1_800_000_000;

    /// A built batch: header, leaves, the readings behind each leaf, and the leaf hashes of the padded tree.
    struct Built {
        ArusSettlement.Header header;
        ArusSettlement.Leaf[] leaves;
        ArusSettlement.Readings[] readings;
        bytes[][] sigs;
        bytes32[] tree; // padded leaf level
    }

    function setUp() public virtual {
        installMock();
        register(sequencer, 1);
        register(watchtower, 2);
        for (uint256 i = 0; i < 3; i++) {
            register(meters[i], 10 + i);
        }
        vm.warp(START);
        vm.prank(operator);
        arus = new ArusSettlement(sequencer, watchtower, WINDOW, PERIOD, TARIFF, SLASH, CBOND, RESPONSE);
        vm.startPrank(operator);
        for (uint256 i = 0; i < 3; i++) {
            arus.enrol(houses[i], meters[i]);
        }
        vm.stopPrank();
        vm.deal(sequencer, 100 ether);
        vm.deal(operator, 100 ether);
        vm.prank(sequencer);
        arus.postBond{value: 2 ether}();
        vm.prank(operator);
        arus.fundPool{value: 10 ether}();
    }

    /// The period that ended most recently.
    function lastPeriod() internal view returns (uint64) {
        return uint64(block.timestamp / PERIOD) - 1;
    }

    /// Four 15-minute readings per household; `whs[h][j]` is reading j of household h.
    function standardWhs(uint32 base) internal pure returns (uint32[][] memory whs) {
        whs = new uint32[][](3);
        for (uint256 h = 0; h < 3; h++) {
            whs[h] = new uint32[](4);
            for (uint256 j = 0; j < 4; j++) {
                whs[h][j] = base + uint32(h * 10 + j);
            }
        }
    }

    function build(uint64 period, uint32[][] memory whs) internal view returns (Built memory b) {
        return buildWith(period, whs, 0, 0);
    }

    /// Build a batch for `period`. `inflate` adds Wh to leaf `victim` without a reading behind it (a lying sequencer).
    function buildWith(uint64 period, uint32[][] memory whs, uint64 inflate, uint256 victim)
        internal
        view
        returns (Built memory b)
    {
        uint256 n = whs.length;
        b.leaves = new ArusSettlement.Leaf[](n);
        b.readings = new ArusSettlement.Readings[](n);
        b.sigs = new bytes[][](n);
        uint64 total = 0;
        uint32 count = 0;
        for (uint256 h = 0; h < n; h++) {
            (b.leaves[h], b.readings[h], b.sigs[h]) = makeLeaf(h, period, whs[h], h == victim ? inflate : 0);
            total += b.leaves[h].wh;
            count += b.leaves[h].readingCount;
        }
        uint64 index = arus.batchCount();
        b.tree = padded(index, b.leaves);
        b.header = ArusSettlement.Header({
            index: index,
            prevHeaderHash: arus.lastHeaderHash(),
            stateRoot: rootOf(b.tree),
            dataHash: keccak256(abi.encode("data", index)),
            period: period,
            totalWh: total,
            // forge-lint: disable-next-line(unsafe-typecast)
            leafCount: uint32(n),
            readingCount: count
        });
    }

    function makeLeaf(uint256 h, uint64 period, uint32[] memory whs, uint64 inflate)
        internal
        view
        returns (ArusSettlement.Leaf memory leaf, ArusSettlement.Readings memory r, bytes[] memory sigs)
    {
        bytes32 readingsHash;
        uint64 sum;
        (r, sigs, readingsHash, sum) = signReadings(meters[h], period, whs);
        leaf.leafIndex = uint32(h);
        leaf.household = houses[h];
        leaf.meter = meters[h];
        leaf.wh = sum + inflate;
        leaf.readingCount = uint32(whs.length);
        leaf.readingsHash = readingsHash;
        leaf.envelopeHash = keccak256(abi.encode("envelope", h, period));
    }

    function signReadings(address meter, uint64 period, uint32[] memory whs)
        internal
        view
        returns (ArusSettlement.Readings memory r, bytes[] memory sigs, bytes32 readingsHash, uint64 sum)
    {
        uint256 n = whs.length;
        r.slots = new uint64[](n);
        r.whs = new uint32[](n);
        r.sigHashes = new bytes32[](n);
        sigs = new bytes[](n);
        bytes memory packed;
        for (uint256 j = 0; j < n; j++) {
            uint64 slot = period * PERIOD + uint64(j) * 900;
            r.slots[j] = slot;
            r.whs[j] = whs[j];
            sigs[j] = sign(meter, arus.readingMessage(meter, slot, whs[j]));
            r.sigHashes[j] = keccak256(sigs[j]);
            packed = bytes.concat(packed, arus.readingHash(meter, slot, whs[j], r.sigHashes[j]));
            sum += whs[j];
        }
        readingsHash = keccak256(packed);
    }

    function padded(uint64 index, ArusSettlement.Leaf[] memory leaves) internal view returns (bytes32[] memory level) {
        uint256 size = 1;
        while (size < leaves.length) size <<= 1;
        level = new bytes32[](size);
        for (uint256 i = 0; i < leaves.length; i++) {
            level[i] = this.leafHashOf(index, leaves[i]);
        }
    }

    /// External so memory leaves can be passed as calldata to the contract's pure leafHash.
    function leafHashOf(uint64 index, ArusSettlement.Leaf calldata leaf) external view returns (bytes32) {
        return arus.leafHash(index, leaf);
    }

    function rootOf(bytes32[] memory level) internal pure returns (bytes32) {
        while (level.length > 1) {
            bytes32[] memory up = new bytes32[](level.length / 2);
            for (uint256 i = 0; i < up.length; i++) {
                up[i] = keccak256(abi.encodePacked(level[2 * i], level[2 * i + 1]));
            }
            level = up;
        }
        return level[0];
    }

    function pathOf(bytes32[] memory level, uint256 i) internal pure returns (bytes32[] memory path) {
        uint256 depth = 0;
        while ((uint256(1) << depth) < level.length) depth++;
        path = new bytes32[](depth);
        for (uint256 d = 0; d < depth; d++) {
            path[d] = level[i ^ 1];
            bytes32[] memory up = new bytes32[](level.length / 2);
            for (uint256 k = 0; k < up.length; k++) {
                up[k] = keccak256(abi.encodePacked(level[2 * k], level[2 * k + 1]));
            }
            level = up;
            i >>= 1;
        }
    }

    function submit(Built memory b) internal {
        bytes memory sig = sign(sequencer, this.headerMessageOf(b.header));
        vm.prank(relayer);
        arus.submitBatch(b.header, sig);
    }

    function headerMessageOf(ArusSettlement.Header calldata h) external view returns (bytes memory) {
        return arus.headerMessage(h);
    }

    /// Fraud provers are paid from the bond; the test contract proves some frauds itself.
    receive() external payable virtual {}

    function submitHonest() internal returns (Built memory b) {
        b = build(lastPeriod(), standardWhs(100));
        submit(b);
    }
}
