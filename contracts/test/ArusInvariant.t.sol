// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {ArusSettlement} from "../src/ArusSettlement.sol";
import {ArusBase} from "./ArusBase.sol";

/// Drives the settlement contract through random honest and lying batches, fraud proofs, time, finalization and
/// withdrawals. The invariants below hold after every call.
contract ArusHandler is ArusBase {
    uint256 public ghostPoolFunded;
    uint256 public ghostBonded;
    uint256 public ghostRewards;
    /// The half of each slash that v3 sends to the withdrawal pool.
    uint256 public ghostSlashToPool;
    mapping(uint64 => uint256) public paidFrom; // withdrawals per batch
    mapping(uint64 => bool) public lied; // the batch carried an inflated leaf
    mapping(uint64 => bytes) internal built;
    mapping(uint64 => uint256) internal victimOf;
    mapping(uint64 => bool) public garbage; // the victim leaf commits readings nobody can show
    mapping(uint64 => bool) public challenged; // a garbage batch's bad leaf was challenged in time
    uint256 public ghostChallengeIn;
    uint256 public ghostChallengeOut;

    constructor(ArusSettlement arus_) {
        arus = arus_;
        pubkeyOf[sequencer] = keyOf(1);
        pubkeyOf[watchtower] = keyOf(2);
        for (uint256 i = 0; i < 3; i++) {
            pubkeyOf[meters[i]] = keyOf(10 + i);
        }
        ghostPoolFunded = arus_.pool();
        ghostBonded = arus_.bond();
    }

    function setUp() public pure override {}

    function submitBatch(uint8 back, uint32 base, uint32 inflate, uint8 victim) external {
        uint64 p = lastPeriod() - (back % 48);
        if (arus.periodHolder(p) != 0 || arus.bond() < SLASH) return;
        uint256 v = victim % 3;
        uint64 extra = inflate % 4 == 0 ? uint64(inflate % 100_000) + 1 : 0;
        Built memory b = buildWith(p, standardWhs(base % 100_000), extra, v);
        bool junk = extra == 0 && inflate % 7 == 1;
        if (junk) {
            b.leaves[v].readingsHash = keccak256(abi.encode("nothing", base));
            b.tree = padded(b.header.index, b.leaves);
            b.header.stateRoot = rootOf(b.tree);
        }
        uint64 index = b.header.index;
        submit(b);
        built[index] = abi.encode(b);
        lied[index] = extra != 0;
        garbage[index] = junk;
        victimOf[index] = v;
    }

    function challenge(uint8 i, uint8 leaf) external {
        uint64 n = arus.batchCount();
        if (n == 0) return;
        uint64 index = uint64(i % n);
        vm.deal(address(this), CBOND);
        arus.challengeLeaf{value: CBOND}(index, uint32(leaf % 3));
        ghostChallengeIn += CBOND;
        if (garbage[index] && leaf % 3 == victimOf[index]) challenged[index] = true;
    }

    function answer(uint8 i) external {
        uint64 n = arus.batchCount();
        if (n == 0) return;
        uint64 index = uint64(i % n);
        (, uint32 k,, bool open) = arus.challengeOf(index);
        if (!open) return;
        Built memory b = abi.decode(built[index], (Built));
        arus.answerChallenge(index, b.leaves[k], pathOf(b.tree, k), b.readings[k], b.sigs[k]);
        ghostChallengeOut += CBOND;
    }

    function rejectUnanswered(uint8 i) external {
        uint64 n = arus.batchCount();
        if (n == 0) return;
        uint64 index = uint64(i % n);
        uint256 before = arus.bond();
        arus.rejectUnanswered(index);
        uint256 slash = before - arus.bond();
        ghostRewards += slash;
        ghostSlashToPool += slash - slash / 2;
        ghostChallengeOut += CBOND;
    }

    function proveFraud(uint8 i) external {
        uint64 n = arus.batchCount();
        if (n == 0) return;
        uint64 index = uint64(i % n);
        if (!lied[index]) return;
        Built memory b = abi.decode(built[index], (Built));
        uint256 v = victimOf[index];
        uint256 before = arus.bond();
        bool open = arus.isChallengeOpen(index);
        arus.proveBadTotal(index, b.leaves[v], pathOf(b.tree, v), b.readings[v]);
        uint256 slash = before - arus.bond();
        ghostRewards += slash;
        ghostSlashToPool += slash - slash / 2;
        if (open) ghostChallengeOut += CBOND;
    }

    function warp(uint16 dt) external {
        vm.warp(block.timestamp + (dt % 600));
    }

    function finalize(uint8 i) external {
        uint64 n = arus.batchCount();
        if (n == 0) return;
        arus.finalize(uint64(i % n));
    }

    function withdraw(uint8 i, uint8 leaf) external {
        uint64 n = arus.batchCount();
        if (n == 0) return;
        uint64 index = uint64(i % n);
        Built memory b = abi.decode(built[index], (Built));
        uint256 k = leaf % b.leaves.length;
        uint256 before = arus.pool();
        arus.withdraw(index, b.leaves[k], pathOf(b.tree, k));
        paidFrom[index] += before - arus.pool();
    }

    function fundPool(uint96 amount) external {
        amount = uint96(bound(amount, 0, 5 ether));
        vm.deal(address(this), amount);
        arus.fundPool{value: amount}();
        ghostPoolFunded += amount;
    }

    function postBond(uint96 amount) external {
        amount = uint96(bound(amount, 0, 2 ether));
        vm.deal(address(this), amount);
        arus.postBond{value: amount}();
        ghostBonded += amount;
    }

    receive() external payable override {}
}

