import { test } from "node:test";
import assert from "node:assert/strict";
import { ed25519 } from "@noble/curves/ed25519";
import { buildTokenFromPrivateKey, parseGatewayToken } from "./gatewayToken.js";

const wallet = new Uint8Array(32).fill(7);
const otherWallet = new Uint8Array(32).fill(9);

test("token carries the owner wallet and parses for that wallet", () => {
  const priv = ed25519.utils.randomPrivateKey();
  const built = buildTokenFromPrivateKey(priv, wallet);
  const ownerHex = `01${Buffer.from(wallet).toString("hex")}`;
  // Field 1 (owner) is written first: tag 0x0a, length 0x21.
  assert.ok(built.unsignedMsgHex.startsWith(`0a21${ownerHex}`));

  const parsed = parseGatewayToken(built.token, wallet);
  assert.equal(parsed.gatewayB58, built.gatewayB58);
  assert.equal(parsed.unsignedMsgHex, built.unsignedMsgHex);
  assert.equal(parsed.signatureHex, built.signatureHex);
});

test("parse refuses a token for another wallet", () => {
  const built = buildTokenFromPrivateKey(ed25519.utils.randomPrivateKey(), wallet);
  assert.throws(() => parseGatewayToken(built.token, otherWallet), /different wallet/);
});

test("build refuses a wallet key that is not 32 bytes", () => {
  assert.throws(
    () => buildTokenFromPrivateKey(ed25519.utils.randomPrivateKey(), new Uint8Array(31)),
    /32 bytes/,
  );
});
