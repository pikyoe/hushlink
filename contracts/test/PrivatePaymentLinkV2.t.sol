// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../PrivatePaymentLinkV2.sol";

/// Minimal cheatcode interface (no forge-std dependency, runs offline).
interface VmV2 {
    function deal(address who, uint256 amount) external;
    function prank(address who) external;
    function warp(uint256 timestamp) external;
    function expectRevert(bytes4 selector) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData, address emitter) external;
    function assume(bool condition) external;
}

/// Recipient that tries to reveal twice via reentrancy.
contract ReentrantClaimerV2 {
    PrivatePaymentLinkV2 public target;
    bytes32 public secret;
    uint256 public received;

    constructor(PrivatePaymentLinkV2 _target, bytes32 _secret) {
        target = _target;
        secret = _secret;
    }

    function commitSelf() external {
        target.commit(
            keccak256(abi.encode(secret, address(this), address(target), block.chainid))
        );
    }

    function attack() external {
        target.reveal(secret, payable(address(this)));
    }

    receive() external payable {
        received += msg.value;
        // Reenter: must fail (claimed flag set before the call, CEI).
        try target.reveal(secret, payable(address(this))) {} catch {}
        try target.refund(sha256(abi.encodePacked(secret))) {} catch {}
    }
}

/// Recipient that reverts on receiving until told not to.
contract RevertingRecipientV2 {
    bool public accepts;

    function setAccepts(bool v) external {
        accepts = v;
    }

    receive() external payable {
        if (!accepts) revert("nope");
    }
}

