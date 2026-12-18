import { createPaymentLink, openPaymentLink, fromBase64Url, commitmentFor } from "./crypto.mjs";
import { explorerView, buildReceipt, receiptText, checkOnChain, amountMatchesLink } from "../src/explorer.mjs";
import {
  connectWallet, sendDeposit, sendClaim, sendRefund, refundDelayForExpiry,
  shortAddress, friendlyWalletError,
} from "../src/wallet.mjs";
import {
  createEphemeralIdentity, restoreIdentity, checkPayAddress,
  seedToHex, SETTLEMENT_LABEL,
} from "../src/anoma.mjs";
const $ = (id) => document.getElementById(id);

// Clipboard can fail (permissions, non-secure context). Never fail silently:
// fall back to selecting the text so the user can copy manually.
async function copyText(text, sourceEl) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (sourceEl) { sourceEl.focus(); sourceEl.select?.(); }
    alert("Copy failed — the text is selected, copy it manually.");
    return false;
  }
}

// --- AnomaPay identity (real SDK keyring + Pay Address, Path B) ---
// The seed lives only in this variable (browser memory). It is never sent
// anywhere and never logged. Closing the tab destroys an unsaved identity.
let identitySeedHex = null;

function showIdentity(payAddress) {
  $("payAddress").value = payAddress;
  $("identity").hidden = false;
}

$("makeIdentity").onclick = () => {
  try {
    const { payAddress, seed } = createEphemeralIdentity();
    identitySeedHex = seedToHex(seed);
    showIdentity(payAddress);
  } catch (e) { alert(e.message); }
};

$("restoreIdentity").onclick = () => {
  try {
    const { payAddress, seed } = restoreIdentity($("seedInput").value);
    identitySeedHex = seedToHex(seed);
    $("seedInput").value = "";
    showIdentity(payAddress);
  } catch (e) { alert(e.message); }
};

$("copyPayAddress").onclick = () => copyText($("payAddress").value, $("payAddress"));

$("copySeed").onclick = () => {
  if (!identitySeedHex) return;
  if (confirm("Copy your recovery seed? Anyone with it controls this identity. Store it somewhere private.")) {
    copyText(identitySeedHex, null);
  }
};

$("checkPayAddress").onclick = () => {
  const result = checkPayAddress($("payAddressInput").value);
  $("payAddressCheck").textContent = result.valid
    ? `Valid AnomaPay Pay Address (SDK check passed). Public keys inside: ` +
      Object.entries(result.keyLengths).map(([k, v]) => `${k} ${v}B`).join(", ") + "."
    : "Not a valid AnomaPay Pay Address.";
  $("payAddressCheck").hidden = false;
};

$("settlementLabel").textContent = SETTLEMENT_LABEL;

// --- Browser wallet (BSC Testnet only, user signs, no keys here) ---
let walletAddress = null;

function setWalletStatus(text) { $("walletStatus").textContent = text; }

async function ensureConnected() {
  if (walletAddress && window.ethereum?.request) {
    // Revalidate the cached address: accounts/chain may have changed
    // without an event reaching us. Stale cache must not sign as someone else.
    try {
      const [accounts, chainId] = await Promise.all([
        window.ethereum.request({ method: "eth_accounts" }),
        window.ethereum.request({ method: "eth_chainId" }),
      ]);
      if (accounts?.[0]?.toLowerCase() === walletAddress.toLowerCase()
          && String(chainId).toLowerCase() === "0x61") return walletAddress;
    } catch { /* fall through to a fresh connect */ }
    walletAddress = null;
  }
  const { address } = await connectWallet(window.ethereum);
  walletAddress = address;
  setWalletStatus(`Connected: ${shortAddress(address)} on BSC Testnet (chain 97). tBNB is test money with no real value.`);
  return address;
}

$("connectWallet").onclick = async () => {
  try {
    walletAddress = null;
    await ensureConnected();
  } catch (e) { setWalletStatus(friendlyWalletError(e)); }
};

