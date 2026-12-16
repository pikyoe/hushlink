import { createPaymentLink, openPaymentLink } from "./crypto.mjs";
import { explorerView, buildReceipt, receiptText, checkOnChain } from "../src/explorer.mjs";
import {
  createEphemeralIdentity, restoreIdentity, checkPayAddress,
  seedToHex, SETTLEMENT_LABEL,
} from "../src/anoma.mjs";
const $ = (id) => document.getElementById(id);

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

$("copyPayAddress").onclick = () => navigator.clipboard.writeText($("payAddress").value);

$("copySeed").onclick = () => {
  if (!identitySeedHex) return;
  if (confirm("Copy your recovery seed? Anyone with it controls this identity. Store it somewhere private.")) {
    navigator.clipboard.writeText(identitySeedHex);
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

// --- Private payment link (BSC Testnet escrow demo) ---
// Only public-safe facts about the last created link are kept here:
// commitment, denomination, expiry, status. Never recipient/memo/secret.
let lastPayment = null;

function renderRows(table, rows) {
  table.innerHTML = rows.map((r) =>
    `<tr><td><strong>${r.label}</strong><br><small>${r.note}</small></td><td>${r.value}</td></tr>`,
  ).join("");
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
    lastPayment = { commitment, denomination, expiresAt, status: "created" };
    const view = explorerView(lastPayment);
    renderRows($("explorerPublic"), view.public);
    renderRows($("explorerPrivate"), view.private);
    $("explorerCard").hidden = false;
    $("receiptCard").hidden = false;
    $("chainStatus").hidden = true;
    renderReceipt();
  } catch (e) { alert(e.message); }
};

$("copy").onclick = () => navigator.clipboard.writeText($("link").value);

$("checkChain").onclick = async () => {
  if (!lastPayment) return;
  $("chainStatus").hidden = false;
  $("chainStatus").textContent = "Checking BSC Testnet (read-only)…";
  try {
    const { status, source } = await checkOnChain(lastPayment.commitment);
    lastPayment.status = status === "not-found" ? "created (not deposited yet)" : status;
    renderRows($("explorerPublic"), explorerView({ ...lastPayment, status: lastPayment.status }).public);
    renderReceipt();
    $("chainStatus").textContent =
      `On-chain status: ${status}. Source: read-only eth_call deposits(commitment) ` +
      `to the escrow contract via ${source}. No wallet or transaction was used.`;
  } catch (e) {
    $("chainStatus").textContent = `On-chain check failed: ${e.message}`;
  }
};

for (const id of ["rcStatus", "rcDenomination", "rcExpiry", "rcCommitment", "rcContract", "rcChain"]) {
  $(id).onchange = renderReceipt;
}

$("copyReceipt").onclick = () => {
  if (lastPayment) navigator.clipboard.writeText(receiptText(currentReceipt()));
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

async function show(fragment) {
  try {
    const data = await openPaymentLink(fragment);
    $("opened").textContent =
      `Recipient: ${data.recipient}\nAmount: ${data.amount} ${data.token}\nMemo: ${data.memo || "-"}\n\n` +
      `These details were decrypted locally. The server never saw them.`;
    $("opened").hidden = false;
  } catch { alert("This link is invalid, tampered, or expired."); }
}

$("open").onclick = () => {
  const v = $("paste").value.trim();
  show(v.includes("#") ? v.split("#")[1] : v);
};

if (location.hash.length > 1) show(location.hash.slice(1));
