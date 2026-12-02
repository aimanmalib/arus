// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {ArusSettlement} from "../src/ArusSettlement.sol";
import {ArusBase} from "./ArusBase.sol";

contract ArusSettlementTest is ArusBase {
    event BatchSubmitted(
        uint64 indexed index,
        bytes32 indexed headerHash,
        bytes32 stateRoot,
        bytes32 dataHash,
        uint64 period,
        uint64 totalWh,
        uint32 leafCount,
        uint32 readingCount,
        uint64 challengeEnds
    );
    event BatchRejected(
        uint64 indexed index, ArusSettlement.Fraud fraud, uint32 leafIndex, address indexed prover, uint256 reward
    );
    event Withdrawn(
        uint64 indexed index, uint32 leafIndex, address indexed household, uint64 period, uint64 wh, uint256 paid
    );

    // ---------------------------------------------------------------- set-up

    function test_constructorRefusesBadParties() public {
        vm.expectRevert(ArusSettlement.BadParty.selector);
        new ArusSettlement(address(0), watchtower, WINDOW, PERIOD, TARIFF, SLASH, CBOND, RESPONSE);
        vm.expectRevert(ArusSettlement.BadParty.selector);
        new ArusSettlement(sequencer, sequencer, WINDOW, PERIOD, TARIFF, SLASH, CBOND, RESPONSE);
        vm.expectRevert(ArusSettlement.BadHeader.selector);
        new ArusSettlement(sequencer, watchtower, 0, PERIOD, TARIFF, SLASH, CBOND, RESPONSE);
        vm.expectRevert(ArusSettlement.BadHeader.selector);
        new ArusSettlement(sequencer, watchtower, WINDOW, 1000, TARIFF, SLASH, CBOND, RESPONSE);
        vm.expectRevert(ArusSettlement.BadHeader.selector);
        new ArusSettlement(sequencer, watchtower, WINDOW, 900 * 97, TARIFF, SLASH, CBOND, RESPONSE);
    }

    function test_enrolOnlyByOperatorAndOnlyQuantumReadyMeters() public {
        address h = makeAddr("house4");
        address m = makeAddr("meter4");
        vm.expectRevert(ArusSettlement.NotOperator.selector);
        arus.enrol(h, m);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.NotQuantumReady.selector, m));
        arus.enrol(h, m);
        pqc.setKey(m, true, 1, keyOf(44), false); // registered, possession not proven
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.NotQuantumReady.selector, m));
        arus.enrol(h, m);
        register(m, 44);
        vm.prank(operator);
        arus.enrol(h, m);
        assertEq(arus.meterOf(h), m);
        assertEq(arus.householdOf(m), h);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.AlreadyEnrolled.selector, h));
        arus.enrol(h, meters[0]);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.AlreadyEnrolled.selector, meters[0]));
        arus.enrol(makeAddr("house5"), meters[0]);
    }

    // ---------------------------------------------------------------- submit

    function test_submitSettlesASignedHeader() public {
        Built memory b = build(lastPeriod(), standardWhs(100));
        bytes memory message = this.headerMessageOf(b.header);
        vm.expectEmit(true, true, true, true);
        emit BatchSubmitted(
            0,
            keccak256(message),
            b.header.stateRoot,
            b.header.dataHash,
            b.header.period,
            b.header.totalWh,
            3,
            12,
            uint64(block.timestamp) + WINDOW
        );
        submit(b);
        ArusSettlement.Batch memory s = arus.batchOf(0);
        assertEq(uint8(s.status), uint8(ArusSettlement.Status.Pending));
        assertEq(s.stateRoot, b.header.stateRoot);
        assertEq(arus.batchCount(), 1);
        assertEq(arus.lastHeaderHash(), keccak256(message));
        assertEq(arus.periodHolder(b.header.period), 1);
    }

    function test_submitRefusesAnyOtherSigner() public {
        Built memory b = build(lastPeriod(), standardWhs(100));
        bytes memory message = this.headerMessageOf(b.header);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BadSignature.selector, sequencer));
        arus.submitBatch(b.header, sign(watchtower, message));
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BadSignatureLength.selector, 65));
        arus.submitBatch(b.header, new bytes(65));
    }

    function test_submitRefusesATamperedHeader() public {
        Built memory b = build(lastPeriod(), standardWhs(100));
        bytes memory sig = sign(sequencer, this.headerMessageOf(b.header));
        b.header.totalWh += 1;
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BadSignature.selector, sequencer));
        arus.submitBatch(b.header, sig);
    }

    function test_submitRefusesASequencerWithoutAQuantumKey() public {
        pqc.setKey(sequencer, false, 0, "", false);
        Built memory b = build(lastPeriod(), standardWhs(100));
        bytes memory sig = new bytes(4627);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.NotQuantumReady.selector, sequencer));
        arus.submitBatch(b.header, sig);
    }

    function test_submitEnforcesOrderLinkAndPeriods() public {
        Built memory b = build(lastPeriod(), standardWhs(100));
        b.header.index = 1;
        bytes memory sig = sign(sequencer, this.headerMessageOf(b.header));
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BadIndex.selector, 0, 1));
        arus.submitBatch(b.header, sig);

        b = build(lastPeriod(), standardWhs(100));
        b.header.prevHeaderHash = bytes32(uint256(1));
        sig = sign(sequencer, this.headerMessageOf(b.header));
        vm.expectRevert(ArusSettlement.BadLink.selector);
        arus.submitBatch(b.header, sig);

        uint64 current = uint64(block.timestamp / PERIOD);
        b = build(current, standardWhs(100));
        sig = sign(sequencer, this.headerMessageOf(b.header));
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.PeriodNotOver.selector, current));
        arus.submitBatch(b.header, sig);

        submitHonest();
        b = build(lastPeriod(), standardWhs(7));
        sig = sign(sequencer, this.headerMessageOf(b.header));
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.PeriodTaken.selector, lastPeriod(), 0));
        arus.submitBatch(b.header, sig);
    }

    function test_submitRefusesBadCounts() public {
        Built memory b = build(lastPeriod(), standardWhs(100));
        b.header.leafCount = 0;
        bytes memory sig = sign(sequencer, this.headerMessageOf(b.header));
        vm.expectRevert(ArusSettlement.BadHeader.selector);
        arus.submitBatch(b.header, sig);
        b.header.leafCount = 3;
        b.header.readingCount = 3 * 96 + 1;
        sig = sign(sequencer, this.headerMessageOf(b.header));
        vm.expectRevert(ArusSettlement.BadHeader.selector);
        arus.submitBatch(b.header, sig);
    }

    function test_submitNeedsABondThatCoversOneSlash() public {
        vm.prank(operator);
        ArusSettlement fresh = new ArusSettlement(sequencer, watchtower, WINDOW, PERIOD, TARIFF, SLASH, CBOND, RESPONSE);
        ArusSettlement.Header memory h = ArusSettlement.Header(0, bytes32(0), bytes32(uint256(1)), 0, 1, 1, 1, 1);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BondTooLow.selector, 0, SLASH));
        fresh.submitBatch(h, new bytes(4627));
    }

    // ---------------------------------------------------------------- attest, finalize, receipt

    function test_watchtowerAttestsWithItsOwnKeyOnce() public {
        submitHonest();
        bytes memory message = arus.attestMessage(0);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BadSignature.selector, watchtower));
        arus.attest(0, sign(sequencer, message));
        arus.attest(0, sign(watchtower, message));
        assertTrue(arus.batchOf(0).attested);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.AlreadyAttested.selector, 0));
        arus.attest(0, sign(watchtower, message));
    }

    function test_finalizeWaitsForTheWindowThenIssuesAReceipt() public {
        submitHonest();
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.WindowOpen.selector, 0, START + WINDOW));
        arus.finalize(0);
        arus.attest(0, sign(watchtower, arus.attestMessage(0)));
        vm.warp(START + WINDOW);
        arus.finalize(0);
        ArusSettlement.Batch memory s = arus.batchOf(0);
        assertEq(uint8(s.status), uint8(ArusSettlement.Status.Finalized));
        assertEq(s.finalizedAt, START + WINDOW);
        assertTrue(arus.verifyReceipt(0, s.receiptId));
        assertFalse(arus.verifyReceipt(0, bytes32(uint256(s.receiptId) ^ 1)));
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.WrongStatus.selector, 0, ArusSettlement.Status.Finalized));
        arus.finalize(0);
    }

    function test_receiptIdIsRecomputable() public {
        Built memory b = submitHonest();
        vm.warp(START + WINDOW + 5);
        arus.finalize(0);
        ArusSettlement.Batch memory s = arus.batchOf(0);
        bytes32 expected = keccak256(
            abi.encodePacked(
                arus.RECEIPT_DOMAIN(),
                block.chainid,
                address(arus),
                uint64(0),
                s.headerHash,
                b.header.stateRoot,
                b.header.dataHash,
                b.header.period,
                s.submittedAt,
                s.finalizedAt,
                false
            )
        );
        assertEq(s.receiptId, expected);
    }

    // ---------------------------------------------------------------- withdraw

    function test_withdrawPaysTheHouseholdOnceFromAFinalizedBatch() public {
        Built memory b = submitHonest();
        bytes32[] memory path = pathOf(b.tree, 1);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.WrongStatus.selector, 0, ArusSettlement.Status.Pending));
        arus.withdraw(0, b.leaves[1], path);
        vm.warp(START + WINDOW);
        arus.finalize(0);
        uint256 before = houses[1].balance;
        vm.expectEmit(true, true, true, true);
        emit Withdrawn(0, 1, houses[1], b.header.period, b.leaves[1].wh, b.leaves[1].wh * TARIFF);
        vm.prank(relayer); // anyone may send it; the money goes to the household
        arus.withdraw(0, b.leaves[1], path);
        assertEq(houses[1].balance - before, b.leaves[1].wh * TARIFF);
        assertEq(arus.creditedWh(houses[1]), b.leaves[1].wh);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.AlreadyWithdrawn.selector, 0, 1));
        arus.withdraw(0, b.leaves[1], path);
    }

    function test_withdrawRefusesALeafThatIsNotInTheBatch() public {
        Built memory b = submitHonest();
        vm.warp(START + WINDOW);
        arus.finalize(0);
        ArusSettlement.Leaf memory forged = b.leaves[0];
        forged.wh += 1;
        bytes32[] memory path = pathOf(b.tree, 0);
        vm.expectRevert(ArusSettlement.NotInBatch.selector);
        arus.withdraw(0, forged, path);
        forged = b.leaves[0];
        forged.household = relayer;
        vm.expectRevert(ArusSettlement.NotInBatch.selector);
        arus.withdraw(0, forged, path);
        vm.expectRevert(ArusSettlement.NotInBatch.selector);
        arus.withdraw(0, b.leaves[0], pathOf(b.tree, 1));
    }

    function test_withdrawNeedsAPoolThatCoversIt() public {
        vm.prank(operator);
        ArusSettlement fresh =
            new ArusSettlement(sequencer, watchtower, WINDOW, PERIOD, 1 ether, SLASH, CBOND, RESPONSE);
        vm.prank(operator);
        fresh.enrol(houses[0], meters[0]);
        vm.prank(sequencer);
        fresh.postBond{value: 1 ether}();
        ArusSettlement saved = arus;
        arus = fresh;
        uint32[][] memory whs = new uint32[][](1);
        whs[0] = new uint32[](1);
        whs[0][0] = 5;
        Built memory b = build(lastPeriod(), whs);
        submit(b);
        vm.warp(START + WINDOW);
        fresh.finalize(0);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.PoolTooLow.selector, 0, 5 ether));
        fresh.withdraw(0, b.leaves[0], pathOf(b.tree, 0));
        arus = saved;
    }

    // ---------------------------------------------------------------- fraud proofs

    function test_honestBatchCannotBeProvenFraudulent() public {
        Built memory b = submitHonest();
        for (uint256 h = 0; h < 3; h++) {
            vm.expectRevert(ArusSettlement.NoFraud.selector);
            arus.proveBadTotal(0, b.leaves[h], pathOf(b.tree, h), b.readings[h]);
            vm.expectRevert(ArusSettlement.NoFraud.selector);
            arus.proveBadSignature(
                0, b.leaves[h], pathOf(b.tree, h), b.readings[h], 2, b.sigs[h][2], pubkeyOf[meters[h]]
            );
        }
    }

    function test_inflatedTotalIsCaughtAndThePeriodFreed() public {
        uint64 p = lastPeriod();
        Built memory b = buildWith(p, standardWhs(100), 5000, 2);
        submit(b);
        address prover = makeAddr("prover");
        vm.expectEmit(true, true, true, true);
        emit BatchRejected(0, ArusSettlement.Fraud.BadTotal, 2, prover, SLASH / 2);
        vm.prank(prover);
        arus.proveBadTotal(0, b.leaves[2], pathOf(b.tree, 2), b.readings[2]);
        ArusSettlement.Batch memory s = arus.batchOf(0);
        assertEq(uint8(s.status), uint8(ArusSettlement.Status.Rejected));
        assertEq(s.prover, prover);
        assertEq(arus.owed(prover), SLASH / 2);
        vm.prank(prover);
        arus.claim();
        assertEq(prover.balance, SLASH / 2);
        assertEq(arus.bond(), 2 ether - SLASH);
        assertEq(arus.pool(), 10 ether + SLASH / 2);
        assertEq(arus.periodHolder(p), 0);
        // the rejected batch can never pay out
        vm.warp(START + WINDOW + 1);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.WrongStatus.selector, 0, ArusSettlement.Status.Rejected));
        arus.finalize(0);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.WrongStatus.selector, 0, ArusSettlement.Status.Rejected));
        arus.withdraw(0, b.leaves[2], pathOf(b.tree, 2));
        // the honest batch for the same period settles
        Built memory again = build(p, standardWhs(100));
        submit(again);
        assertEq(arus.periodHolder(p), 2);
        assertEq(again.header.prevHeaderHash, s.headerHash);
    }

    function test_forgedReadingSignatureIsCaught() public {
        uint64 p = lastPeriod();
        Built memory b = build(p, standardWhs(100));
        // the sequencer invents reading 3 of household 0: a signature from a key nobody registered
        bytes memory fake = new bytes(4627);
        fake[0] = 0x42;
        b.sigs[0][3] = fake;
        b.readings[0].sigHashes[3] = keccak256(fake);
        b.leaves[0].readingsHash = readingsHashOf(meters[0], b.readings[0]);
        b.tree = padded(0, b.leaves);
        b.header.stateRoot = rootOf(b.tree);
        submit(b);
        vm.expectRevert(ArusSettlement.NoFraud.selector);
        arus.proveBadTotal(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0]);
        vm.expectRevert(ArusSettlement.BadReadingIndex.selector);
        arus.proveBadSignature(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0], 2, fake, pubkeyOf[meters[0]]);
        arus.proveBadSignature(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0], 3, fake, pubkeyOf[meters[0]]);
        assertEq(uint8(arus.batchOf(0).fraud), uint8(ArusSettlement.Fraud.BadSignature));
    }

    // ---------------------------------------------------------------- v3: fixes from the independent review

    /// A leaf that leaves out some of the hour's readings (totals consistent, just low) is now provable.
    function test_leafMissingAReadingIsProvable() public {
        uint64 p = lastPeriod();
        uint32[][] memory whs = standardWhs(100);
        whs[1] = new uint32[](3); // house 2 shows three readings of the hour's four
        whs[1][0] = 100;
        whs[1][1] = 101;
        whs[1][2] = 102;
        Built memory b = build(p, whs);
        submit(b);
        arus.proveBadTotal(0, b.leaves[1], pathOf(b.tree, 1), b.readings[1]);
        assertEq(uint8(arus.batchOf(0).status), uint8(ArusSettlement.Status.Rejected));
    }

    /// Fraud proofs check the meter key pinned at enrolment: rotating the key later cannot make honest readings look
    /// forged, and a proof must bring that exact key.
    function test_meterKeyIsPinnedAtEnrolment() public {
        Built memory b = submitHonest();
        bytes memory enrolled = pubkeyOf[meters[0]];
        register(meters[0], 999); // the meter's key rotates on chain
        vm.expectRevert(ArusSettlement.NoFraud.selector);
        arus.proveBadSignature(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0], 1, b.sigs[0][1], enrolled);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BadMeterKey.selector, meters[0]));
        arus.proveBadSignature(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0], 1, b.sigs[0][1], pubkeyOf[meters[0]]);
    }

    /// A challenger that cannot receive QOR no longer blocks the rejection: payouts are credited, then claimed.
    function test_challengerThatRefusesQorCannotBlockARejection() public {
        uint64 p = lastPeriod();
        Built memory b = build(p, standardWhs(100));
        b.leaves[1].readingsHash = keccak256("nothing");
        b.tree = padded(0, b.leaves);
        b.header.stateRoot = rootOf(b.tree);
        submit(b);
        NoReceive refuser = new NoReceive();
        vm.deal(address(refuser), 1 ether);
        refuser.challenge{value: 0}(arus, 0, 1, CBOND);
        vm.warp(START + RESPONSE + 1);
        arus.rejectUnanswered(0);
        assertEq(uint8(arus.batchOf(0).status), uint8(ArusSettlement.Status.Rejected));
        assertEq(arus.owed(address(refuser)), CBOND + SLASH / 2);
    }

    function test_readingFromAnotherMeterIsCaught() public {
        uint64 p = lastPeriod();
        Built memory b = build(p, standardWhs(100));
        // household 0's leaf claims meter 1 (enrolled to household 1), with readings meter 1 really signed
        (ArusSettlement.Readings memory r,, bytes32 rh, uint64 sum) = signReadings(meters[1], p, b.readings[0].whs);
        b.leaves[0].meter = meters[1];
        b.leaves[0].readingsHash = rh;
        b.leaves[0].wh = sum;
        b.tree = padded(0, b.leaves);
        b.header.stateRoot = rootOf(b.tree);
        submit(b);
        arus.proveBadTotal(0, b.leaves[0], pathOf(b.tree, 0), r);
        assertEq(uint8(arus.batchOf(0).status), uint8(ArusSettlement.Status.Rejected));
    }

    function test_repeatedOrStraySlotsAreCaught() public {
        uint64 p = lastPeriod();
        // slot outside the period
        Built memory b = build(p, standardWhs(100));
        b.readings[1].slots[3] = (p + 1) * PERIOD;
        _recommit(b, 1);
        submit(b);
        arus.proveBadTotal(0, b.leaves[1], pathOf(b.tree, 1), b.readings[1]);
        // the same slot twice
        b = build(p, standardWhs(100));
        b.readings[1].slots[3] = b.readings[1].slots[2];
        _recommit(b, 1);
        submit(b);
        arus.proveBadTotal(1, b.leaves[1], pathOf(b.tree, 1), b.readings[1]);
        assertEq(uint8(arus.batchOf(1).status), uint8(ArusSettlement.Status.Rejected));
    }

    function test_fraudProofsNeedTheCommittedReadingsAndAnOpenWindow() public {
        Built memory b = buildWith(lastPeriod(), standardWhs(100), 1, 0);
        submit(b);
        ArusSettlement.Readings memory wrong = b.readings[0];
        wrong.whs[0] += 1;
        vm.expectRevert(ArusSettlement.ReadingsMismatch.selector);
        arus.proveBadTotal(0, b.leaves[0], pathOf(b.tree, 0), wrong);
        wrong = b.readings[0];
        wrong.whs[0] -= 1;
        vm.warp(START + WINDOW);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.WindowClosed.selector, 0));
        arus.proveBadTotal(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0]);
    }

    function test_slashPaysAtMostTheBond() public {
        vm.prank(operator);
        ArusSettlement fresh =
            new ArusSettlement(sequencer, watchtower, WINDOW, PERIOD, TARIFF, 3 ether, CBOND, RESPONSE);
        vm.prank(operator);
        fresh.enrol(houses[0], meters[0]);
        vm.prank(sequencer);
        fresh.postBond{value: 3 ether}();
        ArusSettlement saved = arus;
        arus = fresh;
        uint32[][] memory whs = new uint32[][](1);
        whs[0] = new uint32[](2);
        whs[0][0] = 5;
        whs[0][1] = 6;
        Built memory b = buildWith(lastPeriod(), whs, 9, 0);
        submit(b);
        address prover = makeAddr("prover2");
        vm.prank(prover);
        fresh.proveBadTotal(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0]);
        // v3: the slash is split, half credited to the prover and half to the withdrawal pool
        assertEq(fresh.owed(prover), 1.5 ether);
        assertEq(fresh.pool(), 1.5 ether);
        assertEq(fresh.bond(), 0);
        assertEq(address(fresh).balance, fresh.bond() + fresh.pool() + fresh.totalOwed());
        vm.prank(prover);
        fresh.claim();
        assertEq(prover.balance, 1.5 ether);
        assertEq(fresh.totalOwed(), 0);
        arus = saved;
    }

    // ---------------------------------------------------------------- leaf challenges

    event LeafChallenged(uint64 indexed index, uint32 leafIndex, address indexed challenger, uint64 deadline);
    event ChallengeAnswered(uint64 indexed index, uint32 leafIndex, address indexed answerer, uint64 windowEnd);

    function _challenge(uint64 index, uint32 leafIndex) internal returns (address who) {
        who = makeAddr("challenger");
        vm.deal(who, 1 ether);
        vm.prank(who);
        arus.challengeLeaf{value: CBOND}(index, leafIndex);
    }

    function test_challengeNeedsTheBondAValidLeafAndAnOpenWindow() public {
        submitHonest();
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.BadBond.selector, 0, CBOND));
        arus.challengeLeaf(0, 1);
        vm.expectRevert(ArusSettlement.BadReadingIndex.selector);
        arus.challengeLeaf{value: CBOND}(0, 3);
        vm.expectEmit(true, true, true, true);
        emit LeafChallenged(0, 1, makeAddr("challenger"), START + RESPONSE);
        _challenge(0, 1);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.ChallengeOpen.selector, 0));
        arus.challengeLeaf{value: CBOND}(0, 2);
        assertEq(arus.challengeBonds(), CBOND);
        assertEq(address(arus).balance, arus.bond() + arus.pool() + arus.challengeBonds());
        vm.warp(START + WINDOW);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.ChallengeOpen.selector, 0));
        arus.finalize(0);
    }

    function test_answeredChallengeRevealsTheReadingsAndCreditsTheSequencer() public {
        Built memory b = submitHonest();
        _challenge(0, 2);
        vm.warp(START + 30);
        // anyone may answer; the bond goes to the sequencer, which paid for publishing
        vm.expectEmit(true, true, true, true);
        emit ChallengeAnswered(0, 2, relayer, START + 30 + WINDOW);
        vm.prank(relayer);
        arus.answerChallenge(0, b.leaves[2], pathOf(b.tree, 2), b.readings[2], b.sigs[2]);
        assertEq(arus.owed(sequencer), CBOND);
        assertEq(arus.owed(relayer), 0);
        assertEq(arus.challengeBonds(), 0);
        // a revealed leaf cannot be challenged again: no endless delay by challenging and answering oneself
        address again = makeAddr("again");
        vm.deal(again, 1 ether);
        vm.prank(again);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.AlreadyRevealed.selector, 0, 2));
        arus.challengeLeaf{value: CBOND}(0, 2);
        uint256 before = sequencer.balance;
        vm.prank(sequencer);
        arus.claim();
        assertEq(sequencer.balance - before, CBOND);
        assertEq(arus.batchOf(0).windowEnd, START + 30 + WINDOW);
        // the window reopened: not final at the old end, final at the new one
        vm.warp(START + WINDOW);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.WindowOpen.selector, 0, START + 30 + WINDOW));
        arus.finalize(0);
        vm.warp(START + 30 + WINDOW);
        arus.finalize(0);
        assertEq(uint8(arus.batchOf(0).status), uint8(ArusSettlement.Status.Finalized));
    }

    function test_answerMustMatchTheLeafAndComeInTime() public {
        Built memory b = submitHonest();
        _challenge(0, 1);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.NoChallenge.selector, 0));
        arus.answerChallenge(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0], b.sigs[0]);
        bytes[] memory wrong = b.sigs[1];
        wrong[0] = hex"00";
        vm.expectRevert(ArusSettlement.ReadingsMismatch.selector);
        arus.answerChallenge(0, b.leaves[1], pathOf(b.tree, 1), b.readings[1], wrong);
        vm.warp(START + RESPONSE + 1);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.ChallengeExpired.selector, 0));
        arus.answerChallenge(0, b.leaves[1], pathOf(b.tree, 1), b.readings[1], b.sigs[1]);
    }

    function test_unansweredChallengeRejectsTheBatchAndPaysTheChallenger() public {
        uint64 p = lastPeriod();
        Built memory b = build(p, standardWhs(100));
        // the sequencer commits readings it cannot show: a readings hash of nothing
        b.leaves[1].readingsHash = keccak256("nothing");
        b.tree = padded(0, b.leaves);
        b.header.stateRoot = rootOf(b.tree);
        submit(b);
        address who = _challenge(0, 1);
        vm.expectRevert(ArusSettlement.ReadingsMismatch.selector);
        arus.answerChallenge(0, b.leaves[1], pathOf(b.tree, 1), b.readings[1], b.sigs[1]);
        vm.expectRevert(abi.encodeWithSelector(ArusSettlement.ChallengeOpen.selector, 0));
        arus.rejectUnanswered(0);
        vm.warp(START + RESPONSE + 1);
        uint256 before = who.balance;
        vm.prank(relayer); // anyone may close it; the challenger is paid
        arus.rejectUnanswered(0);
        ArusSettlement.Batch memory s = arus.batchOf(0);
        assertEq(uint8(s.status), uint8(ArusSettlement.Status.Rejected));
        assertEq(uint8(s.fraud), uint8(ArusSettlement.Fraud.Unanswered));
        assertEq(s.prover, who);
        assertEq(who.balance, before);
        assertEq(arus.owed(who), CBOND + SLASH / 2);
        assertEq(arus.periodHolder(p), 0);
        assertEq(address(arus).balance, arus.bond() + arus.pool() + arus.challengeBonds() + arus.totalOwed());
        vm.prank(who);
        arus.claim();
        assertEq(who.balance - before, CBOND + SLASH / 2);
        vm.prank(who);
        vm.expectRevert(ArusSettlement.NothingOwed.selector);
        arus.claim();
    }

    function test_fraudProvenWhileAChallengeIsOpenReturnsTheChallengeBond() public {
        Built memory b = buildWith(lastPeriod(), standardWhs(100), 700, 0);
        submit(b);
        address who = _challenge(0, 2);
        uint256 before = who.balance;
        address prover = makeAddr("prover3");
        vm.prank(prover);
        arus.proveBadTotal(0, b.leaves[0], pathOf(b.tree, 0), b.readings[0]);
        assertEq(who.balance, before);
        assertEq(arus.owed(who), CBOND);
        assertEq(arus.owed(prover), SLASH / 2);
        assertEq(arus.challengeBonds(), 0);
        assertFalse(arus.isChallengeOpen(0));
    }

    // ---------------------------------------------------------------- fuzz

    /// Any lie about a household's Wh, up or down, is provable; the truth never is.
    function testFuzz_anyWrongTotalIsProvable(uint32 base, int64 delta, uint8 victim) public {
        base = uint32(bound(base, 0, 50_000));
        uint256 v = uint256(victim) % 3;
        uint32[][] memory whs = standardWhs(base);
        Built memory honest = build(lastPeriod(), whs);
        int256 wh = int256(uint256(honest.leaves[v].wh));
        delta = int64(bound(delta, -wh, 1e12));
        vm.assume(delta != 0);
        // casting is safe: the bound above keeps wh + delta in [0, wh + 1e12]
        // forge-lint: disable-next-line(unsafe-typecast)
        honest.leaves[v].wh = uint64(uint256(wh + delta));
        honest.tree = padded(0, honest.leaves);
        honest.header.stateRoot = rootOf(honest.tree);
        submit(honest);
        arus.proveBadTotal(0, honest.leaves[v], pathOf(honest.tree, v), honest.readings[v]);
        assertEq(uint8(arus.batchOf(0).status), uint8(ArusSettlement.Status.Rejected));
    }

    function testFuzz_truthIsNeverProvable(uint32 base, uint8 victim) public {
        uint256 v = uint256(victim) % 3;
        Built memory b = build(lastPeriod(), standardWhs(uint32(bound(base, 0, 4e9))));
        submit(b);
        vm.expectRevert(ArusSettlement.NoFraud.selector);
        arus.proveBadTotal(0, b.leaves[v], pathOf(b.tree, v), b.readings[v]);
    }

    /// A Merkle path for one leaf never proves a changed leaf.
    function testFuzz_changedLeafNeverVerifies(uint64 wh, address household, uint8 i) public {
        Built memory b = submitHonest();
        vm.warp(START + WINDOW);
        arus.finalize(0);
        uint256 k = uint256(i) % 3;
        ArusSettlement.Leaf memory leaf = b.leaves[k];
        vm.assume(wh != leaf.wh || household != leaf.household);
        leaf.wh = wh;
        leaf.household = household;
        bytes32[] memory path = pathOf(b.tree, k);
        vm.expectRevert(ArusSettlement.NotInBatch.selector);
        arus.withdraw(0, leaf, path);
    }

    function testFuzz_withdrawPaysWhTimesTariff(uint32 base) public {
        base = uint32(bound(base, 0, 200_000));
        Built memory b = build(lastPeriod(), standardWhs(base));
        submit(b);
        vm.warp(START + WINDOW);
        arus.finalize(0);
        uint256 poolBefore = arus.pool();
        for (uint256 h = 0; h < 3; h++) {
            arus.withdraw(0, b.leaves[h], pathOf(b.tree, h));
        }
        uint256 paid = uint256(b.header.totalWh) * TARIFF;
        assertEq(poolBefore - arus.pool(), paid);
        assertEq(arus.totalPaid(), paid);
        assertEq(arus.totalCreditedWh(), b.header.totalWh);
        assertEq(address(arus).balance, arus.bond() + arus.pool());
    }

    // ---------------------------------------------------------------- helpers

    function readingsHashOf(address meter, ArusSettlement.Readings memory r) internal view returns (bytes32) {
        bytes memory packed;
        for (uint256 j = 0; j < r.slots.length; j++) {
            packed = bytes.concat(packed, arus.readingHash(meter, r.slots[j], r.whs[j], r.sigHashes[j]));
        }
        return keccak256(packed);
    }

    /// After editing leaf h's readings, re-commit them (the sequencer lies consistently).
    function _recommit(Built memory b, uint256 h) internal view {
        b.leaves[h].readingsHash = readingsHashOf(meters[h], b.readings[h]);
        b.tree = padded(arus.batchCount(), b.leaves);
        b.header.stateRoot = rootOf(b.tree);
    }
}

/// A challenger contract with no way to take QOR.
contract NoReceive {
    function challenge(ArusSettlement a, uint64 index, uint32 leafIndex, uint256 bond) external payable {
        a.challengeLeaf{value: bond}(index, leafIndex);
    }
}
