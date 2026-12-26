import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { heliumWalletKey, addGatewayNamesOwner } from "./helium-solana.js";

const wallet = new PublicKey(Buffer.alloc(32, 7));
const other = new PublicKey(Buffer.alloc(32, 9));
const walletHex = "07".repeat(32);
// Field 2 of an add-gateway message: a 33-byte gateway key.
const gatewayField = `1221${"00"}${"ab".repeat(32)}`;

test("a wallet's Helium key is the ed25519 MainNet tag byte, then the key", () => {
  const key = heliumWalletKey(wallet);
  assert.equal(key.length, 33);
  assert.equal(key.toString("hex"), `01${walletHex}`);
});

test("a message that opens with the wallet's Helium key names it as owner", () => {
  const msg = `0a2101${walletHex}${gatewayField}`;
  assert.equal(addGatewayNamesOwner(msg, wallet), true);
  assert.equal(addGatewayNamesOwner(msg.toUpperCase(), wallet), true);
});

test("a message for another wallet, or with no owner, does not", () => {
  assert.equal(addGatewayNamesOwner(`0a2101${walletHex}${gatewayField}`, other), false);
  assert.equal(addGatewayNamesOwner(gatewayField, wallet), false);
});

test("the wallet as 32 raw bytes, with no tag byte, is not its Helium key", () => {
  assert.equal(addGatewayNamesOwner(`0a20${walletHex}${gatewayField}`, wallet), false);
});

test("a missing message names no owner", () => {
  assert.equal(addGatewayNamesOwner(undefined, wallet), false);
});
