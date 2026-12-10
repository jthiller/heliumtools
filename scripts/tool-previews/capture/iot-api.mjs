// Helium IoT API (/iot-api) — source captures for the landing-page preview art.
//
//   node capture/iot-api.mjs      (from scripts/tool-previews; frontend on BASE)
//
// Writes captures/iot-api/{light,dark}/*.png and manifest.json (OUT_DIR overrides
// the directory). The landing card uses area-map.png, area-figure.png and
// hex-request.png (previews/iot-api.js).
//
// Read-only: the page takes no wallet and makes only GETs to
// api-iot.heliumtools.org, the API it documents (plus Helium's well-known
// operator names). The one click is the page's own "London" preset, which is
// already selected; nothing else is clicked or hovered. Every shot is an
// aggregate view: a count, a request line, a map of many dots. No shot frames a
// Hotspot's name or address (the rows that list them sit below the crops), so
// no single Hotspot is named on the card. The figures are live (the source
// updates once a day), so numbers change from one capture to the next; the
// crops frame the layout, not the digits.
//
// One 640x1000 page at dpr 3, light then dark from one page state (emulateMedia;
// each map swaps basemap style on the media change, so its tiles are awaited
// again). The narrow viewport is deliberate: the samples keep their type sizes
// and the maps get smaller, so a print shows more of each at card size.
//   area-map.png        the worked example's map: London's active Hotspots
//                       inside the dashed bounding box (the card's anchor)
//   area-figure.png     the same example's head: area presets, the count and
//                       how many requests it took, CSV / GeoJSON buttons
//   hex-request.png     the "Hotspots in a hex" sample down to its figures:
//                       parameter, Run, the request line, status and timing,
//                       then the three counts
//   coverage-tiles.png  the modeled coverage tile map over London with its
//                       legend and field inspector
//   stat-trend.png      the active-Hotspots sample: count, 7 day change and
//                       the 30 day history bars
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, BASE, writeManifest } from '../lib.mjs';

const OUT = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : fileURLToPath(new URL('../captures/iot-api/', import.meta.url));
const ROUTE = '/iot-api';
const THEMES = ['light', 'dark'];
const P = (theme, f) => path.join(OUT, theme, f);

// Page-side helper (as in capture/lorawan-traffic.mjs): reach a section's
// MapLibre map through React fibers to read its tile-load state.
const HELPERS = `
window.__cap = (() => {
  const fiber = (el) => { if (!el) return null; const k = Object.keys(el).find((k) => k.startsWith('__reactFiber$')); return k ? el[k] : null; };
  function* hooks(f) { let h = f && f.memoizedState; let n = 0; while (h && typeof h === 'object' && 'next' in h && n++ < 60) { yield h.memoizedState; h = h.next; } }
  const map = (section) => { let f = fiber(document.querySelector('#' + section + ' .maplibregl-map')); for (let i = 0; f && i < 25; i++, f = f.return) { for (const s of hooks(f)) { if (s && typeof s.getMap === 'function') return s.getMap(); if (s && s.map && typeof s.map.areTilesLoaded === 'function') return s.map; } } return null; };
  return { map };
})();`;