/// EVM tests for PrivatePaymentLinkV2 (local only, not deployed).
/// Each v1 KNOWN FLAW from PrivatePaymentLink.t.sol has a counterpart
/// here asserting the fix. No deployment is performed by this suite.
contract PrivatePaymentLinkV2Test {
    VmV2 internal constant vm = VmV2(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    PrivatePaymentLinkV2 internal escrow;
    address internal sender = address(0xA11CE);
    address internal recipient = address(0xB0B);
    address internal attacker = address(0xBAD);
    bytes32 internal secret = bytes32(uint256(0x5EC0E7));
    bytes32 internal commitment;

    event Deposited(bytes32 indexed commitment, uint256 amount);
    event Committed(bytes32 indexed commitHash);
    event Claimed(bytes32 indexed commitment, address indexed recipient, uint256 amount);
    event Refunded(bytes32 indexed commitment, uint256 amount);

    function setUp() public {
        escrow = new PrivatePaymentLinkV2();
        commitment = sha256(abi.encodePacked(secret));
        vm.deal(sender, 10 ether);
        vm.deal(attacker, 10 ether);
        vm.warp(1_700_000_000);
    }

    function _deposit(uint256 amount, uint64 delay) internal {
        vm.prank(sender);
        escrow.deposit{value: amount}(commitment, delay);
    }

    function _commitHash(bytes32 s, address to) internal view returns (bytes32) {
        return keccak256(abi.encode(s, to, address(escrow), block.chainid));
    }

    function _commitAs(address who, bytes32 s, address to) internal {
        vm.prank(who);
        escrow.commit(_commitHash(s, to));
    }

    /// Full happy-path claim: commit, wait out MIN_COMMIT_WAIT, reveal.
    function _claim(address who, bytes32 s, address to) internal {
        _commitAs(who, s, to);
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        vm.prank(who);
        escrow.reveal(s, payable(to));
    }

    function _assertEq(uint256 a, uint256 b, string memory what) internal pure {
        require(a == b, what);
    }

    // --- deposit: denominations, bounds -------------------------------
    function test_AllFixedDenominationsAccepted() public {
        uint256[5] memory denoms = [uint256(0.01 ether), 0.05 ether, 0.1 ether, 0.5 ether, 1 ether];
        for (uint256 i = 0; i < denoms.length; i++) {
            bytes32 c = sha256(abi.encodePacked(secret, i));
            vm.prank(sender);
            escrow.deposit{value: denoms[i]}(c, 1 days);
            (uint256 amount,,,,) = escrow.deposits(c);
            _assertEq(amount, denoms[i], "amount stored");
        }
    }

    function test_BadDenominationReverts() public {
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.BadDenomination.selector);
        escrow.deposit{value: 0.02 ether}(commitment, 1 days);
    }

    function testFuzz_BadDenominationReverts(uint256 amount) public {
        vm.assume(amount <= 10 ether);
        vm.assume(!escrow.isDenomination(amount));
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.BadDenomination.selector);
        escrow.deposit{value: amount}(commitment, 1 days);
    }

    function test_DuplicateCommitmentReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLinkV2.AlreadyExists.selector);
        escrow.deposit{value: 0.01 ether}(commitment, 1 days);
    }

    function test_ZeroCommitmentReverts() public {
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.ZeroCommitment.selector);
        escrow.deposit{value: 0.1 ether}(bytes32(0), 1 days);
    }

    function test_RefundDelayBelowMinimumReverts() public {
        // v1 flaw: refundDelay=0 allowed instant refund.
        uint64 minDelay = escrow.MIN_REFUND_DELAY();
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.BadRefundDelay.selector);
        escrow.deposit{value: 0.1 ether}(commitment, 0);
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.BadRefundDelay.selector);
        escrow.deposit{value: 0.1 ether}(commitment, minDelay - 1);
    }

    function test_RefundDelayAboveMaximumReverts() public {
        uint64 maxDelay = escrow.MAX_REFUND_DELAY();
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.BadRefundDelay.selector);
        escrow.deposit{value: 0.1 ether}(commitment, maxDelay + 1);
    }

    function test_RefundDelayBoundsAccepted() public {
        vm.prank(sender);
        escrow.deposit{value: 0.1 ether}(commitment, escrow.MIN_REFUND_DELAY());
        bytes32 c2 = sha256(abi.encodePacked(secret, uint256(2)));
        vm.prank(sender);
        escrow.deposit{value: 0.1 ether}(c2, escrow.MAX_REFUND_DELAY());
    }

    // --- happy path ----------------------------------------------------
    function test_HappyPathDepositCommitWaitRevealPays() public {
        vm.expectEmit(true, false, false, true, address(escrow));
        emit Deposited(commitment, 0.1 ether);
        _deposit(0.1 ether, 7 days);

        vm.expectEmit(true, false, false, true, address(escrow));
        emit Committed(_commitHash(secret, recipient));
        _commitAs(recipient, secret, recipient);

        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        uint256 before = recipient.balance;
        vm.expectEmit(true, true, false, true, address(escrow));
        emit Claimed(commitment, recipient, 0.1 ether);
        vm.prank(recipient);
        escrow.reveal(secret, payable(recipient));
        _assertEq(recipient.balance - before, 0.1 ether, "recipient paid");
        (, bool claimed,,,) = escrow.deposits(commitment);
        require(claimed, "claimed flag");
        _assertEq(address(escrow).balance, 0, "escrow empty");
    }

    // --- anti-front-run (v1 flaw 2) ------------------------------------
    function test_FrontRunCopiedRevealCannotRedirectToAttacker() public {
        _deposit(0.1 ether, 7 days);
        // Legitimate claimer commits (hash only; secret not leaked).
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());

        // Attacker sees reveal(secret, recipient) in the mempool and
        // copies the secret but swaps in their own address: no commit
        // binds secret->attacker, so it reverts.
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLinkV2.NoCommit.selector);
        escrow.reveal(secret, payable(attacker));

        // Attacker now commits secret->attacker, but a fresh commit is
        // too young to reveal; the legitimate reveal lands first.
        _commitAs(attacker, secret, attacker);
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLinkV2.CommitTooYoung.selector);
        escrow.reveal(secret, payable(attacker));

        uint256 recipBefore = recipient.balance;
        uint256 attackerBefore = attacker.balance;
        vm.prank(recipient);
        escrow.reveal(secret, payable(recipient));
        _assertEq(recipient.balance - recipBefore, 0.1 ether, "legit recipient paid");
        _assertEq(attacker.balance, attackerBefore, "attacker got nothing");

        // Even after the attacker's commit ages, the deposit is claimed.
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLinkV2.AlreadyClaimed.selector);
        escrow.reveal(secret, payable(attacker));
    }

    function test_FrontRunVerbatimCopyOnlyPaysLegitRecipient() public {
        _deposit(0.1 ether, 7 days);
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        // Attacker replays the exact reveal calldata with higher gas:
        // funds still go to the committed recipient, not the attacker.
        uint256 attackerBefore = attacker.balance;
        vm.prank(attacker);
        escrow.reveal(secret, payable(recipient));
        _assertEq(recipient.balance, 0.1 ether, "committed recipient paid");
        _assertEq(attacker.balance, attackerBefore, "attacker got nothing");
    }

    function test_RevealWithoutCommitReverts() public {
        // The v1 one-step claim no longer exists.
        _deposit(0.1 ether, 7 days);
        vm.expectRevert(PrivatePaymentLinkV2.NoCommit.selector);
        escrow.reveal(secret, payable(recipient));
    }

    function test_RevealBeforeWaitRevertsThenSucceeds() public {
        _deposit(0.1 ether, 7 days);
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT() - 1);
        vm.prank(recipient);
        vm.expectRevert(PrivatePaymentLinkV2.CommitTooYoung.selector);
        escrow.reveal(secret, payable(recipient));
        vm.warp(block.timestamp + 1);
        vm.prank(recipient);
        escrow.reveal(secret, payable(recipient));
        _assertEq(recipient.balance, 0.1 ether, "paid after full wait");
    }

    function test_CommitForOtherRecipientDoesNotAuthorize() public {
        _deposit(0.1 ether, 7 days);
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        // Same secret, different recipient than committed: hash differs.
        vm.expectRevert(PrivatePaymentLinkV2.NoCommit.selector);
        escrow.reveal(secret, payable(attacker));
    }

    function test_RecommitDoesNotResetTimer() public {
        // Griefing guard: attacker re-sending the victim's commit hash
        // must not restart the wait.
        _deposit(0.1 ether, 7 days);
        _commitAs(recipient, secret, recipient);
        uint64 committedAt = escrow.commits(_commitHash(secret, recipient));
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT() - 10);
        vm.prank(attacker);
        escrow.commit(_commitHash(secret, recipient)); // idempotent no-op
        _assertEq(
            escrow.commits(_commitHash(secret, recipient)), committedAt, "timer untouched"
        );
        vm.warp(block.timestamp + 10);
        vm.prank(recipient);
        escrow.reveal(secret, payable(recipient));
        _assertEq(recipient.balance, 0.1 ether, "paid on original schedule");
    }

    function test_ExpiredCommitRevertsAndRecommitWorks() public {
        _deposit(0.1 ether, 30 days);
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + escrow.COMMIT_WINDOW() + 1);
        vm.prank(recipient);
        vm.expectRevert(PrivatePaymentLinkV2.CommitExpired.selector);
        escrow.reveal(secret, payable(recipient));
        // Re-commit after expiry starts a fresh wait, then pays.
        _claim(recipient, secret, recipient);
        _assertEq(recipient.balance, 0.1 ether, "paid after re-commit");
    }

    function test_StaleCommitDoesNotBlockRefund() public {
        _deposit(0.1 ether, 1 days);
        _commitAs(recipient, secret, recipient); // never revealed
        vm.warp(block.timestamp + 1 days); // refundAfter reached
        uint256 before = sender.balance;
        vm.prank(sender);
        escrow.refund(commitment);
        _assertEq(sender.balance - before, 0.1 ether, "refund not blocked by commit");
    }

    // --- claim guards ---------------------------------------------------
    function test_ZeroRecipientReverts() public {
        // v1 flaw: claim to zero address burned the funds.
        _deposit(0.1 ether, 7 days);
        _commitAs(recipient, secret, address(0));
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        vm.expectRevert(PrivatePaymentLinkV2.ZeroRecipient.selector);
        escrow.reveal(secret, payable(address(0)));
        (, bool claimed,,,) = escrow.deposits(commitment);
        require(!claimed, "not claimed");
        _assertEq(address(escrow).balance, 0.1 ether, "funds intact");
    }

    function test_WrongSecretRevertsNotFound() public {
        _deposit(0.1 ether, 7 days);
        bytes32 wrong = bytes32(uint256(0xDEAD));
        _commitAs(recipient, wrong, recipient);
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        vm.expectRevert(PrivatePaymentLinkV2.NotFound.selector);
        escrow.reveal(wrong, payable(recipient));
    }

    function test_DoubleClaimReverts() public {
        _deposit(0.1 ether, 7 days);
        _claim(recipient, secret, recipient);
        // Fresh commit + wait cannot claim a second time.
        _commitAs(attacker, secret, attacker);
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLinkV2.AlreadyClaimed.selector);
        escrow.reveal(secret, payable(attacker));
    }

    function test_ReentrantRecipientPaidExactlyOnce() public {
        _deposit(0.1 ether, 7 days);
        ReentrantClaimerV2 claimer = new ReentrantClaimerV2(escrow, secret);
        claimer.commitSelf();
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        claimer.attack();
        _assertEq(claimer.received(), 0.1 ether, "paid once despite reentrancy");
        _assertEq(address(escrow).balance, 0, "escrow empty");
    }

    function test_RevertingRecipientRevealRevertsAndCanRetry() public {
        _deposit(0.1 ether, 7 days);
        RevertingRecipientV2 bad = new RevertingRecipientV2();
        _commitAs(recipient, secret, address(bad));
        vm.warp(block.timestamp + escrow.MIN_COMMIT_WAIT());
        vm.expectRevert(PrivatePaymentLinkV2.TransferFailed.selector);
        escrow.reveal(secret, payable(address(bad)));
        (, bool claimed,,,) = escrow.deposits(commitment);
        require(!claimed, "not marked claimed after revert");
        // Same commit still valid in-window: retry once recipient accepts.
        bad.setAccepts(true);
        escrow.reveal(secret, payable(address(bad)));
        _assertEq(address(bad).balance, 0.1 ether, "retry succeeds");
    }

    // --- deadline / refund semantics (v1 flaw 5) ------------------------
    function test_ClaimJustBeforeDeadlineSucceeds() public {
        _deposit(0.1 ether, 1 days);
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + 1 days - 1); // refundAfter - 1
        vm.prank(recipient);
        escrow.reveal(secret, payable(recipient));
        _assertEq(recipient.balance, 0.1 ether, "paid before deadline");
    }

    function test_ClaimAtAndAfterDeadlineReverts() public {
        // v1 flaw: claim worked arbitrarily long after refundAfter.
        _deposit(0.1 ether, 1 days);
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + 1 days); // exactly refundAfter
        vm.prank(recipient);
        vm.expectRevert(PrivatePaymentLinkV2.ClaimExpired.selector);
        escrow.reveal(secret, payable(recipient));
        vm.warp(block.timestamp + 30 days);
        vm.prank(recipient);
        vm.expectRevert(PrivatePaymentLinkV2.ClaimExpired.selector);
        escrow.reveal(secret, payable(recipient));
    }

    function test_RefundBeforeDeadlineReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 1 days - 1);
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.TooEarlyToRefund.selector);
        escrow.refund(commitment);
    }

    function test_RefundAtDeadlinePaysDepositor() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 1 days);
        uint256 before = sender.balance;
        vm.expectEmit(true, false, false, true, address(escrow));
        emit Refunded(commitment, 0.1 ether);
        vm.prank(sender);
        escrow.refund(commitment);
        _assertEq(sender.balance - before, 0.1 ether, "depositor refunded");
    }

    function test_RefundByNonDepositorReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 2 days);
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLinkV2.TooEarlyToRefund.selector);
        escrow.refund(commitment);
    }

    function test_DoubleRefundReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 2 days);
        vm.prank(sender);
        escrow.refund(commitment);
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.AlreadyClaimed.selector);
        escrow.refund(commitment);
    }

    function test_ClaimAfterRefundReverts() public {
        _deposit(0.1 ether, 1 days);
        _commitAs(recipient, secret, recipient);
        vm.warp(block.timestamp + 2 days);
        vm.prank(sender);
        escrow.refund(commitment);
        vm.prank(recipient);
        vm.expectRevert(PrivatePaymentLinkV2.AlreadyClaimed.selector);
        escrow.reveal(secret, payable(recipient));
    }

    function test_RefundAfterClaimReverts() public {
        _deposit(0.1 ether, 1 days);
        _claim(recipient, secret, recipient);
        vm.warp(block.timestamp + 2 days);
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.AlreadyClaimed.selector);
        escrow.refund(commitment);
    }

    function test_RefundUnknownCommitmentReverts() public {
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLinkV2.NotFound.selector);
        escrow.refund(bytes32(uint256(0x1234)));
    }
}
