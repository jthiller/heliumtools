import test from "node:test";
import assert from "node:assert/strict";
import { handleIssue } from "./issue.js";
import { ADD_GATEWAY, env, key } from "../../iot-onboard/test/fixtures.js";

const FX = ADD_GATEWAY.withFees;

const issue = (body) =>
  handleIssue(new Request("https://api.heliumtools.org/mobile-onboard/issue", { method: "POST", body: JSON.stringify(body) }), env);

const body = (over = {}) => ({
  owner: FX.owner, gateway: FX.gateway, unsigned_msg: FX.unsignedMsgHex, gateway_signature: FX.signatureHex, ...over,
});

test("a message owned by another wallet is refused before any network call", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("no network call expected"));
  const res = await issue(body({ owner: key(9).toBase58() }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /owner does not match/);
});

test("a message with no owner field is refused", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("no network call expected"));
  // Drop the 35-byte owner field (0a 21 + 33 bytes) from the front.
  const res = await issue(body({ unsigned_msg: FX.unsignedMsgHex.slice(70) }));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /owner does not match/);
});
