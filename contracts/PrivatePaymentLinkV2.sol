// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PrivatePaymentLinkV2 — fixed-denomination commitment escrow (BSC Testnet)
/// @notice Bearer-note escrow, v2. Fixes the v1 flaws found in the
/// 2026-12-18 audit. Honest scope, unchanged from v1: the depositor,
/// commitment sha256(claimSecret), fixed denomination and timing are all
/// public, and the same commitment appears at claim, so deposit and claim
/// ARE publicly linkable — this contract provides NO unlinkability and no
/// shielded settlement. Only the memo and intended recipient stay inside
/// the encrypted payment link, and the link does not bind who may claim:
/// whoever holds the link (the secret) can claim to an address they
/// choose. Real privacy still requires shielded settlement (AnomaPay
/// Path A, waiting on Heliax config).
///
/// What v2 changes vs v1:
/// 1. Anti-front-run commit-reveal claim. `claim(secret, recipient)` in v1
///    broadcast the secret in calldata, so anyone watching the mempool
///    could copy it and claim to their own address first. In v2 the
///    claimer first sends `commit(commitHash)` where
///        commitHash = keccak256(abi.encode(
///            claimSecret, recipient, address(this), block.chainid))
///    computed LOCALLY (never via eth_call — that would leak the secret
///    to the RPC). The hash reveals neither secret nor recipient. After
///    MIN_COMMIT_WAIT the claimer sends `reveal(claimSecret, recipient)`.
///    An attacker who copies the reveal calldata verbatim only pays the
///    legitimate recipient; changing the recipient breaks the commit
///    hash, and a fresh attacker commit (only possible once the secret
///    is visible in the reveal) is too young to reveal until
///    MIN_COMMIT_WAIT has passed, by which time the legitimate reveal
///    has long been mined. Binding the secret itself (not just the
///    public commitment) is essential: a commit over the public
///    commitment could be pre-registered by an attacker before the
///    legitimate claim, then completed with the copied secret.
///    Commit-reveal does NOT stop someone who holds the link itself —
///    that is bearer-note semantics, unchanged.
/// 2. Claim to the zero address reverts (v1 burned the funds).
/// 3. refundDelay is bounded: [MIN_REFUND_DELAY, MAX_REFUND_DELAY]
///    (v1 allowed 0 = instant refund / refund front-running the claim).
/// 4. On-chain claim deadline: reveal is only possible while
///    block.timestamp < refundAfter; refund only at >= refundAfter.
///    The two can never race — at any timestamp exactly one of them is
///    possible. Note the commit wait counts against the deadline:
///    commit at least MIN_COMMIT_WAIT before refundAfter.
///
/// Commit bookkeeping: commits are keyed by hash, so any number of
/// competing commits (e.g. two link holders) can coexist; the first
/// valid reveal wins and the deposit's claimed flag nullifies the rest.
/// A commit never locks the deposit and never blocks refund. Committing
/// an existing, unexpired hash is an idempotent no-op, so nobody can
/// reset a legitimate commit's timer to grief the claim; after
/// COMMIT_WINDOW the commit expires and may be re-committed (fresh wait
/// applies). If the recipient reverts on receiving, the whole reveal
/// reverts and can be retried within the commit window (or after
/// re-committing), same retry behaviour as v1.
contract PrivatePaymentLinkV2 {
    struct Deposit {
        uint256 amount;
        bool claimed;
        bool refunded;
        address depositor;
        uint64 refundAfter;
    }

    /// @notice Minimum refund delay. The shortest link the UI creates
    /// (1h expiry + 1h grace) uses 2h, so 1h never breaks the UI while
    /// still ruling out instant-refund bait. refundAfter is public, so
    /// a recipient can always see the real deadline before relying.
    uint64 public constant MIN_REFUND_DELAY = 1 hours;
    /// @notice Maximum refund delay: no effectively-forever locks.
    uint64 public constant MAX_REFUND_DELAY = 365 days;
    /// @notice How long a commit must age before reveal. An attacker who
    /// learns the secret from the reveal tx would have to censor that
    /// tx for this whole window while their own commit ages — on BSC
    /// (~3s blocks) 120s is ~40 blocks of censorship to steal at most
    /// the 1 ether top denomination. Frontend can commit while the user
    /// reviews the claim, so the wait overlaps the UX.
    uint64 public constant MIN_COMMIT_WAIT = 120 seconds;
    /// @notice Reveal window after committing; stale commits expire and
    /// must be re-committed. Generous so a reverting-recipient retry or
    /// a delayed second signature does not force a fresh wait.
    uint64 public constant COMMIT_WINDOW = 1 days;

    mapping(bytes32 => Deposit) public deposits;
    /// @notice commitHash => timestamp first committed (0 = none).
    mapping(bytes32 => uint64) public commits;

    event Deposited(bytes32 indexed commitment, uint256 amount);
    event Committed(bytes32 indexed commitHash);
    event Claimed(bytes32 indexed commitment, address indexed recipient, uint256 amount);
    event Refunded(bytes32 indexed commitment, uint256 amount);

    error BadDenomination();
    error AlreadyExists();
    error ZeroCommitment();
    error BadRefundDelay();
    error NotFound();
    error AlreadyClaimed();
    error ClaimExpired();
    error ZeroRecipient();
    error NoCommit();
    error CommitTooYoung();
    error CommitExpired();
    error TooEarlyToRefund();
    error TransferFailed();

    function isDenomination(uint256 amount) public pure returns (bool) {
        return amount == 0.01 ether || amount == 0.05 ether || amount == 0.1 ether
            || amount == 0.5 ether || amount == 1 ether;
    }

    /// @param commitment sha256(claimSecret), computed off-chain.
    /// @param refundDelay seconds until refundAfter; also the claim
    /// deadline — reveal must land strictly before refundAfter.
    function deposit(bytes32 commitment, uint64 refundDelay) external payable {
        if (!isDenomination(msg.value)) revert BadDenomination();
        if (commitment == bytes32(0)) revert ZeroCommitment();
        if (refundDelay < MIN_REFUND_DELAY || refundDelay > MAX_REFUND_DELAY) {
            revert BadRefundDelay();
        }
        if (deposits[commitment].amount != 0) revert AlreadyExists();
        deposits[commitment] = Deposit({
            amount: msg.value,
            claimed: false,
            refunded: false,
            depositor: msg.sender,
            refundAfter: uint64(block.timestamp) + refundDelay
        });
        emit Deposited(commitment, msg.value);
    }

    /// @notice Step 1 of claiming. commitHash must be
    /// keccak256(abi.encode(claimSecret, recipient, address(this),
    /// block.chainid)), computed locally. Idempotent while unexpired:
    /// re-committing the same hash does not reset its timer.
    function commit(bytes32 commitHash) external {
        uint64 committedAt = commits[commitHash];
        if (committedAt != 0 && block.timestamp <= uint256(committedAt) + COMMIT_WINDOW) {
            return; // already committed and still valid; timer untouched
        }
        commits[commitHash] = uint64(block.timestamp);
        emit Committed(commitHash);
    }

    /// @notice Step 2 of claiming, at least MIN_COMMIT_WAIT after commit
    /// and strictly before the deposit's refundAfter. Recipient is the
    /// address bound in the commit; it need not be the address the link
    /// was created for (bearer note), but it cannot be changed after
    /// committing, which is what defeats mempool copying.
    function reveal(bytes32 claimSecret, address payable recipient) external {
        if (recipient == address(0)) revert ZeroRecipient();
        bytes32 commitment = sha256(abi.encodePacked(claimSecret));
        Deposit storage d = deposits[commitment];
        if (d.amount == 0) revert NotFound();
        if (d.claimed || d.refunded) revert AlreadyClaimed();
        if (block.timestamp >= d.refundAfter) revert ClaimExpired();

        bytes32 commitHash =
            keccak256(abi.encode(claimSecret, recipient, address(this), block.chainid));
        uint64 committedAt = commits[commitHash];
        if (committedAt == 0) revert NoCommit();
        if (block.timestamp < uint256(committedAt) + MIN_COMMIT_WAIT) revert CommitTooYoung();
        if (block.timestamp > uint256(committedAt) + COMMIT_WINDOW) revert CommitExpired();

        // CEI: nullify before the external call. If the recipient
        // reverts, the whole tx reverts (flag and commit restored) and
        // the reveal can be retried within the commit window.
        d.claimed = true;
        delete commits[commitHash];
        uint256 amount = d.amount;
        (bool ok, ) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Claimed(commitment, recipient, amount);
    }

    /// @notice Depositor-only, at or after refundAfter. A pending commit
    /// never blocks refund; after refundAfter reveal is impossible, so
    /// there is no claim/refund race.
    function refund(bytes32 commitment) external {
        Deposit storage d = deposits[commitment];
        if (d.amount == 0) revert NotFound();
        if (d.claimed || d.refunded) revert AlreadyClaimed();
        if (msg.sender != d.depositor || block.timestamp < d.refundAfter) {
            revert TooEarlyToRefund();
        }
        d.refunded = true;
        (bool ok, ) = payable(d.depositor).call{value: d.amount}("");
        if (!ok) revert TransferFailed();
        emit Refunded(commitment, d.amount);
    }
}
