// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/// QoreChain post-quantum precompiles (published interface; active on the qorechain-diana testnet).
interface IQorePqc {
    /// ML-DSA-87 (FIPS 204) verification: 2592-byte public key, 4627-byte signature.
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message)
        external
        view
        returns (bool valid);

    /// The post-quantum key an account registered on chain.
    function pqcKeyStatus(address account)
        external
        view
        returns (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven);
}

/// @title ArusSettlement
/// @notice Settlement contract of Arus, an application rollup for smart-meter data.
///
/// Meters sign each 15-minute reading with ML-DSA-87. The sequencer groups one period of readings (an hour by default)
/// into a batch: one leaf per household with the Wh it exported, a hash of its signed readings and a hash of the
/// ML-KEM-1024 envelope that carries them. The readings themselves stay off chain, sealed; this contract sees hashes.
///
///   submitBatch        the batch header, signed by the sequencer's registered ML-DSA-87 key (checked here with the
///                      pqcKeyStatus and pqcVerify precompiles). Anyone may relay it: the signature is what counts.
///   attest             the watchtower's ML-DSA-87 signature that it re-checked the batch. A monitoring record.
///   proveBadTotal      fraud proof: a leaf whose revealed readings do not add up, fall outside the period, repeat a
///                      slot, or come from a meter that is not the household's enrolled meter.
///   proveBadSignature  fraud proof: one revealed reading whose ML-DSA-87 signature fails against the meter's key.
///   challengeLeaf      anyone, with a small bond: "show the readings behind this leaf". For data that is missing or
///                      does not match, where no fraud proof can be built without the readings. A leaf is revealed
///                      at most once.
///   answerChallenge    anyone reveals the leaf's readings and signatures on chain within the response time; the bond
///                      goes to the sequencer (it pays for publishing), and the window reopens so anyone can prove
///                      fraud with what was revealed.
///   rejectUnanswered   no answer in time: the batch is rejected and the challenger is paid from the sequencer bond.
///   claim              payouts to provers and challengers are credited, then claimed: a recipient that cannot take
///                      QOR cannot block a rejection.
///   finalize           after the challenge window, with no fraud proven and no challenge open: emits the receipt.
///   withdraw           a household's Wh from a finalized batch, proven by a Merkle path to the batch root; credits
///                      the Wh and pays the feed-in credit from the pool. Anyone may send it; the money goes to the
///                      household committed in the leaf.
///
/// A proven fraud rejects the batch and frees its period for an honest batch. The slash from the sequencer bond goes half
/// to the prover and half to the withdrawal pool, so a sequencer that proves its own lie still loses half.
/// Version 3: changes after an independent review of version 2 (pull payments, one reveal per leaf, every slot of the
/// period must have a reading, meter keys pinned at enrolment, the slash split).
/// @dev Header fields mirror x/rdk MsgSubmitBatch (state root, link to the previous batch, data hash, counts).
/// No upgrade, no pause. The operator only enrols households and their meters.
contract ArusSettlement {
    address internal constant PQC_VERIFY = 0x0000000000000000000000000000000000000a01;
    address internal constant PQC_KEY_STATUS = 0x0000000000000000000000000000000000000a02;

    /// `algorithmId` of ML-DSA-87 in the key registry.
    uint8 internal constant ML_DSA_87 = 1;
    uint256 internal constant PUBKEY_LENGTH = 2592;
    uint256 internal constant SIGNATURE_LENGTH = 4627;
    /// Smallest valid ABI encoding of (bool, uint8, bytes, bool): four head words plus the length word of `bytes`.
    uint256 internal constant KEY_STATUS_MIN_LENGTH = 160;
    /// Where `pubkey` starts in the four-value answer.
    uint256 internal constant KEY_STATUS_PUBKEY_OFFSET = 128;

    /// Most leaves (households) in one batch, and most readings in one leaf.
    uint32 public constant MAX_LEAVES = 256;
    uint32 public constant MAX_READINGS = 96;
    /// Length of one meter slot (15 minutes).
    uint64 public constant SLOT_SECONDS = 900;

    string public constant BATCH_DOMAIN = "Arus:batch:v1";
    string public constant READING_DOMAIN = "Arus:reading:v1";
    string public constant ATTEST_DOMAIN = "Arus:attest:v1";
    string public constant RECEIPT_DOMAIN = "Arus:receipt:v1";

    enum Status {
        None,
        Pending,
        Finalized,
        Rejected
    }

    enum Fraud {
        None,
        BadTotal,
        BadSignature,
        Unanswered
    }

    /// What the sequencer signs.
    struct Header {
        uint64 index; // batches run 0, 1, 2, ...
        bytes32 prevHeaderHash; // header hash of the batch before (zero for the first)
        bytes32 stateRoot; // Merkle root of the household leaves
        bytes32 dataHash; // keccak256 of the published data (the sealed envelopes)
        uint64 period; // which period the batch covers: [period * periodSeconds, (period + 1) * periodSeconds)
        uint64 totalWh; // sum of the leaves' Wh (informational; withdrawals use the leaves)
        uint32 leafCount;
        uint32 readingCount;
    }

    /// One household in one batch.
    struct Leaf {
        uint32 leafIndex;
        address household;
        address meter;
        uint64 wh;
        uint32 readingCount;
        bytes32 readingsHash; // keccak256 of the reading hashes, in slot order
        bytes32 envelopeHash; // keccak256 of the household's ML-KEM envelope in the published data
    }

    /// The readings of one leaf, revealed in a fraud proof. Each signature is given by its keccak256.
    struct Readings {
        uint64[] slots;
        uint32[] whs;
        bytes32[] sigHashes;
    }

    struct Batch {
        bytes32 headerHash;
        bytes32 stateRoot;
        bytes32 dataHash;
        uint64 period;
        uint64 totalWh;
        uint32 leafCount;
        uint32 readingCount;
        uint64 submittedAt;
        uint64 finalizedAt;
        uint64 windowEnd; // fraud proofs and challenges are accepted before this; finalize at or after it
        Status status;
        bool attested;
        Fraud fraud;
        address prover; // who proved the fraud
        bytes32 receiptId;
    }

    /// An open request for the readings behind one leaf.
    struct Challenge {
        address challenger;
        uint32 leafIndex;
        uint64 deadline;
        bool open;
    }

    address public immutable operator;
    address public immutable sequencer;
    address public immutable watchtower;
    uint64 public immutable challengeWindow;
    uint64 public immutable periodSeconds;
    uint256 public immutable tariffWeiPerWh;
    uint256 public immutable slashAmount;
    uint256 public immutable challengeBond;
    uint64 public immutable responseSeconds;

    uint64 public batchCount;
    bytes32 public lastHeaderHash;
    /// QOR posted by the sequencer, taken by fraud provers.
    uint256 public bond;
    /// QOR that pays withdrawals.
    uint256 public pool;
    uint256 public totalCreditedWh;
    uint256 public totalPaid;
    /// Bonds of open challenges, held until the challenge is answered or expires.
    uint256 public challengeBonds;
    /// QOR credited to provers, challengers and the sequencer, waiting for `claim`.
    uint256 public totalOwed;

    mapping(uint64 index => Batch) private _batches;
    /// index + 1 of the live batch that holds a period; zero when free.
    mapping(uint64 period => uint64) public periodHolder;
    mapping(address household => address) public meterOf;
    mapping(address meter => address) public householdOf;
    mapping(address household => uint256) public creditedWh;
    mapping(address household => mapping(uint64 period => bool)) public claimed;
    mapping(uint64 index => mapping(uint32 leafIndex => bool)) public withdrawn;
    mapping(uint64 index => Challenge) public challengeOf;
    /// A leaf whose readings were revealed by an answered challenge; it cannot be challenged again.
    mapping(uint64 index => mapping(uint32 leafIndex => bool)) public revealed;
    /// keccak256 of the ML-DSA-87 key each meter had when it was enrolled. Fraud proofs check signatures against this
    /// key, so a later key rotation cannot make an honest reading look forged.
    mapping(address meter => bytes32) public meterKeyHash;
    mapping(address account => uint256) public owed;
    uint256 private _lock = 1;

    event Enrolled(address indexed household, address indexed meter);
    event BondPosted(address indexed from, uint256 amount, uint256 bond);
    event PoolFunded(address indexed from, uint256 amount, uint256 pool);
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
    event Attested(uint64 indexed index, bytes32 indexed headerHash);
    event LeafChallenged(uint64 indexed index, uint32 leafIndex, address indexed challenger, uint64 deadline);
    event ChallengeAnswered(uint64 indexed index, uint32 leafIndex, address indexed answerer, uint64 windowEnd);
    event Credited(address indexed account, uint256 amount, uint256 owed);
    event Claimed(address indexed account, uint256 amount);
    event BatchRejected(uint64 indexed index, Fraud fraud, uint32 leafIndex, address indexed prover, uint256 reward);
    event SettlementReceipt(
        uint64 indexed index,
        bytes32 indexed receiptId,
        bytes32 headerHash,
        bytes32 stateRoot,
        bytes32 dataHash,
        uint64 period,
        uint64 submittedAt,
        uint64 finalizedAt,
        bool attested
    );
    event Withdrawn(
        uint64 indexed index, uint32 leafIndex, address indexed household, uint64 period, uint64 wh, uint256 paid
    );

    error NotOperator();
    error BadParty();
    error NotQuantumReady(address account);
    error AlreadyEnrolled(address account);
    error BadIndex(uint64 expected, uint64 got);
    error BadLink();
    error BadHeader();
    error PeriodTaken(uint64 period, uint64 heldBy);
    error PeriodNotOver(uint64 period);
    error BondTooLow(uint256 bond, uint256 needed);
    error UnknownBatch(uint64 index);
    error WrongStatus(uint64 index, Status status);
    error WindowOpen(uint64 index, uint64 endsAt);
    error WindowClosed(uint64 index);
    error AlreadyAttested(uint64 index);
    error BadBond(uint256 sent, uint256 needed);
    error ChallengeOpen(uint64 index);
    error NoChallenge(uint64 index);
    error ChallengeExpired(uint64 index);
    error AlreadyRevealed(uint64 index, uint32 leafIndex);
    error BadMeterKey(address meter);
    error NothingOwed();
    error NotInBatch();
    error ReadingsMismatch();
    error NoFraud();
    error BadReadingIndex();
    error AlreadyWithdrawn(uint64 index, uint32 leafIndex);
    error AlreadyClaimed(address household, uint64 period);
    error PoolTooLow(uint256 pool, uint256 needed);
    error BadSignatureLength(uint256 length);
    error BadSignature(address signer);
    error PqcUnavailable();
    error TransferFailed();
    error Reentrant();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(
        address sequencer_,
        address watchtower_,
        uint64 challengeWindow_,
        uint64 periodSeconds_,
        uint256 tariffWeiPerWh_,
        uint256 slashAmount_,
        uint256 challengeBond_,
        uint64 responseSeconds_
    ) {
        if (sequencer_ == address(0) || watchtower_ == address(0) || sequencer_ == watchtower_) {
            revert BadParty();
        }
        if (challengeWindow_ == 0 || periodSeconds_ < SLOT_SECONDS || periodSeconds_ % SLOT_SECONDS != 0) {
            revert BadHeader();
        }
        if (periodSeconds_ / SLOT_SECONDS > MAX_READINGS) revert BadHeader();
        if (responseSeconds_ == 0) revert BadHeader();
        operator = msg.sender;
        sequencer = sequencer_;
        watchtower = watchtower_;
        challengeWindow = challengeWindow_;
        periodSeconds = periodSeconds_;
        tariffWeiPerWh = tariffWeiPerWh_;
        slashAmount = slashAmount_;
        challengeBond = challengeBond_;
        responseSeconds = responseSeconds_;
    }

    // ---------------------------------------------------------------- set-up

    /// @notice Enrol a household and its meter. The meter must hold a registered ML-DSA-87 key with a proof of
    /// possession, so every reading it signs can be checked on chain.
    function enrol(address household, address meter) external {
        if (msg.sender != operator) revert NotOperator();
        if (household == address(0) || meter == address(0) || household == meter) revert BadParty();
        if (meterOf[household] != address(0)) revert AlreadyEnrolled(household);
        if (householdOf[meter] != address(0)) revert AlreadyEnrolled(meter);
        (bool ready, bytes memory pubkey) = _keyStatus(meter);
        if (!ready) revert NotQuantumReady(meter);
        meterOf[household] = meter;
        householdOf[meter] = household;
        meterKeyHash[meter] = keccak256(pubkey);
        emit Enrolled(household, meter);
    }

    /// @notice Add to the sequencer's bond. Anyone may post it; only fraud provers take from it.
    function postBond() external payable {
        bond += msg.value;
        emit BondPosted(msg.sender, msg.value, bond);
    }

    /// @notice Add to the pool that pays withdrawals.
    function fundPool() external payable {
        pool += msg.value;
        emit PoolFunded(msg.sender, msg.value, pool);
    }

    // ---------------------------------------------------------------- batches

    /// @notice Settle a batch header signed by the sequencer's ML-DSA-87 key. Batches are numbered in order and each
    /// links the header hash of the one before. A period can be held by one live batch only, and only once it is over.
    function submitBatch(Header calldata h, bytes calldata signature) external {
        if (h.index != batchCount) revert BadIndex(batchCount, h.index);
        if (h.prevHeaderHash != lastHeaderHash) revert BadLink();
        if (h.leafCount == 0 || h.leafCount > MAX_LEAVES) revert BadHeader();
        if (h.readingCount == 0 || h.readingCount > uint256(h.leafCount) * MAX_READINGS) revert BadHeader();
        uint64 holder = periodHolder[h.period];
        if (holder != 0) revert PeriodTaken(h.period, holder - 1);
        // A period is a whole hour; a validator moving the clock by seconds changes nothing that matters.
        // forge-lint: disable-next-line(block-timestamp)
        if ((uint256(h.period) + 1) * periodSeconds > block.timestamp) revert PeriodNotOver(h.period);
        if (bond < slashAmount) revert BondTooLow(bond, slashAmount);

        bytes memory message = headerMessage(h);
        _verify(sequencer, signature, message);
        bytes32 headerHash = keccak256(message);

        Batch storage b = _batches[h.index];
        b.headerHash = headerHash;
        b.stateRoot = h.stateRoot;
        b.dataHash = h.dataHash;
        b.period = h.period;
        b.totalWh = h.totalWh;
        b.leafCount = h.leafCount;
        b.readingCount = h.readingCount;
        // casting to uint64 is safe: unix seconds fit in 64 bits for billions of years
        // forge-lint: disable-next-line(unsafe-typecast)
        b.submittedAt = uint64(block.timestamp);
        b.windowEnd = b.submittedAt + challengeWindow;
        b.status = Status.Pending;

        periodHolder[h.period] = h.index + 1;
        lastHeaderHash = headerHash;
        batchCount = h.index + 1;
        emit BatchSubmitted(
            h.index, headerHash, h.stateRoot, h.dataHash, h.period, h.totalWh, h.leafCount, h.readingCount, b.windowEnd
        );
    }

    /// @notice The watchtower's ML-DSA-87 signature that it re-checked a pending batch and found it sound.
    function attest(uint64 index, bytes calldata signature) external {
        Batch storage b = _pending(index);
        if (b.attested) revert AlreadyAttested(index);
        _verify(watchtower, signature, attestMessage(index));
        b.attested = true;
        emit Attested(index, b.headerHash);
    }

    /// @notice Fraud proof: reveal a leaf's readings (signatures by hash). Proves fraud when the readings' Wh do not
    /// add up to the leaf's Wh, a slot falls outside the batch period, slots do not strictly grow, the count differs,
    /// or the leaf's meter is not the household's enrolled meter.
    function proveBadTotal(uint64 index, Leaf calldata leaf, bytes32[] calldata path, Readings calldata r)
        external
        nonReentrant
    {
        Batch storage b = _challengeable(index);
        _checkLeaf(index, b, leaf, path, r);
        if (!_totalIsWrong(b.period, leaf, r)) revert NoFraud();
        _reject(index, b, Fraud.BadTotal, leaf.leafIndex, msg.sender, 0);
    }

    /// @notice Fraud proof: reveal a leaf's readings, the full signature of reading `k` and the meter's ML-DSA-87 key
    /// as enrolled. Proves fraud when that signature is not 4627 bytes or fails ML-DSA-87 verification against that key.
    /// A leaf naming a meter that was never enrolled is proven with proveBadTotal instead.
    function proveBadSignature(
        uint64 index,
        Leaf calldata leaf,
        bytes32[] calldata path,
        Readings calldata r,
        uint256 k,
        bytes calldata signature,
        bytes calldata meterPubkey
    ) external nonReentrant {
        Batch storage b = _challengeable(index);
        _checkLeaf(index, b, leaf, path, r);
        if (k >= r.slots.length || keccak256(signature) != r.sigHashes[k]) revert BadReadingIndex();
        bytes32 pinned = meterKeyHash[leaf.meter];
        if (pinned == bytes32(0) || keccak256(meterPubkey) != pinned) revert BadMeterKey(leaf.meter);
        if (!_signatureIsBad(meterPubkey, leaf.meter, r.slots[k], r.whs[k], signature)) revert NoFraud();
        _reject(index, b, Fraud.BadSignature, leaf.leafIndex, msg.sender, 0);
    }

    /// @notice Ask for the readings behind one leaf, with a bond of `challengeBond`. For data that is missing, or that
    /// does not match its leaf, where no fraud proof can be built. One open challenge per batch; while it is open the
    /// batch cannot finalize.
    function challengeLeaf(uint64 index, uint32 leafIndex) external payable {
        Batch storage b = _challengeable(index);
        if (leafIndex >= b.leafCount) revert BadReadingIndex();
        if (revealed[index][leafIndex]) revert AlreadyRevealed(index, leafIndex);
        if (msg.value != challengeBond) revert BadBond(msg.value, challengeBond);
        Challenge storage c = challengeOf[index];
        if (c.open) revert ChallengeOpen(index);
        // casting to uint64 is safe: unix seconds fit in 64 bits for billions of years
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 deadline = uint64(block.timestamp) + responseSeconds;
        c.challenger = msg.sender;
        c.leafIndex = leafIndex;
        c.deadline = deadline;
        c.open = true;
        challengeBonds += msg.value;
        if (b.windowEnd < deadline) b.windowEnd = deadline;
        emit LeafChallenged(index, leafIndex, msg.sender, deadline);
    }

    /// @notice Answer an open challenge: reveal the challenged leaf's readings and full signatures on chain. The
    /// answerer takes the bond, and the window reopens for `challengeWindow` so anyone can prove fraud with them.
    function answerChallenge(
        uint64 index,
        Leaf calldata leaf,
        bytes32[] calldata path,
        Readings calldata r,
        bytes[] calldata signatures
    ) external nonReentrant {
        Batch storage b = _pending(index);
        Challenge storage c = challengeOf[index];
        if (!c.open || leaf.leafIndex != c.leafIndex) revert NoChallenge(index);
        // The response time is a minute or more; a validator moving the clock by seconds changes nothing that matters.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp > c.deadline) revert ChallengeExpired(index);
        _checkLeaf(index, b, leaf, path, r);
        bool same = signatures.length == r.sigHashes.length;
        for (uint256 j = 0; same && j < signatures.length; j++) {
            same = keccak256(signatures[j]) == r.sigHashes[j];
        }
        if (!same) revert ReadingsMismatch();
        c.open = false;
        revealed[index][leaf.leafIndex] = true;
        challengeBonds -= challengeBond;
        // casting to uint64 is safe: unix seconds fit in 64 bits for billions of years
        // forge-lint: disable-next-line(unsafe-typecast)
        uint64 end = uint64(block.timestamp) + challengeWindow;
        if (b.windowEnd < end) b.windowEnd = end;
        // The only calls before this event are view calls inside this contract; nothing has been sent yet.
        // forge-lint: disable-next-line(reentrancy-events)
        emit ChallengeAnswered(index, leaf.leafIndex, msg.sender, b.windowEnd);
        _credit(sequencer, challengeBond);
    }

    /// @notice After the response time of an unanswered challenge, reject the batch. The challenger gets its bond back
    /// and the reward from the sequencer bond. Anyone may call.
    function rejectUnanswered(uint64 index) external nonReentrant {
        Batch storage b = _pending(index);
        Challenge storage c = challengeOf[index];
        if (!c.open) revert NoChallenge(index);
        // The response time is a minute or more; a validator moving the clock by seconds changes nothing that matters.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp <= c.deadline) revert ChallengeOpen(index);
        c.open = false;
        challengeBonds -= challengeBond;
        _reject(index, b, Fraud.Unanswered, c.leafIndex, c.challenger, challengeBond);
    }

    /// @notice Close the challenge window of a pending batch and emit its settlement receipt. Anyone may call.
    function finalize(uint64 index) external {
        Batch storage b = _pending(index);
        if (challengeOf[index].open) revert ChallengeOpen(index);
        uint64 endsAt = b.windowEnd;
        // The window is minutes long; a validator moving the clock by seconds changes nothing that matters.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp < endsAt) revert WindowOpen(index, endsAt);
        b.status = Status.Finalized;
        // casting to uint64 is safe: unix seconds fit in 64 bits for billions of years
        // forge-lint: disable-next-line(unsafe-typecast)
        b.finalizedAt = uint64(block.timestamp);
        b.receiptId = receiptIdOf(index, b);
        emit SettlementReceipt(
            index,
            b.receiptId,
            b.headerHash,
            b.stateRoot,
            b.dataHash,
            b.period,
            b.submittedAt,
            b.finalizedAt,
            b.attested
        );
    }

    /// @notice Take the QOR credited to the sender (fraud rewards, returned challenge bonds, answered bonds).
    function claim() external nonReentrant {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender] = 0;
        totalOwed -= amount;
        emit Claimed(msg.sender, amount);
        _send(msg.sender, amount);
    }

    /// @notice Withdraw a household's Wh from a finalized batch. Credits the Wh to the household on this chain and
    /// pays `wh * tariffWeiPerWh` from the pool. One withdrawal per leaf, and per household per period.
    function withdraw(uint64 index, Leaf calldata leaf, bytes32[] calldata path) external nonReentrant {
        Batch storage b = _batch(index);
        if (b.status != Status.Finalized) revert WrongStatus(index, b.status);
        if (!_inBatch(index, b, leaf, path)) revert NotInBatch();
        if (withdrawn[index][leaf.leafIndex]) revert AlreadyWithdrawn(index, leaf.leafIndex);
        if (claimed[leaf.household][b.period]) revert AlreadyClaimed(leaf.household, b.period);
        uint256 amount = uint256(leaf.wh) * tariffWeiPerWh;
        if (amount > pool) revert PoolTooLow(pool, amount);
        withdrawn[index][leaf.leafIndex] = true;
        claimed[leaf.household][b.period] = true;
        creditedWh[leaf.household] += leaf.wh;
        totalCreditedWh += leaf.wh;
        pool -= amount;
        totalPaid += amount;
        // The only calls before this event are static calls to the PQC precompiles, which cannot re-enter.
        // forge-lint: disable-next-line(reentrancy-events)
        emit Withdrawn(index, leaf.leafIndex, leaf.household, b.period, leaf.wh, amount);
        _send(leaf.household, amount);
    }

    // ---------------------------------------------------------------- views

    /// @notice The bytes the sequencer signs for a header.
    function headerMessage(Header calldata h) public view returns (bytes memory) {
        return abi.encodePacked(
            BATCH_DOMAIN,
            block.chainid,
            address(this),
            h.index,
            h.prevHeaderHash,
            h.stateRoot,
            h.dataHash,
            h.period,
            h.totalWh,
            h.leafCount,
            h.readingCount
        );
    }

    /// @notice The bytes a meter signs for one reading: `wh` exported in the 15-minute slot starting at `slot`.
    function readingMessage(address meter, uint64 slot, uint32 wh) public view returns (bytes memory) {
        return abi.encodePacked(READING_DOMAIN, block.chainid, address(this), meter, slot, wh);
    }

    /// @notice The bytes the watchtower signs to attest a batch: bound to its header hash.
    function attestMessage(uint64 index) public view returns (bytes memory) {
        return abi.encodePacked(ATTEST_DOMAIN, block.chainid, address(this), index, _batch(index).headerHash);
    }

    /// @notice Hash of one leaf; the Merkle tree hashes it once more (double hashing keeps leaves apart from nodes).
    function leafHash(uint64 index, Leaf calldata leaf) public pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                keccak256(
                    abi.encode(
                        index,
                        leaf.leafIndex,
                        leaf.household,
                        leaf.meter,
                        leaf.wh,
                        leaf.readingCount,
                        leaf.readingsHash,
                        leaf.envelopeHash
                    )
                )
            )
        );
    }

    /// @notice Hash of one reading: the hash of its signed message and the hash of its signature.
    function readingHash(address meter, uint64 slot, uint32 wh, bytes32 sigHash) public view returns (bytes32) {
        return keccak256(abi.encodePacked(keccak256(readingMessage(meter, slot, wh)), sigHash));
    }

    /// @notice One batch by index.
    function batchOf(uint64 index) external view returns (Batch memory) {
        return _batch(index);
    }

    /// @notice The receipt id a finalized batch carries; recomputed from its stored fields.
    function receiptIdOf(uint64 index, Batch storage b) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                RECEIPT_DOMAIN,
                block.chainid,
                address(this),
                index,
                b.headerHash,
                b.stateRoot,
                b.dataHash,
                b.period,
                b.submittedAt,
                b.finalizedAt,
                b.attested
            )
        );
    }

    /// @notice True when `receiptId` is the receipt of finalized batch `index`.
    function verifyReceipt(uint64 index, bytes32 receiptId) external view returns (bool) {
        Batch storage b = _batch(index);
        return b.status == Status.Finalized && b.receiptId == receiptId && receiptIdOf(index, b) == receiptId;
    }

    /// @notice True while a challenge on batch `index` waits for its answer.
    function isChallengeOpen(uint64 index) external view returns (bool) {
        return challengeOf[index].open;
    }

    /// @notice True when `account` holds a registered ML-DSA-87 key with a verified proof of possession.
    function isQuantumReady(address account) external view returns (bool ready) {
        (ready,) = _keyStatus(account);
    }

    // ---------------------------------------------------------------- internals

    function _batch(uint64 index) private view returns (Batch storage b) {
        if (index >= batchCount) revert UnknownBatch(index);
        b = _batches[index];
    }

    function _pending(uint64 index) private view returns (Batch storage b) {
        b = _batch(index);
        if (b.status != Status.Pending) revert WrongStatus(index, b.status);
    }

    function _challengeable(uint64 index) private view returns (Batch storage b) {
        b = _pending(index);
        // The window is minutes long; a validator moving the clock by seconds changes nothing that matters.
        // forge-lint: disable-next-line(block-timestamp)
        if (block.timestamp >= b.windowEnd) revert WindowClosed(index);
    }

    function _inBatch(uint64 index, Batch storage b, Leaf calldata leaf, bytes32[] calldata path)
        private
        view
        returns (bool)
    {
        if (leaf.leafIndex >= b.leafCount || path.length != _depth(b.leafCount)) return false;
        bytes32 node = leafHash(index, leaf);
        uint256 i = leaf.leafIndex;
        for (uint256 d = 0; d < path.length; d++) {
            node = (i & 1) == 0 ? _hashPair(node, path[d]) : _hashPair(path[d], node);
            i >>= 1;
        }
        return node == b.stateRoot;
    }

    /// The leaf is in the batch and the revealed readings are the ones it commits to.
    function _checkLeaf(uint64 index, Batch storage b, Leaf calldata leaf, bytes32[] calldata path, Readings calldata r)
        private
        view
    {
        if (!_inBatch(index, b, leaf, path)) revert NotInBatch();
        uint256 n = r.slots.length;
        if (n == 0 || n > MAX_READINGS || r.whs.length != n || r.sigHashes.length != n) revert ReadingsMismatch();
        bytes memory packed = new bytes(32 * n);
        for (uint256 j = 0; j < n; j++) {
            bytes32 rh = readingHash(leaf.meter, r.slots[j], r.whs[j], r.sigHashes[j]);
            assembly ("memory-safe") {
                mstore(add(add(packed, 32), mul(j, 32)), rh)
            }
        }
        if (keccak256(packed) != leaf.readingsHash) revert ReadingsMismatch();
    }

    function _totalIsWrong(uint64 period, Leaf calldata leaf, Readings calldata r) private view returns (bool) {
        address enrolled = meterOf[leaf.household];
        if (enrolled == address(0) || enrolled != leaf.meter) return true;
        uint256 n = r.slots.length;
        // Meters sign every slot of the period, 0 Wh included, so a leaf with fewer readings left some out.
        if (n != leaf.readingCount || n != periodSeconds / SLOT_SECONDS) return true;
        uint256 start = uint256(period) * periodSeconds;
        uint256 end = start + periodSeconds;
        uint256 sum = 0;
        uint256 prev = 0;
        for (uint256 j = 0; j < n; j++) {
            uint256 s = r.slots[j];
            if (s < start || s >= end || s % SLOT_SECONDS != 0) return true;
            if (j > 0 && s <= prev) return true;
            prev = s;
            sum += r.whs[j];
        }
        return sum != leaf.wh;
    }

    function _signatureIsBad(bytes calldata pubkey, address meter, uint64 slot, uint32 wh, bytes calldata signature)
        private
        view
        returns (bool)
    {
        if (signature.length != SIGNATURE_LENGTH) return true;
        return !_pqcVerify(pubkey, signature, readingMessage(meter, slot, wh));
    }

    /// Reject a batch and pay `payee` the reward from the sequencer bond plus `extra` (a returned challenge bond).
    function _reject(uint64 index, Batch storage b, Fraud fraud, uint32 leafIndex, address payee, uint256 extra)
        private
    {
        b.status = Status.Rejected;
        b.fraud = fraud;
        b.prover = payee;
        periodHolder[b.period] = 0;
        // A rejected batch cannot be finalized, so an open challenge on it is settled here: its bond goes back.
        Challenge storage c = challengeOf[index];
        address refundTo = address(0);
        if (c.open) {
            c.open = false;
            challengeBonds -= challengeBond;
            refundTo = c.challenger;
        }
        uint256 slash = bond < slashAmount ? bond : slashAmount;
        bond -= slash;
        uint256 reward = slash / 2;
        pool += slash - reward;
        // The only calls before this event are static calls to the PQC precompiles, which cannot re-enter.
        // forge-lint: disable-next-line(reentrancy-events)
        emit BatchRejected(index, fraud, leafIndex, payee, reward);
        if (refundTo != address(0)) _credit(refundTo, challengeBond);
        _credit(payee, reward + extra);
    }

    function _credit(address account, uint256 amount) private {
        if (amount == 0) return;
        owed[account] += amount;
        totalOwed += amount;
        // The only external calls before a credit are static calls to the PQC precompiles, which cannot re-enter, and
        // nothing is sent here: QOR leaves only through claim.
        // forge-lint: disable-next-line(reentrancy-events)
        emit Credited(account, amount, owed[account]);
    }

    function _depth(uint32 leafCount) private pure returns (uint256 d) {
        while ((uint256(1) << d) < leafCount) d++;
    }

    function _hashPair(bytes32 a, bytes32 b) private pure returns (bytes32 h) {
        assembly ("memory-safe") {
            mstore(0x00, a)
            mstore(0x20, b)
            h := keccak256(0x00, 0x40)
        }
    }

    function _send(address to, uint256 amount) private {
        if (amount == 0) return;
        // `to` is the household committed in a finalized leaf or the fraud prover; every caller is nonReentrant and
        // state is written before this call.
        // forge-lint: disable-next-line(arbitrary-send-eth, reentrancy-eth)
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function _verify(address signer, bytes calldata signature, bytes memory message) private view {
        if (signature.length != SIGNATURE_LENGTH) revert BadSignatureLength(signature.length);
        (bool ready, bytes memory pubkey) = _keyStatus(signer);
        if (!ready) revert NotQuantumReady(signer);
        if (!_pqcVerify(pubkey, signature, message)) revert BadSignature(signer);
    }

    function _pqcVerify(bytes memory pubkey, bytes calldata signature, bytes memory message)
        private
        view
        returns (bool)
    {
        (bool ok, bytes memory ret) =
            PQC_VERIFY.staticcall(abi.encodeCall(IQorePqc.pqcVerify, (pubkey, signature, message)));
        if (!ok || ret.length != 32) revert PqcUnavailable();
        return abi.decode(ret, (bool));
    }

    /// Key status decoding follows Ikrar and SisirSeal (aimanmalib/ikrar, aimanmalib/sisir, Apache-2.0).
    function _keyStatus(address account) private view returns (bool ready, bytes memory pubkey) {
        (bool ok, bytes memory ret) = PQC_KEY_STATUS.staticcall(abi.encodeCall(IQorePqc.pqcKeyStatus, (account)));
        if (!ok) return (false, pubkey);
        return _decodeKeyStatus(ret);
    }

    function _decodeKeyStatus(bytes memory ret) private pure returns (bool ready, bytes memory pubkey) {
        if (ret.length < KEY_STATUS_MIN_LENGTH) return (false, pubkey);
        (,, uint256 pubkeyOffset) = abi.decode(ret, (bool, uint8, uint256));
        if (pubkeyOffset != KEY_STATUS_PUBKEY_OFFSET) return (false, pubkey);
        bool registered;
        uint8 algorithmId;
        bool possessionProven;
        (registered, algorithmId, pubkey, possessionProven) = abi.decode(ret, (bool, uint8, bytes, bool));
        ready = registered && possessionProven && algorithmId == ML_DSA_87 && pubkey.length == PUBKEY_LENGTH;
    }
}