contract ArusInvariantTest is ArusBase {
    ArusHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new ArusHandler(arus);
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](10);
        selectors[0] = ArusHandler.submitBatch.selector;
        selectors[1] = ArusHandler.proveFraud.selector;
        selectors[2] = ArusHandler.warp.selector;
        selectors[3] = ArusHandler.finalize.selector;
        selectors[4] = ArusHandler.withdraw.selector;
        selectors[5] = ArusHandler.fundPool.selector;
        selectors[6] = ArusHandler.postBond.selector;
        selectors[7] = ArusHandler.challenge.selector;
        selectors[8] = ArusHandler.answer.selector;
        selectors[9] = ArusHandler.rejectUnanswered.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// The contract holds exactly the bond, the pool and the open challenge bonds: nothing is stuck, nothing paid twice.
    function invariant_balanceIsBondPlusPoolPlusChallenges() public view {
        // QOR credited to provers, challengers and the sequencer stays in the contract until it is claimed.
        assertEq(address(arus).balance, arus.bond() + arus.pool() + arus.challengeBonds() + arus.totalOwed());
        assertEq(arus.challengeBonds(), handler.ghostChallengeIn() - handler.ghostChallengeOut());
    }

    function invariant_poolAccounting() public view {
        assertEq(arus.pool() + arus.totalPaid(), handler.ghostPoolFunded() + handler.ghostSlashToPool());
        assertEq(arus.bond() + handler.ghostRewards(), handler.ghostBonded());
    }

    /// Paid QOR is always the credited Wh at the tariff, and credits add up across households.
    function invariant_paidMatchesCreditedWh() public view {
        assertEq(arus.totalPaid(), arus.totalCreditedWh() * TARIFF);
        uint256 sum = 0;
        for (uint256 i = 0; i < 3; i++) {
            sum += arus.creditedWh(houses[i]);
        }
        assertEq(sum, arus.totalCreditedWh());
    }

    /// A batch whose readings nobody can show never finalizes.
    function invariant_unshowableBatchesNeverSettle() public view {
        uint64 n = arus.batchCount();
        for (uint64 i = 0; i < n; i++) {
            if (handler.garbage(i) && handler.challenged(i)) {
                assertTrue(arus.batchOf(i).status != ArusSettlement.Status.Finalized);
            }
        }
    }

    /// A rejected batch never paid anything, and a live period has exactly one live holder.
    function invariant_rejectedBatchesNeverPay() public view {
        uint64 n = arus.batchCount();
        for (uint64 i = 0; i < n; i++) {
            ArusSettlement.Batch memory b = arus.batchOf(i);
            if (b.status == ArusSettlement.Status.Rejected) {
                assertEq(handler.paidFrom(i), 0);
            } else {
                assertEq(arus.periodHolder(b.period), i + 1);
            }
        }
    }
}