if (window.ethereum?.on) {
  window.ethereum.on("accountsChanged", (accounts) => {
    walletAddress = accounts?.[0] ?? null;
    setWalletStatus(walletAddress
      ? `Connected: ${shortAddress(walletAddress)} on BSC Testnet (chain 97).`
      : "Not connected.");
  });
  window.ethereum.on("chainChanged", (chainId) => {
    if (String(chainId).toLowerCase() !== "0x61") {
      setWalletStatus("Wallet switched away from BSC Testnet (chain 97). Deposit and claim are blocked until you switch back.");
    }
  });
}

function showTx(el, label, result) {
  el.hidden = false;
  el.textContent = `${label} confirmed on BSC Testnet. `;
  const a = document.createElement("a");
  a.href = result.explorerUrl;
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = `View transaction ${result.hash.slice(0, 10)}… on the testnet explorer`;
  el.appendChild(a);
}

// --- Private payment link (BSC Testnet escrow demo) ---
// Only public-safe facts about the last created link are kept here:
// commitment, denomination, expiry, status. Never recipient/memo/secret.
let lastPayment = null;

// Persist ONLY public-safe sender state across refresh (commitment,
// denomination, expiry, status). The link/secret/recipient/memo are never
// stored — after refresh the sender can still deposit/refund/check, but
// must keep the link itself somewhere safe.
const SESSION_KEY = "hushlink.lastPayment.v1";
function saveSession() {
  try {
    if (lastPayment) sessionStorage.setItem(SESSION_KEY, JSON.stringify(lastPayment));
  } catch { /* storage unavailable: session simply will not persist */ }
}
function restoreSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!/^0x[0-9a-fA-F]{64}$/.test(saved?.commitment ?? "")) return;
    lastPayment = saved;
    renderRows($("explorerPrivate"), explorerView(lastPayment).private);
    $("explorerCard").hidden = false;
    $("receiptCard").hidden = false;
    refreshExplorer();
    const el = $("depositStatus");
    el.hidden = false;
    el.textContent = "Restored your last payment after refresh (public details only — the link itself was not stored).";
  } catch { /* corrupted/blocked storage: start clean */ }
}

function renderRows(table, rows) {
  // Built with textContent only: link data is attacker-controlled JSON and
  // must never be parsed as HTML.
  table.replaceChildren(...rows.map((r) => {
    const tr = document.createElement("tr");
    const left = document.createElement("td");
    const strong = document.createElement("strong");
    strong.textContent = r.label;
    const small = document.createElement("small");
    small.textContent = r.note;
    left.append(strong, document.createElement("br"), small);
    const right = document.createElement("td");
    right.textContent = r.value;
    tr.append(left, right);
    return tr;
  }));
}

function currentReceipt() {
  return buildReceipt(lastPayment, {
    status: $("rcStatus").checked,
    denomination: $("rcDenomination").checked,
    expiry: $("rcExpiry").checked,
    commitment: $("rcCommitment").checked,
    contract: $("rcContract").checked,
    chain: $("rcChain").checked,
  });
}

function renderReceipt() {
  if (lastPayment) $("receiptView").textContent = receiptText(currentReceipt());
}

function refreshExplorer() {
  if (!lastPayment) return;
  saveSession();
  renderRows($("explorerPublic"), explorerView(lastPayment).public);
  $("refund").hidden = lastPayment.status !== "refundable";
  $("deposit").disabled = lastPayment.status !== "created";
  renderReceipt();
}

$("create").onclick = async () => {
  try {
    const expiryMs = $("expiry").value ? Number($("expiry").value) : null;
    const expiresAt = expiryMs ? Date.now() + expiryMs : null;
    const denomination = Number($("amount").value);
    const { fragment, commitment } = await createPaymentLink({
      recipient: $("recipient").value.trim(),
      amount: denomination,
      memo: $("memo").value.trim(),
      expiresAt,
    });
    $("link").value = `${location.origin}${location.pathname}#${fragment}`;
    $("created").hidden = false;
    lastPayment = {
      commitment, denomination, expiresAt, status: "created",
      // Refund opens 1h after link expiry (grace vs claim front-running);
      // with no expiry, after 7 days.
      refundDelaySec: refundDelayForExpiry(expiryMs),
      refundAfter: expiresAt ? expiresAt + 3600_000 : Date.now() + 604800_000,
    };
    renderRows($("explorerPrivate"), explorerView(lastPayment).private);
    $("explorerCard").hidden = false;
    $("receiptCard").hidden = false;
    $("chainStatus").hidden = true;
    $("depositStatus").hidden = true;
    refreshExplorer();
  } catch (e) { alert(e.message); }
};