await run(async ({ newPage, shoot, shootRect, sleep }) => {
  for (const t of THEMES) fs.mkdirSync(path.join(OUT, t), { recursive: true });

  const page = await newPage({ colorScheme: 'light', width: 640, height: 1000, dpr: 3 });
  await page.addInitScript(HELPERS);
  await page.goto(BASE + ROUTE, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Helium IoT API', level: 1 }).waitFor({ timeout: 60000 });

  const mapReady = async (section, extra = 900) => {
    const t0 = Date.now();
    let ok = 0;
    while (Date.now() - t0 < 45000) {
      const s = await page.evaluate((id) => { const m = window.__cap.map(id); return m ? (m.isStyleLoaded() && m.areTilesLoaded() && m.loaded()) : null; }, section).catch(() => null);
      if (s) { if (++ok >= 3) break; } else ok = 0;
      await sleep(300);
    }
    if (ok < 3) console.log('[warn]', section, 'map not fully loaded after', Date.now() - t0, 'ms');
    await sleep(extra);
  };
  // A sample runs when its section first comes near the screen.
  const show = async (section) => {
    await page.evaluate((id) => document.getElementById(id).scrollIntoView({ block: 'start' }), section);
    await sleep(400);
  };
  const rectOf = (selector) => page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
  }, selector);
  // From a card's top edge down to just above its map: the head of a sample.
  const headRect = async (section) => {
    const card = await rectOf(`#${section} .rounded-2xl`);
    const map = await rectOf(`#${section} .maplibregl-map`);
    return { x: Math.floor(card.x), y: Math.floor(card.y), width: Math.ceil(card.width), height: Math.floor(map.y - card.y - 12) };
  };

  // ---- Bring every captured sample to its finished state ----
  await show('active-hotspots');
  await page.locator('#active-hotspots').getByText(/daily snapshots/).waitFor({ timeout: 60000 });

  await show('hex');
  await page.locator('#hex').getByText('Hotspots in the cell').waitFor({ timeout: 60000 });
  await mapReady('hex');

  await show('area');
  // "N requests, N.N s" replaces the progress line once the scan is done.
  await page.locator('#area').getByText(/^\d+ requests, [\d.]+ s$/).waitFor({ timeout: 120000 });
  await mapReady('area');

  await show('tiles-coverage');
  await page.locator('#tiles-coverage').getByText(/^Build /).waitFor({ timeout: 60000 });
  await mapReady('tiles-coverage', 1500);

  const txt = await page.locator('main').innerText();
  if (/The request failed|The scan failed|NaN|undefined/.test(txt)) throw new Error('page not ready: ' + txt.slice(0, 400));
  const count = (await page.locator('#area').getByText(/^Active Hotspots in London$/i).locator('xpath=..').innerText()).replace(/\s+/g, ' ');
  const hexCounts = (await page.locator('#hex').getByText('Hotspots in the cell').locator('xpath=../..').innerText()).replace(/\s+/g, ' ');
  await page.mouse.move(320, 4); // off every map: no hover state

  // ---- Shots: light then dark from the same page state ----
  for (const theme of THEMES) {
    await page.emulateMedia({ colorScheme: theme });
    await sleep(500);

    await show('active-hotspots');
    await shoot(page, page.locator('#active-hotspots .rounded-2xl').first(), P(theme, 'stat-trend.png'));

    await show('hex');
    await mapReady('hex', 300);
    await shootRect(page, await headRect('hex'), P(theme, 'hex-request.png'));

    await show('area');
    await mapReady('area');
    await shootRect(page, await headRect('area'), P(theme, 'area-figure.png'));
    await shootRect(page, await rectOf('#area .maplibregl-map'), P(theme, 'area-map.png'));

    await show('tiles-coverage');
    await mapReady('tiles-coverage', 1500);
    await shootRect(page, await rectOf('#tiles-coverage .maplibregl-map'), P(theme, 'coverage-tiles.png'));
  }

  writeManifest(OUT, {
    slug: 'iot-api',
    route: ROUTE,
    wallet: 'None (public network data; no wallet, nothing hovered, no Hotspot named in any shot)',
    shots: {
      'area-map.png': { dpr: 3, kind: 'element', role: 'anchor', describes: `The worked example's map at a 640px layout: London inside the dashed bounding box, one green dot per active Hotspot. ${count}` },
      'area-figure.png': { dpr: 3, kind: 'crop', role: 'print', describes: `The worked example's head: the London / New York City / Paris / San Francisco Bay presets and bbox, the count with the request total under it, and the CSV and GeoJSON buttons. ${count}` },
      'hex-request.png': { dpr: 3, kind: 'crop', role: 'print', describes: `The "Hotspots in a hex" sample from its card's top to just above its map: the h3Index input, Run, the GET request line, status / time / size / headers, and the three counts with Download CSV. ${hexCounts}` },
      'coverage-tiles.png': { dpr: 3, kind: 'element', role: 'supporting', describes: 'The modeled coverage tile map over London at zoom 9: viridis hexes by best_rssi, the signal legend and the field inspector at rest ("Hover a feature to read its fields").' },
      'stat-trend.png': { dpr: 3, kind: 'element', role: 'supporting', describes: 'The active-Hotspots sample card: Run, the request line and response meta, the count, the 7 day change, and the 30 daily history bars.' },
    },
  });
});
