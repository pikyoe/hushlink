// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../PrivatePaymentLink.sol";

/// Minimal cheatcode interface (no forge-std dependency, runs offline).
interface Vm {
    function deal(address who, uint256 amount) external;
    function prank(address who) external;
    function warp(uint256 timestamp) external;
    function expectRevert(bytes4 selector) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData, address emitter) external;
    function assume(bool condition) external;
}

/// Recipient that tries to claim twice via reentrancy.
contract ReentrantClaimer {
    PrivatePaymentLink public target;
    bytes32 public secret;
    uint256 public received;

    constructor(PrivatePaymentLink _target, bytes32 _secret) {
        target = _target;
        secret = _secret;
    }

    function attack() external {
        target.claim(secret, payable(address(this)));
    }

    receive() external payable {
        received += msg.value;
        // Reenter: must fail (claimed flag is set before the call, CEI).
        try target.claim(secret, payable(address(this))) {} catch {}
    }
}

/// Recipient that always reverts on receiving.
contract RevertingRecipient {
    receive() external payable {
        revert("nope");
    }
}

/// EVM tests for the deployed v1 escrow (audit 2026-12-18, finding 3: the
/// contract previously had zero tests). Tests labelled KNOWN FLAW assert
/// the current v1 behaviour honestly; they are the v2 fix list, not
/// endorsements. No deployment is performed by this suite.
contract PrivatePaymentLinkTest {
    Vm internal constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    PrivatePaymentLink internal escrow;
    address internal sender = address(0xA11CE);
    address internal recipient = address(0xB0B);
    address internal attacker = address(0xBAD);
    bytes32 internal secret = bytes32(uint256(0x5EC0E7));
    bytes32 internal commitment;

    event Deposited(bytes32 indexed commitment, uint256 amount);
    event Claimed(bytes32 indexed commitment, address indexed recipient, uint256 amount);
    event Refunded(bytes32 indexed commitment, uint256 amount);

    function setUp() public {
        escrow = new PrivatePaymentLink();
        commitment = sha256(abi.encodePacked(secret));
        vm.deal(sender, 10 ether);
        vm.deal(attacker, 10 ether);
        vm.warp(1_700_000_000);
    }

    function _deposit(uint256 amount, uint64 delay) internal {
        vm.prank(sender);
        escrow.deposit{value: amount}(commitment, delay);
    }

    function _assertEq(uint256 a, uint256 b, string memory what) internal pure {
        require(a == b, what);
    }

    // --- denominations -------------------------------------------------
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
        vm.expectRevert(PrivatePaymentLink.BadDenomination.selector);
        escrow.deposit{value: 0.02 ether}(commitment, 1 days);
    }

    function testFuzz_BadDenominationReverts(uint256 amount) public {
        vm.assume(amount <= 10 ether);
        vm.assume(!escrow.isDenomination(amount));
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLink.BadDenomination.selector);
        escrow.deposit{value: amount}(commitment, 1 days);
    }

    function test_DuplicateCommitmentReverts() public {
        _deposit(0.1 ether, 1 days);
        // Anyone squatting the commitment first blocks the real deposit
        // (audit finding 6, griefing) — asserted as current behaviour.
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLink.AlreadyExists.selector);
        escrow.deposit{value: 0.01 ether}(commitment, 1 days);
    }

    function test_DepositExposesDepositorPublicly() public {
        // Audit finding 1: deposits() getter links depositor publicly.
        _deposit(0.1 ether, 1 days);
        (uint256 amount, bool claimed, bool refunded, address depositor, uint64 refundAfter) =
            escrow.deposits(commitment);
        _assertEq(amount, 0.1 ether, "amount public");
        require(!claimed && !refunded, "flags");
        require(depositor == sender, "depositor is public");
        _assertEq(refundAfter, uint64(block.timestamp) + 1 days, "refundAfter public");
    }

    function test_DepositEmitsEvent() public {
        vm.expectEmit(true, false, false, true, address(escrow));
        emit Deposited(commitment, 0.1 ether);
        _deposit(0.1 ether, 1 days);
    }

    // --- claim ----------------------------------------------------------
    function test_ClaimPaysRecipientOnce() public {
        _deposit(0.1 ether, 1 days);
        uint256 before = recipient.balance;
        vm.expectEmit(true, true, false, true, address(escrow));
        emit Claimed(commitment, recipient, 0.1 ether);
        escrow.claim(secret, payable(recipient));
        _assertEq(recipient.balance - before, 0.1 ether, "recipient paid");
        (, bool claimed,,,) = escrow.deposits(commitment);
        require(claimed, "claimed flag");
    }

    function test_DoubleClaimReverts() public {
        _deposit(0.1 ether, 1 days);
        escrow.claim(secret, payable(recipient));
        vm.expectRevert(PrivatePaymentLink.AlreadyClaimed.selector);
        escrow.claim(secret, payable(recipient));
    }

    function test_WrongSecretRevertsNotFound() public {
        _deposit(0.1 ether, 1 days);
        vm.expectRevert(PrivatePaymentLink.NotFound.selector);
        escrow.claim(bytes32(uint256(0xDEAD)), payable(recipient));
    }

    function test_ClaimBeforeDepositReverts() public {
        vm.expectRevert(PrivatePaymentLink.NotFound.selector);
        escrow.claim(secret, payable(recipient));
    }

    function test_KnownFlaw_AnyoneWithSecretClaimsToAnyAddress() public {
        // Bearer-note semantics + mempool front-running (audit findings
        // 2 and 8): whoever sees the secret first takes the funds.
        _deposit(0.1 ether, 1 days);
        uint256 before = attacker.balance;
        vm.prank(attacker);
        escrow.claim(secret, payable(attacker));
        _assertEq(attacker.balance - before, 0.1 ether, "attacker took it");
    }

    function test_KnownFlaw_ZeroRecipientBurnsFunds() public {
        // Audit finding 7: client rejects zero address, contract does not.
        _deposit(0.1 ether, 1 days);
        escrow.claim(secret, payable(address(0)));
        (, bool claimed,,,) = escrow.deposits(commitment);
        require(claimed, "claimed to zero address");
        _assertEq(address(escrow).balance, 0, "funds left escrow to zero address");
    }

    function test_ReentrantRecipientPaidExactlyOnce() public {
        _deposit(0.1 ether, 1 days);
        ReentrantClaimer claimer = new ReentrantClaimer(escrow, secret);
        claimer.attack();
        _assertEq(claimer.received(), 0.1 ether, "paid once despite reentrancy");
        _assertEq(address(escrow).balance, 0, "escrow empty");
    }

    function test_RevertingRecipientClaimRevertsAndCanRetry() public {
        _deposit(0.1 ether, 1 days);
        RevertingRecipient bad = new RevertingRecipient();
        vm.expectRevert(PrivatePaymentLink.TransferFailed.selector);
        escrow.claim(secret, payable(address(bad)));
        (, bool claimed,,,) = escrow.deposits(commitment);
        require(!claimed, "not marked claimed after revert");
        escrow.claim(secret, payable(recipient));
        _assertEq(recipient.balance, 0.1 ether, "retry succeeds");
    }

    // --- refund ---------------------------------------------------------
    function test_RefundTooEarlyReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLink.TooEarlyToRefund.selector);
        escrow.refund(commitment);
    }

    function test_RefundByNonDepositorReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 2 days);
        vm.prank(attacker);
        vm.expectRevert(PrivatePaymentLink.TooEarlyToRefund.selector);
        escrow.refund(commitment);
    }

    function test_RefundAfterDelayPaysDepositor() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 1 days);
        uint256 before = sender.balance;
        vm.expectEmit(true, false, false, true, address(escrow));
        emit Refunded(commitment, 0.1 ether);
        vm.prank(sender);
        escrow.refund(commitment);
        _assertEq(sender.balance - before, 0.1 ether, "depositor refunded");
    }

    function test_DoubleRefundReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 2 days);
        vm.prank(sender);
        escrow.refund(commitment);
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLink.AlreadyClaimed.selector);
        escrow.refund(commitment);
    }

    function test_ClaimAfterRefundReverts() public {
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 2 days);
        vm.prank(sender);
        escrow.refund(commitment);
        vm.expectRevert(PrivatePaymentLink.AlreadyClaimed.selector);
        escrow.claim(secret, payable(recipient));
    }

    function test_RefundAfterClaimReverts() public {
        _deposit(0.1 ether, 1 days);
        escrow.claim(secret, payable(recipient));
        vm.warp(block.timestamp + 2 days);
        vm.prank(sender);
        vm.expectRevert(PrivatePaymentLink.AlreadyClaimed.selector);
        escrow.refund(commitment);
    }

    function test_KnownFlaw_ZeroRefundDelayRefundsImmediately() public {
        // Audit finding 5: no minimum refundDelay; expiry is client-side,
        // so claim and refund race after refundAfter.
        _deposit(0.1 ether, 0);
        vm.prank(sender);
        escrow.refund(commitment);
        (,, bool refunded,,) = escrow.deposits(commitment);
        require(refunded, "immediate refund with zero delay");
    }

    function test_ClaimStillWorksAfterRefundAfterUntilRefundWins() public {
        // Audit finding 5: contract has no claim deadline.
        _deposit(0.1 ether, 1 days);
        vm.warp(block.timestamp + 30 days);
        escrow.claim(secret, payable(recipient));
        _assertEq(recipient.balance, 0.1 ether, "late claim still pays");
    }
}
