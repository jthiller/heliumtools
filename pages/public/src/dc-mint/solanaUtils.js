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

// Log lines the runtime writes around every program call, as opposed to what a
// program says for itself.
const INVOKE = /^Program \S+ invoke \[\d+\]$/;
const SUCCESS = /^Program \S+ success$/;
const FAILED = /^Program \S+ failed: /;
const BOOKKEEPING = /^Program \S+ consumed \d+ of \d+ compute units$|^Program log: Instruction: |^Program (return|data): /;

/**
 * Why a transaction failed, from its logs. A failure inside a nested call is
 * logged once by the program that hit it and then once per caller, each as a
 * bare "Program <id> failed: custom program error: 0x1". The last of those
 * names only the outermost program, and the code alone can't tell a Data
 * Credit shortfall from a SOL one (both are 0x1). So this finds the innermost
 * call that failed and leads with the last thing it logged itself, whatever
 * its format: "insufficient funds", an AnchorError, the System Program's
 * "Transfer: insufficient lamports 5, need 10".
 *
 * Returns undefined when the logs name no failure at all.
 */
export function failureReason(logs) {
  // Walk the call stack the logs describe, keeping what each open call has
  // said, up to the first "failed" line: that call is the innermost failure.
  const said = [];
  let cause;
  let outermost;
  for (const line of logs) {
    if (INVOKE.test(line)) said.push(undefined);
    else if (SUCCESS.test(line)) said.pop();
    else if (FAILED.test(line)) {
      if (!outermost) cause = said[said.length - 1];
      outermost = line;
      said.pop();
    } else if (said.length && !BOOKKEEPING.test(line)) said[said.length - 1] = line;
  }

  if (!outermost) {
    // No call failed in the usual shape; fall back to anything that reads like an error.
    for (let i = logs.length - 1; i >= 0; i--) {
      if (/error|fail/i.test(logs[i])) return logs[i];
    }
    return undefined;
  }
  if (!cause) return outermost;
  return `${cause.replace(/^Program log: (Error: )?/, "")} (${outermost})`;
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
 *
 * `preflight: true` has a wallet-signed transaction simulated before it is
 * sent, so one that would fail is refused before it costs a fee; the refusal
 * is reported the way an on-chain failure is.
 */
export async function signAndBroadcast(txn, walletPubkey, sendTransaction, connection, { preflight = false } = {}) {
  const msg = txn.message;
  const staticKeys = msg.staticAccountKeys || msg.accountKeys || [];
  const numSigners = msg.header?.numRequiredSignatures ?? txn.signatures.length;
  const signerKeys = staticKeys.slice(0, numSigners);
  const walletStr = walletPubkey.toBase58();
  const walletIsSigner = signerKeys.some((k) => k.toBase58() === walletStr);

  let sig;
  if (walletIsSigner) {
    // Wallet must sign — use the wallet adapter
    try {
      sig = await sendTransaction(txn, connection, { skipPreflight: !preflight });
    } catch (err) {
      // A failed simulation carries the logs; wallet adapters wrap the original error.
      const logs = err?.logs ?? err?.error?.logs;
      const reason = Array.isArray(logs) ? failureReason(logs) : undefined;
      if (reason) throw new Error(`Transaction would fail: ${reason}`, { cause: err });
      throw err;
    }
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