$("copy").onclick = () => copyText($("link").value, $("link"));

$("checkChain").onclick = async () => {
  if (!lastPayment) return;
  $("chainStatus").hidden = false;
  $("chainStatus").textContent = "Checking BSC Testnet (read-only)…";
  try {
    const { status, source, deposit } = await checkOnChain(lastPayment.commitment);
    if (status !== "not-found") {
      lastPayment.status = status;
      if (deposit?.refundAfter) lastPayment.refundAfter = deposit.refundAfter * 1000;
    }
    refreshExplorer();
    $("chainStatus").textContent =
      `On-chain status: ${status}. Source: read-only eth_call deposits(commitment) ` +
      `to the escrow contract via ${source}. No wallet or transaction was used.`;
  } catch (e) {
    $("chainStatus").textContent = `On-chain check failed: ${e.message}`;
  }
};

$("deposit").onclick = async () => {
  if (!lastPayment) return;
  const el = $("depositStatus");
  el.hidden = false;
  el.textContent = "Connecting wallet and preparing deposit…";
  $("deposit").disabled = true;
  try {
    const from = await ensureConnected();
    el.textContent = `Confirm the ${lastPayment.denomination} tBNB deposit in your wallet. Waiting for the receipt…`;
    const result = await sendDeposit(window.ethereum, {
      from,
      commitment: lastPayment.commitment,
      denomination: lastPayment.denomination,
      refundDelaySec: lastPayment.refundDelaySec,
      status: lastPayment.status,
    });
    lastPayment.status = result.status;
    // Contract sets refundAfter = deposit time + delay, so recompute here
    // instead of trusting the link-creation estimate.
    lastPayment.refundAfter = Date.now() + lastPayment.refundDelaySec * 1000;
    refreshExplorer();
    showTx(el, "Deposit", result);
  } catch (e) {
    el.textContent = friendlyWalletError(e);
    refreshExplorer();
  }
};

$("refund").onclick = async () => {
  if (!lastPayment) return;
  const el = $("depositStatus");
  el.hidden = false;
  el.textContent = "Confirm the refund in your wallet. Waiting for the receipt…";
  try {
    const from = await ensureConnected();
    const result = await sendRefund(window.ethereum, {
      from, commitment: lastPayment.commitment, status: lastPayment.status,
    });
    lastPayment.status = result.status;
    refreshExplorer();
    showTx(el, "Refund", result);
  } catch (e) { el.textContent = friendlyWalletError(e); }
};

for (const id of ["rcStatus", "rcDenomination", "rcExpiry", "rcCommitment", "rcContract", "rcChain"]) {
  $(id).onchange = renderReceipt;
}

$("copyReceipt").onclick = () => {
  if (lastPayment) copyText(receiptText(currentReceipt()), $("receiptView"));
};

