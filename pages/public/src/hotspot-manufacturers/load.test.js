import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { concatRecords } from "./load.js";
import { decodeMakersMap } from "../lib/iotStatusApi.js";
import { makeBuild } from "./fixture.js";

// The client under load.js keeps an index for 30 s and a file for the session.
// Each test needs its own answers, so each gets a fresh client: load.js is
// imported again with that client put in place of the shared one.
let cases = 0;
async function freshLoader() {
  const id = ++cases;
  const client = await import(`../lib/iotStatusApi.js?load=${id}`);
  const mocked = mock.module("../lib/iotStatusApi.js", {
    namedExports: { fetchMakersMapFile: client.fetchMakersMapFile, fetchMakersMapIndex: client.fetchMakersMapIndex },
  });
  const loader = await import(`./load.js?load=${id}`);
  mocked.restore();
  return loader;
}

const originalFetch = globalThis.fetch;
const INDEX_URL = "https://api-iot.heliumtools.org/v1/iot/makers/map";
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const gone = () => json({ error: "Not found" }, 404);
let requests; // "index" or a build id, in order
let onIndexRead; // (nth read) -> Response
let onFileRead; // (build id, nth read of a file) -> Response
let load;

beforeEach(async () => {
  requests = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === INDEX_URL) {
      requests.push("index");
      return onIndexRead(requests.filter((r) => r === "index").length, init);
    }
    const id = url.match(/\/map\/([^/]+)\/active\.bin$/)?.[1];
    requests.push(id);
    return onFileRead(id, requests.filter((r) => r !== "index").length, init);
  };
  ({ loadMakersMap: load } = await freshLoader());
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const old = makeBuild({ buildId: "old" });
const next = makeBuild({ buildId: "next" });

test("reads the index, hands it over, then reads the dots", async () => {
  const seen = [];
  onIndexRead = () => json(old.index);
  onFileRead = () => new Response(old.bytes);
  const { index, records } = await load({ onIndex: (i) => seen.push([i.buildId, [...requests]]) });
  assert.deepEqual(seen, [["old", ["index"]]], "before any file was asked for");
  assert.deepEqual(requests, ["index", "old"]);
  assert.equal(index.buildId, "old");
  assert.deepEqual(records, decodeMakersMap(old.bytes));
});

test("a retired file sends it to the new build", async () => {
  const seen = [];
  onIndexRead = (n) => json(n === 1 ? old.index : next.index);
  onFileRead = (id) => (id === "old" ? gone() : new Response(next.bytes));
  const { index, records } = await load({ onIndex: (i) => seen.push(i.buildId) });
  assert.deepEqual(requests, ["index", "old", "index", "next"]);
  assert.deepEqual(seen, ["old", "next"]);
  assert.equal(index.buildId, "next");
  assert.equal(records.length, next.index.totals.located);
});

test("a missing file of the current build is a failure, after exactly two index reads", async () => {
  onIndexRead = () => json(old.index);
  onFileRead = gone;
  await assert.rejects(load(), { status: 404 });
  assert.deepEqual(requests, ["index", "old", "index"]);
});

test("a second retired file is not chased", async () => {
  onIndexRead = (n) => json(n === 1 ? old.index : next.index);
  onFileRead = gone;
  await assert.rejects(load(), { status: 404 });
  assert.deepEqual(requests, ["index", "old", "index", "next"]);
});

test("unpublished, at once or between the two reads", async () => {
  onIndexRead = gone;
  await assert.rejects(load(), { name: "MakersMapError", code: "unpublished" });
  ({ loadMakersMap: load } = await freshLoader());
  requests = [];
  onIndexRead = (n) => (n === 1 ? json(old.index) : gone());
  onFileRead = gone;
  await assert.rejects(load(), { name: "MakersMapError", code: "unpublished" });
});

test("a server error on the file is tried once more", async () => {
  onIndexRead = () => json(old.index);
  onFileRead = (id, n) => (n === 1 ? json({}, 500) : new Response(old.bytes));
  assert.equal((await load()).records.length, old.index.totals.located);
  assert.deepEqual(requests, ["index", "old", "old"]);
});

test("a file with another number of dots than its index says is refused", async () => {
  onIndexRead = () => json({ ...old.index, files: { active: [{ ...old.index.files.active[0], count: 7 }] } });
  onFileRead = () => new Response(old.bytes);
  await assert.rejects(load(), /does not match its index/);
});

test("cancelling rejects with AbortError and aborts the request", async () => {
  let fileSignal;
  onIndexRead = () => json(old.index);
  let started;
  const asked = new Promise((resolve) => { started = resolve; });
  onFileRead = (id, n, init) => {
    fileSignal = init.signal;
    started();
    return new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  };
  const controller = new AbortController();
  const loading = load({ signal: controller.signal });
  await asked;
  controller.abort();
  await assert.rejects(loading, { name: "AbortError" });
  assert.equal(fileSignal.aborted, true);
  assert.deepEqual(requests, ["index", "old"], "no retry, no second look at the index");
});

test("several files become one set, in order", () => {
  const a = decodeMakersMap(old.bytes);
  const both = concatRecords([a, a]);
  assert.equal(concatRecords([a]), a);
  assert.equal(both.length, 2 * a.length);
  for (const key of ["lng", "lat", "maker", "flags"]) assert.deepEqual([...both[key]], [...a[key], ...a[key]]);
});
