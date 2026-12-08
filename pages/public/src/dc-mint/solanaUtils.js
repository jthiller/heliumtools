const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A blockhash expires after ~60-90 s, so a send that hasn't landed by then won't.
const CONFIRM_TIMEOUT_MS = 90_000;
const CONFIRM_POLL_MS = 1_000;

/**
 * Wait for a signature to reach "confirmed" by polling getSignatureStatuses.
 * Resolves with its status (whose `err` is set if the transaction failed);
 * throws if it isn't confirmed in time.
 *
 * Polling instead of `connection.confirmTransaction`, which subscribes over a
 * WebSocket: the browser's Connection points at the Worker's HTTP-only RPC relay.
 */
async function waitForConfirmation(connection, signature) {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  let delay = 500;
  for (;;) {
    // One failed poll (a dropped request, a 502) shouldn't abandon a sent
    // transaction: keep polling until the deadline.
    const status = await connection
      .getSignatureStatuses([signature])
      .then(({ value }) => value?.[0] ?? null, () => null);
    if (status && (status.err || status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
      return status;
    }
    if (Date.now() + delay > deadline) {
      throw new Error(
        `Transaction ${signature} was not confirmed within ${CONFIRM_TIMEOUT_MS / 1000} seconds. It may still land; check your wallet's activity before trying again.`,
      );
    }
    await sleep(delay);
    delay = CONFIRM_POLL_MS;
  }
}

/**
 * The most telling line of a failed transaction's logs. A failure inside a
 * nested call is logged once by the program that hit it ("Program log: Error:
 * insufficient funds", or an AnchorError) and then once per caller as a bare
 * "Program <id> failed: custom program error: 0x1". The last of those names
 * only the outermost program, so the program's own message goes first when
 * there is one.
 */
export function failureReason(logs) {
  let outer;
  for (let i = logs.length - 1; i >= 0; i--) {
    if (/error|fail/i.test(logs[i])) { outer = logs[i]; break; }
  }
  const own = logs.find((l) => /^Program log: (Error|AnchorError)\b/.test(l));
  if (!own || own === outer) return outer;
  return `${own.replace(/^Program log: (Error: )?/, "")} (${outer})`;
}

/**
 * Confirm a transaction landed on-chain and verify it succeeded.
 * Throws with a descriptive error if the transaction failed.
 */
export async function confirmAndVerify(connection, signature) {
  await waitForConfirmation(connection, signature);

  // Verify success, and find the failing log line if it didn't succeed.
  // getTransaction may lag behind the signature status on some RPC nodes, so
  // retry a few times with backoff since the index can trail behind confirmation.
  let tx = null;
  let lastErr;

  for (let i = 0; i < 5; i++) {
    try {
      tx = await connection.getTransaction(signature, {
        maxSupportedTransactionVersion: 0,
        commitment: "confirmed",
      });
    } catch (err) {
      lastErr = err;
    }
    if (tx) break;
    await sleep(400 * (i + 1));
  }

  if (!tx) {
    const suffix = lastErr ? ` Last error: ${lastErr}` : "";
    throw new Error(`Transaction confirmed but could not be verified after 5 attempts.${suffix}`);
  }

  if (tx.meta?.err) {
    const reason = failureReason(tx.meta.logMessages || []);
    throw new Error(`Transaction failed on-chain: ${reason || JSON.stringify(tx.meta.err)}`);
  }
}

/**
 * Sign + broadcast a (legacy or v0) transaction, then confirm it. If the
 * connected wallet is among the required signers it signs via the wallet
 * adapter; otherwise the transaction is already fully signed (e.g. maker-paid)
 * and is broadcast raw. Returns the signature once confirmed.
 */
export async function signAndBroadcast(txn, walletPubkey, sendTransaction, connection) {
  const msg = txn.message;
  const staticKeys = msg.staticAccountKeys || msg.accountKeys || [];
  const numSigners = msg.header?.numRequiredSignatures ?? txn.signatures.length;
  const signerKeys = staticKeys.slice(0, numSigners);
  const walletStr = walletPubkey.toBase58();
  const walletIsSigner = signerKeys.some((k) => k.toBase58() === walletStr);

  let sig;
  if (walletIsSigner) {
    // Wallet must sign — use the wallet adapter
    sig = await sendTransaction(txn, connection, { skipPreflight: true });
  } else {
    // Transaction is already fully signed (e.g., maker-paid) — broadcast directly
    sig = await connection.sendRawTransaction(txn.serialize(), { skipPreflight: true });
  }
  await confirmAndVerify(connection, sig);
  return sig;
}

/** Strip everything except digits (for DC/integer amounts). */
export const cleanInt = (v) => v.replace(/[^\d]/g, "");

/**
 * Normalize a decimal number string from any locale format.
 * Handles: "1,000.5" (EN), "1.000,5" (DE/FR), "1 000,5" (FR), "1000.5", "1000,5"
 * Returns digits + at most one decimal point.
 */
export const cleanDecimal = (v) => {
  let s = v.replace(/[^\d.,]/g, "");
  const commaCount = (s.match(/,/g) || []).length;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");

  if (commaCount === 1 && lastComma > lastDot) {
    // Single comma after dots (or no dots).
    // Disambiguate: if exactly 3 digits follow the comma, treat as EN thousands ("1,000")
    // Otherwise it's a European decimal ("0,5" or "1.000,5")
    const afterComma = s.slice(lastComma + 1);
    if (/^\d{3}$/.test(afterComma)) {
      s = s.replace(/,/g, "");
    } else {
      s = s.replace(/\./g, "").replace(",", ".");
    }
  } else {
    // Multiple commas = EN thousands, strip them
    s = s.replace(/,/g, "");
  }

  // Detect dots used as thousands separators: multiple dots, or groups of exactly 3 digits
  const dotParts = s.split(".");
  if (dotParts.length > 2 && dotParts.slice(1).every((p) => p.length === 3)) {
    // All dot-separated groups are 3 digits — these are thousands separators, not decimals
    return dotParts.join("");
  }

  // Collapse to at most one decimal point
  return dotParts.length <= 1 ? s : dotParts[0] + "." + dotParts.slice(1).join("");
};
