# HushLink — Private Payment Links on BNB Chain

**BNB Chain Privacy Hackathon · AnomaPay track: "Onchain Privacy Made Easy"**

Send a payment link instead of a plain transfer. The memo and the intended
recipient stay inside the encrypted link until claim — but read the honest
limits below: today's demo settlement is a public escrow, not a shielded
pool, and a determined observer can link deposit and claim on-chain.

## Why

A normal BSC transfer publishes sender, recipient, exact amount, and timing
forever. For payroll, invoices, tips, and remittances that is a privacy leak
most people never agreed to. AnomaPay fixes this with a shielded pool:
deposit publicly, transfer privately inside the pool, withdraw when you
choose. HushLink turns that idea into the simplest possible UX — a link —
and explains it in plain language.

## How it works

1. **Commit.** The sender locks a fixed denomination of testnet BNB in
   `PrivatePaymentLinkV2.sol` under a commitment: `sha256(claimSecret)`.
   The chain publicly sees the depositor address, the commitment, one of
   five fixed sizes (0.01 / 0.05 / 0.1 / 0.5 / 1 tBNB), and the timing.
   Fixed sizes avoid odd-amount fingerprinting; they do not unlink a
   payment, because the commitment is unique per link.
2. **Share the link.** Recipient, amount, and memo are encrypted with
   AES-256-GCM. The key, ciphertext, and claim secret live in the URL
   fragment (`#...`), which browsers never send to a server.
3. **Claim (commit-reveal).** Whoever holds the link first sends
   `commit(keccak256(secret, recipient, contract, chainId))` — a hash that
   reveals neither secret nor recipient — waits 120 seconds, then
   `reveal(secret, recipient)`. Copying the reveal from the mempool only
   pays the recipient locked into the commit, so a claim cannot be
   front-run to a thief's address. Each commitment is a nullifier: it can
   be claimed exactly once, and only before `refundAfter`; at/after that
   deadline only the depositor can refund (no claim/refund race).

**What is actually private in the demo today:** the memo/purpose and the
intended recipient inside the encrypted link, and the claim secret — until
claim reveals it. **What is public:** depositor address, commitment,
fixed denomination, deposit/claim timing, the claim recipient, and the
gas payer. Because the same commitment appears in the deposit and the
claim, anyone can link sender → recipient + amount + timing after the
claim. This is a bearer-note escrow with an encrypted memo, **not** a
shielded pool. Real unlinkability requires AnomaPay shielded settlement
(Path A, below) or a redesigned contract — see the 18 Dec 2026 audit
(`../AUDIT-20261218.md`). The v1 contract broadcast the secret in claim
calldata, so a claim could be front-run from the mempool; v2's
commit-reveal (above) closes that. It does not stop someone who holds
the link itself — that is bearer-note semantics.

### Relation to AnomaPay

AnomaPay provides shielded ERC-20 transfers on EVM chains including BSC:
assets enter a shielded pool whose total is public while ownership inside
is private, and internal transfers are visible only to the parties.
HushLink is the onboarding/UX layer for that model — the same
deposit → private transfer → withdraw shape, presented as a shareable link
with a plain-language explainer. The production path is to settle claims
through AnomaPay shielded transfers instead of the demo escrow contract.

**Real SDK use today (Path B, 16 Dec 2026):** the demo imports the published
`@anomaorg/anoma-app-sdk` 2.0.1 and uses its actual domain logic in the
browser — `createUserKeyring` generates an ephemeral keyring,
`getPayAddressFromKeyring` derives the user's Pay Address,
`isValidPayAddress`/`decodePayAddress` validate Pay Addresses other people
share. The seed stays in tab memory only (copyable by the holder, never sent
or logged); closing the tab destroys an unsaved identity.

**Honest limit:** shielded-transfer settlement (Path A) is behind
`SHIELDED_TRANSFER_ENABLED = false` in `src/anoma.mjs`. The published 2.0.1
package does not export the backend/indexer clients the docs describe, and
`TransferBuilder` needs a verifying key from the backend network
configuration, which is not yet available to us. Until it is, demo settlement
remains the BSC Testnet escrow contract, and the UI says so.

## Run it

```bash
npm install
npm test          # 46 JS tests: link crypto + AnomaPay keyring/Pay Address + explorer/receipt + wallet + audit hardening + 18 Dec audit regressions
forge test        # 53 EVM contract tests, 31 v2 + 22 v1 (contracts/test/, no forge-std; needs Foundry + cached solc 0.8.26)
npm run build     # bundle demo (incl. SDK) -> public/app.bundle.js + dist-single.html
npm start         # serve the demo site on http://localhost:4173
```

