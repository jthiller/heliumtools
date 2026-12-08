/**
 * Decoder for the signed AddGatewayV1 a Hotspot returns over Bluetooth.
 *
 * The Hotspot answers the ADD_GATEWAY write with a base64 `blockchain_txn`
 * envelope whose field 1 is a `blockchain_txn_add_gateway_v1`:
 *
 *   1 owner              bytes   Helium binary address (key-type byte + key)
 *   2 gateway            bytes   the Hotspot's own address
 *   3 owner_signature    bytes
 *   4 gateway_signature  bytes   the Hotspot's signature
 *   5 payer              bytes
 *   6 payer_signature    bytes
 *   7 staking_fee        uint64
 *   8 fee                uint64
 *
 * The Hotspot signs the message with its three signature fields left out. The
 * ECC verifier wants exactly those bytes, so they are rebuilt here by dropping
 * the signature fields from the wire bytes and keeping every other field as it
 * was sent. (The onboarding server gets the same bytes by re-encoding the
 * decoded fields; addGateway.test.js holds the two equal.)
 *
 * Hand-rolled because it is four field reads: no protobuf dependency in the
 * Worker for it.
 */
import { sha256 } from "js-sha256";
import bs58 from "bs58";

const OWNER = 1;
const GATEWAY = 2;
const GATEWAY_SIGNATURE = 4;
const SIGNATURE_FIELDS = new Set([3, 4, 6]);

/** Helium key-type nibble for ed25519, the only kind a Solana wallet can be. */
const KEY_TYPE_ED25519 = 1;

function readVarint(buf, pos) {
  let value = 0n;
  let shift = 0n;
  for (;;) {
    if (pos >= buf.length || shift > 63n) throw new Error("bad varint");
    const byte = buf[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) return [value, pos];
    shift += 7n;
  }
}

/** Each field of a protobuf message as { number, start, end, value? }. */
function readFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    let tag;
    [tag, pos] = readVarint(buf, pos);
    const number = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    let value;
    if (wireType === 0) {
      [, pos] = readVarint(buf, pos);
    } else if (wireType === 2) {
      let len;
      [len, pos] = readVarint(buf, pos);
      const end = pos + Number(len);
      if (end > buf.length) throw new Error("field runs past the message");
      value = buf.subarray(pos, end);
      pos = end;
    } else {
      // AddGatewayV1 has only varint and bytes fields.
      throw new Error(`unexpected wire type ${wireType}`);
    }
    fields.push({ number, start, end: pos, value });
  }
  return fields;
}

/** Helium's base58check form of a binary address: version 0, then a double-SHA256 checksum. */
function heliumB58(bin) {
  const payload = Buffer.concat([Buffer.from([0]), bin]);
  const checksum = Buffer.from(sha256.arrayBuffer(sha256.arrayBuffer(payload))).subarray(0, 4);
  return bs58.encode(Buffer.concat([payload, checksum]));
}

/**
 * @param {string} base64 the Hotspot's ADD_GATEWAY response
 * @returns {{ gateway: string, owner: string|null, unsignedMsg: Buffer, gatewaySignature: Buffer }}
 *   gateway: the Hotspot's Helium address (base58). owner: the Solana address
 *   the Hotspot signed for, or null when the owner key isn't ed25519.
 *   unsignedMsg / gatewaySignature: what the ECC verifier checks.
 * @throws when the bytes aren't a gateway-signed AddGatewayV1
 */
export function decodeAddGateway(base64) {
  const envelope = Buffer.from(base64, "base64");
  const inner = readFields(envelope).find((f) => f.number === 1)?.value;
  if (!inner) throw new Error("not an add gateway transaction");

  const fields = readFields(inner);
  const bytesOf = (number) => fields.find((f) => f.number === number)?.value;
  const ownerBin = bytesOf(OWNER);
  const gatewayBin = bytesOf(GATEWAY);
  const gatewaySignature = bytesOf(GATEWAY_SIGNATURE);
  if (!ownerBin?.length || !gatewayBin?.length) throw new Error("add gateway transaction has no owner or gateway");
  if (!gatewaySignature?.length) throw new Error("add gateway transaction isn't signed by the Hotspot");

  const unsignedMsg = Buffer.concat(
    fields.filter((f) => !SIGNATURE_FIELDS.has(f.number)).map((f) => inner.subarray(f.start, f.end)),
  );

  const ownerIsEd25519 = ownerBin.length === 33 && (ownerBin[0] & 0x0f) === KEY_TYPE_ED25519;
  return {
    gateway: heliumB58(gatewayBin),
    owner: ownerIsEd25519 ? bs58.encode(ownerBin.subarray(1)) : null,
    unsignedMsg,
    gatewaySignature: Buffer.from(gatewaySignature),
  };
}
