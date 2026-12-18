# HushLink internal audit — 16 Dec 2026 (Path B maturation)

Scope: `contracts/PrivatePaymentLink.sol` (deployed BSC Testnet
`0x4fb0e1096d11b924aba6cf15f43d95ea1b44639d`, unchanged — no new deploy
without ayah's word), `src/crypto.mjs`, `src/wallet.mjs`, `src/explorer.mjs`,
`public/app.js`. Method: line-by-line read + reproduction tests first
(`test/hardening.test.mjs`, 9 tests). Fixed client-side where proven;
contract changes are v2 recommendations only, since the deployed bytecode
cannot change.

> **Correction 2026-12-18:** finding 6 below ("deposit side stays
> unlinked") is WRONG — the same commitment appears in deposit and claim,
> and `deposits()` exposes the depositor, so sender → recipient + amount +
> timing are publicly linkable after claim. See `../../AUDIT-20261218.md`.
> Claims in README/UI/explorer were lowered accordingly the same day;
> contract EVM tests now live in `contracts/test/`.

## Contract findings

Sound: checks-effects-interactions in `claim`/`refund` (flag set before the
call, so reentrancy cannot double-claim or claim+refund); a reverting
recipient resets `claimed` via transaction revert, so claim can be retried
to another address; fixed denominations enforced; commitment reuse is
impossible forever (`AlreadyExists`), which is the nullifier property;
`uint64(block.timestamp) + refundDelay` overflow reverts (checked math).

1. **Claim to zero address burns funds (Medium, v2 fix; client fixed now).**
   `claim(secret, address(0))` succeeds and destroys the deposit. Client now
   rejects the zero address in link creation and claim encoding. v2:
   `if (recipient == address(0)) revert ZeroRecipient();`
2. **Mempool front-running of claim (inherent bearer design).** The claim
   transaction reveals the secret publicly before it is mined; anyone can
   copy it and claim to their own address with higher gas. This is the
   "link = cash" property, but worse: even the rightful holder can be
   front-run at claim time. Mitigations for v2/production: commit-reveal
   claim (hash of secret+recipient first), or settle via AnomaPay shielded
   transfer (Path A). Documented in UI warning; not fixable client-side.
3. **Deposit griefing (Low).** Anyone who sees a deposit transaction can
   copy the commitment and deposit the minimum first; the real deposit
   reverts `AlreadyExists`. The griefer cannot claim (no secret) and only
   recovers via refund after the delay, so it costs them locked funds.
   v2 could bind the commitment to the depositor, but that weakens the
   deposit↔claim unlinkability — tradeoff, not an obvious fix.
4. **Claim/refund race at expiry (Low, client mitigated).** Refund opened
   the same second the link expired, letting the depositor front-run a
   pending claim. Client now sets refund delay = expiry + 1h grace
   (`refundDelayForExpiry`); no-expiry links refund after 7 days.
5. **Forced native token is stuck (Info).** No `receive`/sweep; BNB forced
   in via `selfdestruct` can never leave. Acceptable for escrow.
6. **`Claimed` event links commitment→recipient+amount (Info, inherent).**
   The claim side is public by design. ~~The deposit side stays unlinked.~~ (Corrected 2026-12-18: it does not — see note above.)

## Client findings — all reproduced by test, then fixed

1. **Status validated after sending (High UX/correctness).** `sendAndWait`
   sent the transaction, waited for the receipt, and only then called
   `nextStatus` — an invalid status move reported failure for a transaction
   that had already succeeded on-chain. Now validated before sending; test
   proves no `eth_sendTransaction` is issued.
2. **Link amount never checked against the deposit (High trust).** A sender
   could deposit 0.01 under a commitment while the encrypted link promises
   1 tBNB; the claim UI showed only status. Now `amountMatchesLink`
   compares on-chain `amountWei` with the link amount and the UI warns
   prominently on mismatch.
3. **Crafted link payloads trusted (Medium).** Anyone can encrypt arbitrary
   JSON with their own key; `openPaymentLink` returned it unvalidated
   (bad recipient, non-denomination amount, 4-byte secret, non-string
   memo). All fields now validated; memo capped at 500 chars.
4. **Explorer rows rendered with `innerHTML` (Medium, latent XSS).** Values
   were internal today, but denomination/status strings flowed into HTML.
   Rows are now built with `textContent` only, and `explorerView`/
   `buildReceipt` validate status enum + denomination, which also blocks
   receipt line-spoofing via newline injection.
5. **Secret stayed in URL/history after opening (Medium privacy).** The
   fragment is now cleared via `history.replaceState` once read, and the
   page sends `Referrer-Policy: no-referrer`.
6. **Zero address accepted (see contract #1)** — rejected in
   `assertRecipient` and wallet address encoding.
7. **RPC failures dressed as parse errors (Low).** `checkOnChain` now
   surfaces HTTP status and malformed/missing results honestly.
8. **Float refund delay threw a raw RangeError (Low).** Now a clear error.

Crypto core checked sound: 32-byte key + 32-byte secret + 12-byte IV from
`crypto.getRandomValues`, AES-256-GCM authentication (tamper = throw),
commitment is `sha256(secret)` matching the contract, secret/key only in
the fragment. No AAD binding ciphertext↔commitment — finding #2 above is
the practical consequence and is now surfaced to the claimer.

## Mobile UX / plain language

44px touch targets, full-width buttons and 16px inputs on small screens
(no iOS focus zoom), long hashes wrap instead of overflowing tables,
receipt checkboxes no longer stretched full-width, a 3-step plain-language
summary at the top, and a "link = cash, never post it publicly" warning at
creation. Public-vs-private tables and wallet errors were already plain
English; the amount-mismatch warning is new.
