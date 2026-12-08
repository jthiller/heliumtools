import test from "node:test";
import assert from "node:assert/strict";
import { decodeAddGateway } from "./addGateway.js";
import { ADD_GATEWAY } from "../test/fixtures.js";

for (const [name, fx] of Object.entries(ADD_GATEWAY)) {
  test(`${name}: the Hotspot, owner and signature are read out`, () => {
    const decoded = decodeAddGateway(fx.base64);
    assert.equal(decoded.gateway, fx.gateway);
    assert.equal(decoded.owner, fx.owner);
    assert.equal(decoded.gatewaySignature.toString("hex"), fx.signatureHex);
  });

  test(`${name}: the unsigned message is the bytes the onboarding server sends the verifier`, () => {
    assert.equal(decodeAddGateway(fx.base64).unsignedMsg.toString("hex"), fx.unsignedMsgHex);
  });
}

// Minimal protobuf writers, to build messages the reference library wouldn't.
const varint = (n) => (n < 0x80 ? [n] : [(n & 0x7f) | 0x80, ...varint(n >>> 7)]);
const bytesField = (number, buf) => Buffer.concat([Buffer.from([(number << 3) | 2, ...varint(buf.length)]), buf]);
const envelope = (inner) => bytesField(1, inner).toString("base64");
const address = (keyType, seed) => Buffer.concat([Buffer.from([keyType]), Buffer.alloc(32, seed)]);

test("an owner key that isn't ed25519 has no Solana address", () => {
  const inner = Buffer.concat([
    bytesField(1, address(0, 1)), // ecc_compact owner
    bytesField(2, address(0, 2)),
    bytesField(4, Buffer.alloc(64, 3)),
  ]);
  assert.equal(decodeAddGateway(envelope(inner)).owner, null);
});

test("a transaction the Hotspot hasn't signed is refused", () => {
  const inner = Buffer.concat([bytesField(1, address(1, 1)), bytesField(2, address(0, 2))]);
  assert.throws(() => decodeAddGateway(envelope(inner)), /isn't signed by the Hotspot/);
});

test("bytes that aren't an add gateway transaction are refused", () => {
  assert.throws(() => decodeAddGateway(""), /not an add gateway transaction/);
  assert.throws(() => decodeAddGateway(Buffer.from("init").toString("base64")));
  // A field whose declared length runs past the end.
  assert.throws(() => decodeAddGateway(Buffer.from([0x0a, 0x7f, 0x01]).toString("base64")), /runs past/);
  // The envelope's other transaction types use other field numbers.
  assert.throws(() => decodeAddGateway(Buffer.from([0x12, 0x01, 0x00]).toString("base64")), /not an add gateway transaction/);
});