The demo site is static (`public/`, after `npm run build`) and ready to
deploy to any static host (Cloudflare Pages, Vercel, GitHub Pages).
`dist-single.html` is the same demo as one self-contained file.

## Layout

- `contracts/PrivatePaymentLinkV2.sol` — BSC Testnet (chain 97) commitment escrow, commit-reveal claim (v1 `PrivatePaymentLink.sol` kept for reference)
- `src/crypto.mjs` — isomorphic WebCrypto primitives (browser + Node)
- `src/anoma.mjs` — real AnomaPay SDK keyring/Pay Address (Path B); Path A flag
- `src/explorer.mjs` — explorer view (public vs private) + selective receipt + read-only on-chain check
- `src/wallet.mjs` — browser-wallet deposit/claim/refund on BSC Testnet (EIP-1193, chain-97 guard, user signs, no keys in code)
- `public/` — demo site + plain-language privacy explainer
- `test/` — JS tests (46) incl. `audit20261218.test.mjs` (honest-claims/CSP/UX regressions)
- `contracts/test/` — Foundry EVM tests (53 total: 31 for v2 commit-reveal, 22 for v1): denominations, claim/refund races, reentrancy, reverting recipient, front-run resistance, and KNOWN-FLAW tests asserting the old v1 behaviour as the record of what v2 fixed
- `docs/CONTRACT-AUDIT.md` — internal audit 16 Dec 2026: findings, client fixes, v2 recommendations

## Safety

Testnet only. Never use real funds. Anyone holding a link can claim it, to
any address — the recipient field in the link is a suggestion, not a lock —
so treat links like cash. Deposit and claim are publicly linkable (above).
This is a hackathon demo, not audited production code.

## Status / remaining

- [x] Crypto core + tests passing (46/46 JS + 53/53 Foundry EVM contract tests, 18 Dec 2026)
- [x] 18 Dec 2026 audit fixes: privacy claims lowered to honest bearer-note escrow wording in README/UI/explorer, CSP (meta + `public/_headers`, hash-based for `dist-single.html`), recipient recheck button, sender session restore (public fields only), clipboard fallback, wallet-cache revalidation, on-chain refundAfter — see `../AUDIT-20261218.md`. Path A remains open.
- [x] Internal audit + hardening (16 Dec 2026): status validated before sending, link amount checked against on-chain deposit, crafted-payload validation, no-innerHTML rendering, fragment cleared from history, refund grace period, mobile UX — see `docs/CONTRACT-AUDIT.md`
- [x] Explorer view + selective receipt in demo (16 Dec 2026): public-vs-private panel, read-only `eth_call` status check against the escrow contract, receipt with holder-chosen fields only (secret/recipient/memo can never enter it)
- [x] Real AnomaPay SDK 2.0.1 keyring + Pay Address in demo (Path B, 16 Dec 2026)
- [ ] AnomaPay shielded-transfer settlement (Path A — gated on backend network config)
- [x] Escrow contract (fixed denominations, nullifier, refund)
- [x] Demo site with explainer
- [x] Deploy contract v1 to BSC Testnet — `0x4fb0e1096d11b924aba6cf15f43d95ea1b44639d` (chain 97, block 148714339)
- [x] Deploy contract v2 (commit-reveal anti-front-run, zero-recipient revert, refund-delay bounds, on-chain claim deadline) to BSC Testnet — `0xc4863a688ca56028b2c0287f91504cf3a82ff5b5` (chain 97, block 149090552, tx `0x0f08edd1a245882203fac03512f78779911fc5bdc5415bace5720268aeb3105b`, code verified on two RPCs); frontend wired to v2
- [x] Wallet deposit/claim/refund flow in the demo UI (16 Dec 2026): connect browser wallet, chain-97 switch/add guard, deposit fixed denomination, claim to a chosen address, refund after expiry; verified with mock-provider tests and a headless UI flow — no real transaction sent by the builders
- [x] Deploy demo site publicly — https://hushlink.pages.dev
- [ ] Video pitch (scripted screen recording, no live speaking needed)
- [ ] X post introducing HushLink
- [ ] Submit on HackQuest (repo + demo + X post + video) before 15 Jan 2027 23:59 UTC
