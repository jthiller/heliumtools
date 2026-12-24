// Builds a realistic, synthetic manufacturer map build, for running
// /hotspot-manufacturers without the live endpoint (see route.mjs).
//   node fixtures/makers-map.mjs [--count 120000] [--out out/makers-map] [--build <id>]
// Public, read-only GETs: the utilization index and its per-operator files, which
// give the real position and manufacturer of about 70,000 Hotspots. The rest of
// --count are copies of those moved up to 2 km. Which Hotspots are data-only,
// unlocated or without traffic is made up. The generator is seeded, so the same
// input gives the same build. Writes, to <out>:
//   index.json   GET /v1/iot/makers/map
//   active.bin   the file it names, not gzipped
//   meta.json    where it came from, marked synthetic
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { decodeMakersMap } from '../../../pages/public/src/lib/iotStatusApi.js';
import { indexProblems, makeBuild } from '../../../pages/public/src/hotspot-manufacturers/fixture.js';

const API = 'https://api-iot.heliumtools.org';
const { values: args } = parseArgs({
  options: { count: { type: 'string', default: '120000' }, out: { type: 'string', default: 'out/makers-map' }, build: { type: 'string', default: 'synthetic-1' } },
});
const count = Number(args.count);
if (!Number.isInteger(count) || count < 1) throw new Error('--count takes a whole number');
if (!/^[\w-]+$/.test(args.build)) throw new Error('--build takes letters, digits, - and _');

// mulberry32
let state = 20261224;
function random() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

async function getJson(pathname) {
  const res = await fetch(API + pathname, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${pathname}: HTTP ${res.status}`);
  return res.json();
}

const [utilization, { makers }] = await Promise.all([getJson('/v1/iot/utilization'), getJson('/v1/iot/makers')]);
const dataOnlyMaker = makers.find((m) => m.name === 'DATAONLY')?.id;

// Every located Hotspot with traffic, once, in address order whatever order the files land in.
const byAddress = new Map();
const queue = [...utilization.files.ouis];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const file = utilization.files.oui.replace('{oui}', String(queue.shift()));
      for (const f of (await getJson(`${file}?v=${utilization.version}`)).features) {
        const [lng, lat] = f.geometry.coordinates;
        if (lat === 0 && lng === 0) continue;
        byAddress.set(f.properties.address, { address: f.properties.address, lat, lng, maker: f.properties.maker ?? 0, delivered: true });
      }
    }
  }),
);
const real = [...byAddress.values()].sort((a, b) => (a.address < b.address ? -1 : 1));
const hotspots = real.slice(0, count);
const KM_PER_DEGREE = 111.32;
while (hotspots.length < count) {
  const from = real[Math.floor(random() * real.length)];
  const km = 2 * Math.sqrt(random());
  const angle = 2 * Math.PI * random();
  hotspots.push({
    address: `1synthetic${String(hotspots.length).padStart(8, '0')}`,
    lat: from.lat + (km * Math.cos(angle)) / KM_PER_DEGREE,
    lng: from.lng + (km * Math.sin(angle)) / (KM_PER_DEGREE * Math.cos((from.lat * Math.PI) / 180)),
    maker: from.maker,
    delivered: false,
  });
}
for (const h of hotspots) h.dataOnly = h.maker === dataOnlyMaker || random() < 0.05;
// Active Hotspots that get no dot, in about the numbers the live fleet has.
const undrawn = (n, at) => Array.from({ length: n }, () => ({ ...at, maker: real[Math.floor(random() * real.length)].maker }));
hotspots.push(...undrawn(19, { lat: null, lng: null }), ...undrawn(19, { lat: 0, lng: 0 }));

const { index, bytes } = makeBuild({
  hotspots,
  makers,
  buildId: args.build,
  day: utilization.dataThrough,
  traffic: { dataThrough: utilization.dataThrough, windowDays: utilization.window.days },
  noRecord: 1759,
});
const problems = indexProblems(index, decodeMakersMap(bytes));
if (problems.length) throw new Error(`The build breaks the contract:\n  ${problems.join('\n  ')}`);

const gzipped = gzipSync(bytes).length;
const drawnReal = Math.min(real.length, count);
fs.mkdirSync(args.out, { recursive: true });
fs.writeFileSync(path.join(args.out, 'index.json'), JSON.stringify(index, null, 2) + '\n');
fs.writeFileSync(path.join(args.out, 'active.bin'), bytes);
fs.writeFileSync(
  path.join(args.out, 'meta.json'),
  JSON.stringify({ synthetic: true, generatedAt: new Date().toISOString(), source: `${API}/v1/iot/utilization`, sourceVersion: utilization.version, real: drawnReal, copies: count - drawnReal, bytes: bytes.length, gzipped }, null, 2) + '\n',
);
console.log(`wrote ${args.out}: ${index.totals.located} dots (${drawnReal} real, ${count - drawnReal} moved copies), ${index.makers.length} manufacturers`);
console.log(`active.bin ${bytes.length} bytes, ${gzipped} gzipped; every sum in the index holds`);