$("downloadReceipt").onclick = () => {
  if (!lastPayment) return;
  const blob = new Blob([JSON.stringify(currentReceipt(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "hushlink-receipt.json";
  a.click();
  URL.revokeObjectURL(a.href);
};

// Opened link details stay in tab memory only, for the claim below.
let openedPayment = null;


// Recipient can recheck without re-pasting the link (e.g. opened it before
// the sender deposited).
async function refreshClaimStatus() {
  if (!openedPayment) return;
  const { data, commitment } = openedPayment;
  $("claimChainStatus").textContent = "Checking deposit status on BSC Testnet (read-only)…";
  try {
    const { status, deposit } = await checkOnChain(commitment);
    openedPayment.status = status === "not-found" ? "created" : status;
    if (deposit?.refundAfter) openedPayment.refundAfter = deposit.refundAfter * 1000;
    const mismatch = status !== "not-found" && !amountMatchesLink(deposit, data.amount);
    $("claimChainStatus").textContent = status === "not-found"
      ? "On-chain status: not deposited yet. The sender must deposit before this link can be claimed. Use Recheck after they deposit."
      : mismatch
        ? `Warning: this link promises ${data.amount} ${data.token}, but the deposit on-chain is a different fixed size. Do not trust the promised amount — claiming pays only what was actually deposited.`
        : `On-chain status: ${status}. Deposit matches the amount in this link.`;
    // v2: reveal is impossible at/after refundAfter, so claim is only
    // offered while deposited; after that only refund remains.
    $("claim").disabled = status !== "deposited";
    $("refundClaim").hidden = status !== "refundable";
  } catch (e) {
    $("claimChainStatus").textContent = `Deposit status check failed: ${e.message}`;
  }
}

$("recheckClaim").onclick = refreshClaimStatus;

async function show(fragment) {
  try {
    const data = await openPaymentLink(fragment);
    const secretBytes = fromBase64Url(data.claimSecret);
    const commitment = await commitmentFor(secretBytes);
    openedPayment = { data, secretBytes, commitment, status: "created" };
    $("opened").textContent =
      `Recipient: ${data.recipient}\nAmount: ${data.amount} ${data.token}\nMemo: ${data.memo || "-"}\n\n` +
      `These details were decrypted locally. The server never saw them.`;
    $("opened").hidden = false;
    $("claimRecipient").value = data.recipient;
    $("claimBox").hidden = false;
    $("claimStatus").hidden = true;
    await refreshClaimStatus();
  } catch { alert("This link is invalid, tampered, or expired."); }
}

$("claim").onclick = async () => {
  if (!openedPayment) return;
  const el = $("claimStatus");
  el.hidden = false;
  // v2 claim is two transactions with a 120s wait between them, and the
  // recipient is locked into the commit hash — warn before step 1 if the
  // deadline is too close for commit + wait + reveal to land in time.
  if (openedPayment.refundAfter && Date.now() + 150_000 > openedPayment.refundAfter) {
    el.textContent = "Too close to the claim deadline: claiming needs a commit transaction, a 120-second wait, then reveal — all before refundAfter. It may no longer fit; after the deadline only the sender can refund.";
    return;
  }
  $("claim").disabled = true;
  $("claimRecipient").disabled = true; // recipient is bound by the commit
  try {
    const from = await ensureConnected();
    el.textContent = "Step 1 of 2: confirm the commit in your wallet. It only sends a hash — secret and recipient stay hidden.";
    const result = await sendClaim(window.ethereum, {
      from,
      claimSecret: openedPayment.secretBytes,
      recipient: $("claimRecipient").value.trim(),
      status: openedPayment.status,
    }, {
      onStep: (step, info) => {
        if (step === "waiting") {
          el.textContent = `Step 1 confirmed. Waiting ${info.secondsLeft}s before reveal (anti-front-run delay). Keep this tab open — step 2 needs your signature.`;
        } else if (step === "reveal-sent") {
          el.textContent = "Step 2 of 2: confirm the reveal in your wallet. Waiting for the receipt…";
        }
      },
    });
    openedPayment.status = result.status;
    $("claimChainStatus").textContent = "On-chain status: claimed.";
    $("refundClaim").hidden = true;
    showTx(el, "Claim (reveal)", result);
  } catch (e) {
    el.textContent = friendlyWalletError(e);
    $("claim").disabled = false;
    $("claimRecipient").disabled = false;
  }
};

$("refundClaim").onclick = async () => {
  if (!openedPayment) return;
  const el = $("claimStatus");
  el.hidden = false;
  el.textContent = "Confirm the refund in your wallet. Waiting for the receipt…";
  try {
    const from = await ensureConnected();
    const result = await sendRefund(window.ethereum, {
      from, commitment: openedPayment.commitment, status: openedPayment.status,
    });
    openedPayment.status = result.status;
    $("claim").disabled = true;
    $("refundClaim").hidden = true;
    $("claimChainStatus").textContent = "On-chain status: refunded.";
    showTx(el, "Refund", result);
  } catch (e) { el.textContent = friendlyWalletError(e); }
};

$("open").onclick = () => {
  const v = $("paste").value.trim();
  show(v.includes("#") ? v.split("#")[1] : v);
};

restoreSession();

if (location.hash.length > 1) {
  const fragment = location.hash.slice(1);
  // Clear the secret from the URL bar and history once read into memory.
  history.replaceState(null, "", location.pathname + location.search);
  show(fragment);
}
