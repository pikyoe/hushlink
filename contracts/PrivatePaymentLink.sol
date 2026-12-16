// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PrivatePaymentLink — fixed-denomination commitment escrow for BSC Testnet
/// @notice The depositor publishes only sha256(claimSecret) and a fixed
/// denomination. Recipient and memo stay inside the encrypted payment link
/// (URL fragment, never sent to a server). Whoever holds the link reveals
/// the secret to claim to any address they choose, breaking the public
/// link between depositor and recipient. Each commitment can be claimed
/// once (nullifier = the commitment itself).
contract PrivatePaymentLink {
    struct Deposit {
        uint256 amount;
        bool claimed;
        bool refunded;
        address depositor;
        uint64 refundAfter;
    }

    mapping(bytes32 => Deposit) public deposits;

    event Deposited(bytes32 indexed commitment, uint256 amount);
    event Claimed(bytes32 indexed commitment, address indexed recipient, uint256 amount);
    event Refunded(bytes32 indexed commitment, uint256 amount);

    error BadDenomination();
    error AlreadyExists();
    error NotFound();
    error AlreadyClaimed();
    error TooEarlyToRefund();
    error TransferFailed();

    function isDenomination(uint256 amount) public pure returns (bool) {
        return amount == 0.01 ether || amount == 0.05 ether || amount == 0.1 ether
            || amount == 0.5 ether || amount == 1 ether;
    }

    /// @param commitment sha256(claimSecret), computed off-chain.
    /// @param refundDelay seconds after which the depositor may reclaim.
    function deposit(bytes32 commitment, uint64 refundDelay) external payable {
        if (!isDenomination(msg.value)) revert BadDenomination();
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

    /// @notice Claim by revealing the secret. Recipient is chosen at claim
    /// time and need not be the address the link was created for.
    function claim(bytes32 claimSecret, address payable recipient) external {
        bytes32 commitment = sha256(abi.encodePacked(claimSecret));
        Deposit storage d = deposits[commitment];
        if (d.amount == 0) revert NotFound();
        if (d.claimed || d.refunded) revert AlreadyClaimed();
        d.claimed = true; // nullifier: one claim per commitment
        uint256 amount = d.amount;
        (bool ok, ) = recipient.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Claimed(commitment, recipient, amount);
    }

    function refund(bytes32 commitment) external {
        Deposit storage d = deposits[commitment];
        if (d.amount == 0) revert NotFound();
        if (d.claimed || d.refunded) revert AlreadyClaimed();
        if (msg.sender != d.depositor || block.timestamp < d.refundAfter) revert TooEarlyToRefund();
        d.refunded = true;
        (bool ok, ) = payable(d.depositor).call{value: d.amount}("");
        if (!ok) revert TransferFailed();
        emit Refunded(commitment, d.amount);
    }
}
