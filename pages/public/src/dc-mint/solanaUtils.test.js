import test from "node:test";
import assert from "node:assert/strict";
import { failureReason } from "./solanaUtils.js";

// Logs of a real failed IoT onboard: the payer's DC account held less than the fee.
const NESTED_BURN_FAILURE = [
  "Program ComputeBudget111111111111111111111111111111 invoke [1]",
  "Program ComputeBudget111111111111111111111111111111 success",
  "Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8 invoke [1]",
  "Program log: Instruction: OnboardIotHotspotV0",
  "Program credMBJhYFzfn7NxBMdU4aUqFggAjgztaCcv2Fo6fPT invoke [2]",
  "Program log: Instruction: BurnWithoutTrackingV0",
  "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA invoke [3]",
  "Program log: Error: insufficient funds",
  "Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA failed: custom program error: 0x1",
  "Program credMBJhYFzfn7NxBMdU4aUqFggAjgztaCcv2Fo6fPT failed: custom program error: 0x1",
  "Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8 consumed 133993 of 299700 compute units",
  "Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8 failed: custom program error: 0x1",
];

test("a nested failure is named by the program that hit it, then the outermost program", () => {
  assert.equal(
    failureReason(NESTED_BURN_FAILURE),
    "insufficient funds (Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8 failed: custom program error: 0x1)",
  );
});

test("an Anchor error keeps its code and message", () => {
  const anchor = "Program log: AnchorError caused by account: maker. Error Code: ConstraintHasOne. Error Number: 2001. Error Message: A has one constraint was violated.";
  assert.equal(
    failureReason([
      "Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8 invoke [1]",
      anchor,
      "Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8 failed: custom program error: 0x7d1",
    ]),
    `${anchor.replace("Program log: ", "")} (Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8 failed: custom program error: 0x7d1)`,
  );
});

test("a System Program failure is named too, though it isn't logged as an Error", () => {
  // Both of these end in the same code as a Data Credit shortfall (0x1) or as nothing
  // telling (0x0); only the System Program's own line says what happened.
  const HEM = "Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8";
  assert.equal(
    failureReason([
      `${HEM} invoke [1]`,
      "Program log: Instruction: OnboardIotHotspotV0",
      "Program 11111111111111111111111111111111 invoke [2]",
      "Allocate: account Address { address: 2oF48Z, base: None } already in use",
      "Program 11111111111111111111111111111111 failed: custom program error: 0x0",
      `${HEM} failed: custom program error: 0x0`,
    ]),
    `Allocate: account Address { address: 2oF48Z, base: None } already in use (${HEM} failed: custom program error: 0x0)`,
  );
  assert.equal(
    failureReason([
      `${HEM} invoke [1]`,
      "Program 11111111111111111111111111111111 invoke [2]",
      "Transfer: insufficient lamports 5000, need 1461600",
      "Program 11111111111111111111111111111111 failed: custom program error: 0x1",
      `${HEM} failed: custom program error: 0x1`,
    ]),
    `Transfer: insufficient lamports 5000, need 1461600 (${HEM} failed: custom program error: 0x1)`,
  );
});

test("what an earlier, successful call logged is not taken for the cause", () => {
  const HEM = "Program hemjuPXBpNvggtaUnN1MwT3wrdhttKEfosTcc2P9Pg8";
  assert.equal(
    failureReason([
      `${HEM} invoke [1]`,
      "Program cmtDvXumGCrqC1Age74AVPhSRVXJMd8PJS91L8KbNCK invoke [2]",
      "Program log: Verified the leaf",
      "Program cmtDvXumGCrqC1Age74AVPhSRVXJMd8PJS91L8KbNCK success",
      `${HEM} consumed 1000 of 300000 compute units`,
      `${HEM} failed: custom program error: 0x1771`,
    ]),
    `${HEM} failed: custom program error: 0x1771`,
  );
});

test("with one failing call that says nothing, its failed line stands", () => {
  assert.equal(
    failureReason(["Program X invoke [1]", "Program X failed: custom program error: 0x7"]),
    "Program X failed: custom program error: 0x7",
  );
});

test("logs with no failed call fall back to anything that reads like an error", () => {
  assert.equal(failureReason(["Program X invoke [1]", "Transaction simulation failed: Blockhash not found"]), "Transaction simulation failed: Blockhash not found");
});

test("no failing line at all yields undefined, so the caller falls back to the raw error", () => {
  assert.equal(failureReason([]), undefined);
  assert.equal(failureReason(["Program X invoke [1]", "Program X success"]), undefined);
});
