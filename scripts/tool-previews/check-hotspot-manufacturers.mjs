// Headless checks of /hotspot-manufacturers against a synthetic build. No server:
// the built site and the map's data both come from disk (lib.mjs DIST,
// fixtures/route.mjs), and clicked cells are answered from the same build. Only
// the basemap needs the network.
//
//   (cd ../../pages/public && npx vite build --outDir <dist>)
//   node fixtures/makers-map.mjs --out <fixture>
//   DIST=<dist> FIXTURE=<fixture> node check-hotspot-manufacturers.mjs [part...]
//
// Parts: desktop, folds, spots, states, tools, phone, perf (all by default). Exits 1 on any
// failure and writes screenshots to out/hotspot-manufacturers/: look at them, in
// both themes, since most of what can go wrong here is visible and not counted.
// HEADED=1 shows the browser, which is also how to try the page by hand before the
// API has published. `perf` measures frame times; run it on a fixture made with
// --count 1000000 too, where it reports without judging.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { run, BASE, MAP_PROBE, SHARP_DECK } from './lib.mjs';
import { CORS, MAP_URL, serveFixture } from './fixtures/route.mjs';
import { decodeMakersMap } from '../../pages/public/src/lib/iotStatusApi.js';
import { buildRows, cellAt, slotLookup } from '../../pages/public/src/hotspot-manufacturers/data.js';
import { COPY } from '../../pages/public/src/hotspot-manufacturers/copy.js';
import { ACCENTS, COLORED_MAKERS, FADED, OTHER } from '../../pages/public/src/hotspot-manufacturers/theme.js';

const { DIST, FIXTURE } = process.env;
if (!DIST || !FIXTURE) throw new Error('set DIST (a vite build) and FIXTURE (the output of fixtures/makers-map.mjs)');
const PARTS = ['desktop', 'folds', 'spots', 'states', 'tools', 'phone', 'perf'];
const asked = process.argv.slice(2);
if (asked.some((p) => !PARTS.includes(p))) throw new Error(`parts are ${PARTS.join(', ')}`);
const wants = (part) => !asked.length || asked.includes(part);
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'out/hotspot-manufacturers');
const THEMES = ['light', 'dark'];

// ---- the fixture, read here independently of the page ----
const index = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'index.json'), 'utf8'));
const dots = decodeMakersMap(fs.readFileSync(path.join(FIXTURE, 'active.bin')));
const rows = buildRows(index);
const slotOf = slotLookup(rows);
const makerRow = (name) => rows.find((r) => r.name === name);
const others = rows.filter((r) => r.group === 'other');
const lngOf = (i) => dots.lng[i] / 1e5;
const latOf = (i) => dots.lat[i] / 1e5;
const pairKey = (i) => `${dots.lng[i]},${dots.lat[i]}`;
const cells = new Map(); // coordinate -> the records there, in file order
for (let i = 0; i < dots.length; i++) {
  const key = pairKey(i);
  if (cells.has(key)) cells.get(key).push(i);
  else cells.set(key, [i]);
}
const recordsOf = new Map(); // res-12 cell -> its records; filled for the cells a check clicks
/** What the API would answer for a cell of this build. */
const apiRows = (h3) =>
  (recordsOf.get(h3) ?? []).map((i, n) => ({
    address: `11check${String(i).padStart(8, '0')}`,
    name: `Check ${['Amber Oak', 'Brave Tin', 'Calm Fern', 'Dusty Plum'][n % 4]} ${i}`,
    status: 0,
    capabilities: { iot: true, fullHotspot: !(dots.flags[i] & 1) },
    maker: dots.maker[i] ? { id: dots.maker[i], name: 'x', collection: 'x' } : null,
    antenna: { gainDbi: 4, elevationM: n % 2 ? 0 : 6, readAt: '2026-12-24T04:07:18.000Z' },
  }));

const TILE = 512;
const mercator = (lat) => 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);
/** Page px of a coordinate, on the copy of the world nearest the camera's center. */
function toScreen(camera, box, lng, lat) {
  const scale = TILE * 2 ** camera.zoom;
  const dl = ((((lng - camera.longitude + 180) % 360) + 360) % 360) - 180;
  return [box.x + box.width / 2 + (dl / 360) * scale, box.y + box.height / 2 + (mercator(lat) - mercator(camera.latitude)) * scale];
}
/** Dots whose center is in the map box less what covers it, counted from the file. */
function recount(camera, box, { left = 0, bottom = 0 }) {
  const scale = TILE * 2 ** camera.zoom;
  let n = 0;
  for (let i = 0; i < dots.length; i++) {
    const y = box.height / 2 + (mercator(latOf(i)) - mercator(camera.latitude)) * scale;
    if (y < 0 || y > box.height - bottom) continue;
    let x = (box.width / 2 + ((lngOf(i) - camera.longitude) / 360) * scale) % scale;
    if (x < 0) x += scale;
    for (; x <= box.width; x += scale) {
      if (x >= left) {
        n++;
        break;
      }
    }
  }
  return n;
}

// ---- results ----
const failures = [];
function check(what, ok, detail = '') {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}${detail !== '' ? `  (${typeof detail === 'string' ? detail : JSON.stringify(detail)})` : ''}`);
  if (!ok) failures.push(what);
}
function same(what, got, want) {
  const [g, w] = [got, want].map((v) => JSON.stringify(v));
  check(what, g === w, g === w ? g.slice(0, 160) : `got ${g}, want ${w}`);
}
const near = (a, b, by = 1e-3) => ['longitude', 'latitude', 'zoom'].every((k) => Math.abs(a[k] - b[k]) <= by);

// ---- the page, from inside ----
// lib.mjs MAP_PROBE, plus where the basemap is and what each layer draws.
const HELPERS = `${MAP_PROBE}
window.__chk = (() => {
  const { deck, map } = window.__map;
  const basemap = () => { const m = map(); const c = m.getCenter(); return { longitude: c.lng, latitude: c.lat, zoom: m.getZoom() }; };
  // Per dot layer: its length, how many dots it shows, and the colors of the shown ones.
  const layers = () => deck().props.layers.map(({ id, props: { data, getFillColor } }) => {
    if (!data.attributes) return { id, length: data.length };
    const shown = data.attributes.getRadius.value; const fill = data.attributes.getFillColor && data.attributes.getFillColor.value;
    const hex = (at) => '#' + [0, 1, 2].map((k) => at[k].toString(16).padStart(2, '0')).join('');
    const colors = new Set(fill ? [] : [hex(getFillColor)]); let n = 0;
    for (let i = 0; i < shown.length; i++) if (shown[i]) { n++; if (fill) colors.add(hex(fill.subarray(i * 4, i * 4 + 3))); }
    return { id, length: data.length, shown: n, colors: [...colors].sort() };
  });
  return { ...window.__map, basemap, layers };
})();`;
const TOOLTIP = '.pointer-events-none.absolute.z-20';

const GPU = process.platform === 'darwin' ? ['--use-angle=metal'] : [];

await run(
  async ({ newPage, sleep, launch }) => {
    fs.mkdirSync(OUT, { recursive: true });

    async function open({ theme = 'light', phone = false, search = '', wait = 'ready', before, fixture = FIXTURE, serve, reduced = false, hexRows = apiRows, script = '', on } = {}) {
      const page = await newPage({
        on,
        colorScheme: theme,
        ...(phone ? { width: 390, height: 844, dpr: 2 } : { width: 1440, height: 960, dpr: 1 }),
        initScript: `${SHARP_DECK}\n${HELPERS}\n${script}`,
        context: { ...(phone && { isMobile: true, hasTouch: true }), reducedMotion: reduced ? 'reduce' : 'no-preference' },
      });
      page.setDefaultTimeout(20000);
      page.problems = [];
      page.on('pageerror', (e) => page.problems.push(String(e).slice(0, 200)));
      page.hex = [];
      page.on('request', (r) => r.url().includes('/v1/gateways/hex/') && page.hex.push(r.url()));
      page.served = await serveFixture(page, fixture, { hexRows, ...serve });
      if (before) await before(page);
      await page.goto(`${BASE}/hotspot-manufacturers${search}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`[data-map-status="${wait}"]`, { timeout: 60000 });
      if (wait === 'ready') await settle(page);
      return page;
    }
    const camera = (page) => page.evaluate(() => window.__chk.camera());
    const layers = (page) => page.evaluate(() => window.__chk.layers());
    const mapBox = (page) => page.locator('#deckgl-wrapper').boundingBox();
    /** The map at rest, its tiles in, and the page told of its camera. */
    async function settle(page) {
      await page.waitForFunction(() => { const m = window.__chk.map(); return window.__chk.deck() && m && m.isStyleLoaded() && m.areTilesLoaded(); }, null, { timeout: 30000 }).catch(() => console.log('  [warn] basemap tiles still loading'));
      await sleep(500);
    }
    async function setView(page, vs) {
      await page.evaluate((v) => window.__chk.setView(v), vs);
      await sleep(400);
    }
    const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
    const sentence = (page) => page.locator('[role="status"]').first().innerText();
    const firstNumber = (text) => Number((text.match(/[\d,]+/) ?? ['NaN'])[0].replace(/,/g, ''));
    /** A row's count, as its accessible name says it. */
    async function rowCount(page, key) {
      const label = await page.locator(`[data-maker="${key}"]`).first().getAttribute('aria-label');
      return Number(label.match(/, ([\d,]+) Hotspots?/)[1].replace(/,/g, ''));
    }
    const swatch = (page, key) =>
      page.locator(`[data-maker="${key}"] span`).first().evaluate((el) => '#' + getComputedStyle(el).backgroundColor.match(/\d+/g).slice(0, 3).map((v) => Number(v).toString(16).padStart(2, '0')).join(''));
    const toggle = async (page, key) => {
      await page.locator(`[data-maker="${key}"]`).first().click();
      await sleep(150);
    };
    const pageDone = async (page, name) => {
      same(`${name}: no page error`, page.problems, []);
      await page.context().close();
    };
    /** The basemap's credits, over the densest dots there are: on top, legible, and each link opens. */
    async function creditsWork(page, T, name) {
      const box = await mapBox(page);
      const credits = page.locator('p', { hasText: 'OpenStreetMap contributors' });
      const area = await credits.boundingBox();
      // Paris under the credits.
      const scale = TILE * 2 ** 9;
      const [dx, dy] = [area.x + area.width / 2 - box.x - box.width / 2, area.y + area.height / 2 - box.y - box.height / 2];
      const wy = mercator(48.85) - dy / scale;
      await setView(page, { longitude: 2.35 - (dx / scale) * 360, latitude: (Math.atan(Math.sinh(Math.PI * (1 - 2 * wy))) * 180) / Math.PI, zoom: 9 });
      await settle(page);
      const x = Math.max(0, area.x - 160);
      const y = Math.max(0, area.y - 60);
      await page.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x, y, width: Math.min(area.x + area.width - x, 460), height: area.height + 120 - Math.max(0, y + area.height + 120 - page.viewportSize().height) } });
      await page.context().route(/openstreetmap\.org|carto\.com\/about/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'ok' }));
      const opened = [];
      for (const { href, link } of COPY.credits) {
        const at = await credits.getByRole('link', { name: link }).boundingBox();
        const popup = page.waitForEvent('popup', { timeout: 5000 }).catch(() => null);
        await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
        const tab = await popup;
        await tab?.waitForURL(href, { timeout: 5000 }).catch(() => {});
        opened.push(tab?.url() ?? null);
        await tab?.close();
      }
      same(T('the credits are on top of the dots and their links open'), opened, COPY.credits.map((c) => c.href));
      same(T('and a click on them is not one on the map'), await page.locator('[data-spot]').count(), 0);
    }
    const radio = (page, name) => page.getByRole('radio', { name, exact: true });

    // ================================================================ desktop
    if (wants('desktop')) {
      for (const theme of THEMES) {
        console.log(`\ndesktop, ${theme}`);
        const page = await open({ theme });
        await shot(page, `desktop-${theme}`);
        const box = await mapBox(page);
        const T = (what) => `${theme}: ${what}`;

        const [base, ...rest] = await layers(page);
        same(T('dots drawn'), base.shown, index.totals.located);
        same(T('one layer with nothing picked'), rest.length, 0);
        same(T('the scope sentence counts the dots'), firstNumber(await sentence(page)), index.totals.located);
        const listed = [...rows.filter((r) => r.group === 'colored').map((r) => r.key), 'other', ...(index.unresolved.located ? [0] : [])];
        let sum = 0;
        for (const key of listed) sum += await rowCount(page, key);
        same(T('the list adds up to the dots'), sum, index.totals.located);
        const start = await camera(page);

        // Isolate, compare, the group and its members.
        const bobcat = makerRow('Bobcat');
        await toggle(page, bobcat.key);
        let drawn = await layers(page);
        same(T('Bobcat alone in color'), drawn.map((l) => [l.id, l.shown, l.colors]), [
          ['dots-active-context', index.totals.located - bobcat.located, [FADED[theme]]],
          ['dots-active', bobcat.located, [COLORED_MAKERS[0][theme]]],
        ]);
        same(T("its row's count"), await rowCount(page, bobcat.key), bobcat.located);
        await shot(page, `desktop-${theme}-isolated`);
        const small = others[0];
        await page.getByRole('button', { name: COPY.showOthers }).click();
        await toggle(page, small.key);
        drawn = await layers(page);
        same(T(`${small.name} on top in an accent`), [drawn.at(-1).id, drawn.at(-1).shown, drawn.at(-1).colors], ['dots-lent', small.located, [ACCENTS[0][theme]]]);
        same(T('its swatch is the accent'), await swatch(page, small.key), ACCENTS[0][theme]);
        await toggle(page, 'other');
        same(T('picking the group drops its member'), [await page.locator(`[data-maker="${small.key}"]`).getAttribute('aria-pressed'), await page.locator('[data-maker="other"]').getAttribute('aria-pressed')], ['false', 'true']);
        drawn = await layers(page);
        same(T('the group in its gray'), [drawn.length, drawn[1].shown, drawn[1].colors.includes(OTHER[theme])], [2, bobcat.located + others.reduce((n, r) => n + r.located, 0), true]);
        await toggle(page, others[1].key);
        same(T('picking a member drops the group'), [await page.locator('[data-maker="other"]').getAttribute('aria-pressed'), await page.locator(`[data-maker="${others[1].key}"]`).getAttribute('aria-pressed')], ['false', 'true']);
        // Five members: four accents, then gray, and nobody's color shifts.
        for (const r of others.slice(2, 6)) await toggle(page, r.key);
        const lent = [];
        for (const r of others.slice(1, 6)) lent.push(await swatch(page, r.key));
        same(T('four accents, then the gray'), lent, [...ACCENTS.map((a) => a[theme]), OTHER[theme]]);
        await toggle(page, others[2].key);
        same(T('dropping one moves no other color'), [await swatch(page, others[1].key), await swatch(page, others[3].key), await swatch(page, others[5].key)], [ACCENTS[0][theme], ACCENTS[2][theme], OTHER[theme]]);
        await shot(page, `desktop-${theme}-members`);
        await page.getByRole('button', { name: COPY.showAll, exact: true }).click();
        check(T('picking never moved the map'), near(await camera(page), start));

        // Swatch against dot: a lone dot of each manufacturer at street zoom.
        const grid = new Map();
        const gridKey = (i) => `${Math.floor(dots.lng[i] / 200)},${Math.floor(dots.lat[i] / 200)}`;
        for (let i = 0; i < dots.length; i++) grid.set(gridKey(i), (grid.get(gridKey(i)) || 0) + 1);
        const wrong = [];
        for (const row of [...rows.filter((r) => r.group === 'colored' && r.located), others[0]]) {
          let i = 0;
          while (i < dots.length && !(slotOf[dots.maker[i]] === row.slot && grid.get(gridKey(i)) === 1)) i++;
          if (i === dots.length) continue;
          await setView(page, { longitude: lngOf(i), latitude: latOf(i), zoom: 15 });
          const clip = { x: Math.round(box.x + box.width / 2) - 1, y: Math.round(box.y + box.height / 2) - 1, width: 2, height: 2 };
          const { data } = await sharp(await page.screenshot({ clip })).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          const dot = '#' + [...data.subarray(0, 3)].map((v) => v.toString(16).padStart(2, '0')).join('');
          const own = await swatch(page, row.group === 'other' ? 'other' : row.key);
          if (dot !== own) wrong.push([row.name, dot, own]);
        }
        same(T("every swatch is its dot's exact color"), wrong, []);

        // Filters.
        await setView(page, start);
        await page.getByRole('button', { name: COPY.showFilters }).click();
        await radio(page, 'Data-only').click();
        await radio(page, 'Delivered packets').click();
        await sleep(200);
        let both = 0;
        for (let i = 0; i < dots.length; i++) both += (dots.flags[i] & 3) === 3 ? 1 : 0;
        same(T('data-only with traffic: dots and sentence'), [(await layers(page))[0].shown, firstNumber(await sentence(page))], [both, both]);
        await shot(page, `desktop-${theme}-filters`);
        await page.getByRole('button', { name: COPY.reset }).click();

        // In view.
        await radio(page, 'In view').click();
        const inView = async (view) => {
          await setView(page, view);
          const text = await sentence(page);
          return [firstNumber(text), recount(await camera(page), box, { left: 412 })];
        };
        const [n1, r1] = await inView({ longitude: -0.1, latitude: 51.5, zoom: 8 });
        same(T('in view equals a recount from the file'), n1, r1);
        const [n2, r2] = await inView({ longitude: 8, latitude: 47, zoom: 6 });
        same(T('and again over the Alps'), n2, r2);
        const before = await sentence(page);
        await page.mouse.move(900, 500);
        await page.mouse.down();
        await page.mouse.move(1100, 560, { steps: 8 });
        const during = await sentence(page);
        await page.mouse.up();
        await sleep(1500);
        same(T('the count holds while the map moves'), during, before);
        same(T('and is right once it rests'), firstNumber(await sentence(page)), recount(await camera(page), box, { left: 412 }));
        await setView(page, { longitude: (520 / (TILE * 2 ** 6)) * 360, latitude: 51.5, zoom: 6 }); // London 520 px left of the middle, under the sidebar
        same(T('dots under the sidebar are not counted'), firstNumber(await sentence(page)), recount(await camera(page), box, { left: 412 }));
        check(T('and there were some'), recount(await camera(page), box, {}) > recount(await camera(page), box, { left: 412 }));
        await setView(page, { longitude: 2.35, latitude: 48.85, zoom: 9 });
        const calm = await sentence(page);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await page.locator('[data-spot]').waitFor();
        same(T('opening a clicked spot changes no count'), await sentence(page), calm);
        await page.keyboard.press('Escape');
        await setView(page, { longitude: -35, latitude: -35, zoom: 5 });
        await shot(page, `desktop-${theme}-ocean`);
        same(T('open ocean'), await sentence(page), 'No Hotspots in view. Move or zoom the map.');
        await radio(page, 'Network').click();

        // The 180th meridian.
        await setView(page, { longitude: 179, latitude: 10, zoom: 2.2 });
        await shot(page, `desktop-${theme}-meridian`);
        const at = await camera(page);
        for (const [side, from, to] of [['west', 138, 146], ['east', -125, -80]]) {
          let name = null;
          for (let i = 0, tried = 0; i < dots.length && !name && tried < 5; i++) {
            if (lngOf(i) < from || lngOf(i) > to) continue;
            const [x, y] = toScreen(at, box, lngOf(i), latOf(i));
            if (x < 420 || x > box.width - 10 || y < box.y + 10 || y > box.y + box.height - 60) continue;
            tried++;
            await page.mouse.move(x, y);
            await sleep(120);
            name = await page.locator(TOOLTIP).innerText().catch(() => null).then((t) => t || null);
          }
          check(T(`hover names a dot ${side} of the 180th meridian`), rows.some((r) => r.name === name), String(name));
        }

        // North stays up.
        await page.mouse.move(900, 500);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(1000, 560, { steps: 6 });
        await page.mouse.up({ button: 'right' });
        await page.mouse.click(900, 800);
        await page.keyboard.press('Escape');
        await page.locator('#deckgl-wrapper').focus();
        for (const key of ['Shift+ArrowLeft', 'Shift+ArrowUp', 'Control+ArrowRight', 'Alt+ArrowUp']) {
          await page.keyboard.press(key);
          await sleep(250);
        }
        const upright = await camera(page);
        same(T('no pitch or bearing from a right-drag or a modifier with an arrow'), [upright.pitch, upright.bearing], [0, 0]);

        // Zoom buttons, and the dots stay on their coastlines at the edges of the world.
        await setView(page, { longitude: 0, latitude: 30, zoom: 4 });
        await page.getByRole('button', { name: COPY.zoomIn }).click();
        await sleep(600);
        const zoomedIn = (await camera(page)).zoom;
        await page.getByRole('button', { name: 'Zoom out' }).click();
        await page.waitForTimeout(600);
        same(T('the zoom buttons zoom'), [zoomedIn, (await camera(page)).zoom].map((z) => Math.round(z * 100) / 100), [5, 4]);
        for (const [name, gap, want] of [[COPY.zoomIn, 60, 8], ['Zoom out', 110, 4]]) {
          const b = await page.getByRole('button', { name }).boundingBox();
          for (let i = 0; i < 4; i++) {
            await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
            await sleep(gap);
          }
          await sleep(500);
          same(T(`four quick clicks on ${name} are four levels`), Math.round((await camera(page)).zoom * 100) / 100, want);
        }
        // Also after a double-click that can go no closer, which leaves deck.gl calling the map zoomed by the user.
        await setView(page, { longitude: 0, latitude: 30, zoom: 18 });
        await page.mouse.dblclick(900, 500);
        await sleep(500);
        const out = await page.getByRole('button', { name: 'Zoom out' }).boundingBox();
        for (let i = 0; i < 4; i++) {
          await page.mouse.click(out.x + out.width / 2, out.y + out.height / 2);
          await sleep(40);
        }
        await sleep(500);
        same(T('four quick clicks out are four levels after a double-click with nowhere to go'), Math.round((await camera(page)).zoom * 100) / 100, 14);
        await setView(page, { longitude: 0, latitude: 30, zoom: 4 });
        // A drag in between ends the buttons' own count.
        await page.getByRole('button', { name: COPY.zoomIn }).click();
        await page.mouse.move(900, 500);
        await page.mouse.down();
        await page.mouse.move(1000, 540, { steps: 4 });
        await page.mouse.up();
        await sleep(600);
        const dragged = await camera(page);
        await page.getByRole('button', { name: COPY.zoomIn }).click();
        await sleep(500);
        check(T('a zoom after a drag starts from where the drag left the map'), near({ ...dragged, zoom: dragged.zoom + 1 }, await camera(page)), [dragged, await camera(page)]);

        await creditsWork(page, T, `desktop-${theme}-credits`);
        const apart = [];
        for (const view of [{ latitude: 84, zoom: 0.5 }, { latitude: -84, zoom: 0.5 }, { latitude: 80, zoom: 2 }, { latitude: 40, zoom: 9 }]) {
          await setView(page, { longitude: 12, ...view });
          const [dotsAt, landAt] = await page.evaluate(() => [window.__chk.camera(), window.__chk.basemap()]);
          if (!near(dotsAt, landAt, 1e-4)) apart.push([view, dotsAt, landAt]);
        }
        same(T('dots and basemap share a camera at the ends of the world'), apart, []);

        // Theme switch with the page open.
        const fetched = page.served.requests.length;
        const otherTheme = theme === 'light' ? 'dark' : 'light';
        await setView(page, { longitude: 8, latitude: 48, zoom: 5.5 });
        await page.emulateMedia({ colorScheme: otherTheme });
        await settle(page);
        const switched = await layers(page);
        check(T('a theme switch recolors the dots'), COLORED_MAKERS.every((m) => switched[0].colors.includes(m[otherTheme])) && !switched[0].colors.includes(COLORED_MAKERS[0][theme]));
        same(T('its swatches follow'), await swatch(page, bobcat.key), COLORED_MAKERS[0][otherTheme]);
        same(T('and it refetches nothing'), page.served.requests.length, fetched);
        await shot(page, `desktop-${theme}-switched`);
        await pageDone(page, theme);
      }

      // ---- the URL, once ----
      console.log('\nURL');
      const page = await open();
      const start0 = await camera(page);
      same('no camera in the address by default', new URL(page.url()).search, '');
      const length = await page.evaluate(() => history.length);
      await page.getByRole('button', { name: COPY.showOthers }).click();
      await toggle(page, others[0].key);
      await toggle(page, others[1].key);
      await toggle(page, makerRow('Nebra Ltd').key);
      await page.getByRole('button', { name: COPY.showFilters }).click();
      await radio(page, 'Full').click();
      await radio(page, 'In view').click();
      await page.mouse.move(900, 500);
      await page.mouse.down();
      await page.mouse.move(960, 520, { steps: 5 });
      await page.mouse.up();
      await sleep(1800);
      const { search } = new URL(page.url());
      check('filters, scope and camera are in the address', /^\?makers=\d+,\d+,\d+&type=full&scope=view&at=/.test(search), search);
      same('no history entry was added', await page.evaluate(() => history.length), length);
      const copy = await open({ search });
      const [a, b] = [await camera(page), await camera(copy)];
      check('a copied address restores the camera', near(a, b, 6e-3), [a, b]);
      same('the dots and their colors', await layers(copy), await layers(page));
      await pageDone(copy, 'copied address');
      await pageDone(page, 'URL');
      const framed = await open({ search: `?makers=${others[2].key}` });
      check('an address with a manufacturer and no place opens on its dots', !near(await camera(framed), start0), await camera(framed));
      same('without claiming a place', new URL(framed.url()).search, `?makers=${others[2].key}`);
      await pageDone(framed, 'framed');

      // A window this short has a farthest zoom below 0.5.
      const far = await open();
      same('the tab says what the page is', await far.title(), COPY.title);
      await far.setViewportSize({ width: 1280, height: 720 });
      await sleep(300);
      await far.mouse.move(900, 400);
      for (let i = 0; i < 30; i++) await far.mouse.wheel(0, 400);
      await far.mouse.down();
      await far.mouse.move(700, 400, { steps: 5 });
      await far.mouse.up();
      await sleep(1800);
      const [farAt, farSearch] = [await camera(far), new URL(far.url()).search];
      check('zoomed all the way out, below 0.5', farAt.zoom < 0.5 && farSearch.includes('at='), farSearch);
      await far.reload();
      await far.waitForSelector('[data-map-status="ready"]');
      await settle(far);
      check('and a reload keeps the view', near(farAt, await camera(far), 1e-2) && new URL(far.url()).search === farSearch, await camera(far));
      await pageDone(far, 'zoomed out');

      // ---- the keyboard ----
      console.log('\nkeyboard');
      const kb = await open();
      await kb.getByRole('button', { name: COPY.showFilters }).click();
      await kb.getByRole('button', { name: COPY.showOthers }).click();
      await kb.evaluate(() => document.activeElement.blur());
      const expected = await kb.evaluate(() => {
        const root = document.querySelector('[data-map-status]');
        const able = [...root.querySelectorAll('a[href], button, input, summary, [tabindex="0"]')].filter((el) => el.tabIndex >= 0 && !el.disabled && el.checkVisibility() && !(el.closest('details:not([open])') && el.tagName !== 'SUMMARY'));
        able.forEach((el, i) => { el.dataset.tab = i; });
        return able.map((el) => (el.getAttribute('aria-label') || el.innerText || el.tagName).slice(0, 40));
      });
      const reached = [];
      const dim = [];
      for (let i = 0; i < expected.length + 12; i++) {
        await kb.keyboard.press('Tab');
        const got = await kb.evaluate(() => {
          const el = document.activeElement;
          if (!el?.dataset?.tab) return null;
          const css = getComputedStyle(el);
          return { tab: Number(el.dataset.tab), ring: css.boxShadow !== 'none' && !/^(rgba?\([^)]*\) 0px 0px 0px 0px,? ?)+$/.test(css.boxShadow) ? true : css.outlineStyle !== 'none' && css.outlineWidth !== '0px' };
        });
        if (!got || reached.includes(got.tab)) continue;
        reached.push(got.tab);
        if (!got.ring) dim.push(expected[got.tab]);
      }
      // Tab goes on from wherever the last click was and wraps, so any rotation of the page's order will do.
      const from = reached.indexOf(0);
      same('every control is reached by Tab, in page order', [...reached.slice(from), ...reached.slice(0, from)], expected.map((_, i) => i));
      same('each with a visible focus', dim, []);
      await kb.locator('#deckgl-wrapper').focus();
      await shot(kb, 'keyboard-map');
      await radio(kb, 'Network').focus();
      await kb.keyboard.press('ArrowRight');
      same('arrow keys move a switch', await radio(kb, 'In view').getAttribute('aria-checked'), 'true');
      await toggle(kb, 'other');
      await kb.getByRole('button', { name: COPY.showAll, exact: true }).focus();
      await kb.keyboard.press('Enter');
      same('Show all keeps the focus', await kb.evaluate(() => document.activeElement.innerText), COPY.showAll);
      await shot(kb, 'keyboard');
      await pageDone(kb, 'keyboard');

      const still = await open({ reduced: true });
      await still.getByRole('button', { name: COPY.showOthers }).click();
      await toggle(still, others[0].key);
      await still.getByRole('button', { name: COPY.fitMap }).click();
      await sleep(80);
      const instant = await camera(still);
      await sleep(900);
      check('under reduced motion a fit is instant', near(instant, await camera(still)) && !near(instant, start0));
      const box = await mapBox(still);
      for (const [what, act] of [
        ['an arrow key', () => still.keyboard.press('ArrowRight')],
        ['the + key', () => still.keyboard.press('=')],
        ['a double-click', () => still.mouse.dblclick(box.x + 900, box.y + 60)],
      ]) {
        await still.locator('#deckgl-wrapper').focus();
        await still.evaluate(() => {
          const seen = new Set();
          window.__seen = seen;
          const until = performance.now() + 900;
          const look = () => { seen.add(JSON.stringify(window.__chk.camera())); if (performance.now() < until) requestAnimationFrame(look); };
          look();
        });
        await act();
        await sleep(1000);
        same(`and so is ${what}: one camera before, one after`, await still.evaluate(() => window.__seen.size), 2);
      }
      await pageDone(still, 'reduced motion');
    }

    // ================================================================ manufacturers with several collections
    // Named here by the index's own names, not by the page's table.
    if (wants('folds')) {
      const PAIRS = [['RAKwireless', 'CalChip Connect'], ['Helium Inc', 'Migrated Helium Hotspot']];
      const listed = (name) => index.makers.find((m) => m.name === name);
      for (const [own, other] of PAIRS) if (!listed(own) || !listed(other)) throw new Error(`the fixture lists no ${own} or no ${other}: make it again`);
      const sum = ([own, other]) => listed(own).located + listed(other).located;
      const colored = COLORED_MAKERS.filter((c) => index.makers.some((m) => m.collection === c.collection)).length;
      const lone = [...cells.values()].filter((l) => l.length === 1).map(([i]) => i);
      // A lone Hotspot of each folded-in collection, with nothing within a click of it at zoom 18.
      const apart = PAIRS.map(([, other]) => {
        const near = (i, j) => Math.abs(dots.lng[i] - dots.lng[j]) < 40 && Math.abs(dots.lat[i] - dots.lat[j]) < 40;
        return lone.find((i) => {
          if (dots.maker[i] !== listed(other).id) return false;
          for (let j = 0; j < dots.length; j++) if (j !== i && near(i, j)) return false;
          return true;
        });
      });
      for (const i of apart) recordsOf.set(cellAt({ lng: lngOf(i), lat: latOf(i) }), [i]);

      for (const phone of [false, true]) {
        for (const theme of THEMES) {
          const where = `${phone ? 'phone' : 'desktop'}-${theme}`;
          console.log(`\nfolded collections, ${where}`);
          const T = (what) => `${where}: ${what}`;
          const page = await open({ theme, phone });
          if (phone) await page.getByRole('button', { name: COPY.sheet.expand }).tap();
          const total = index.makers.length - PAIRS.length;
          same(T('the group counts manufacturers, not collections'), (await page.locator('[data-maker="other"]').innerText()).split('\n')[0], COPY.others(total - colored));
          await page.getByRole('button', { name: COPY.showOthers }).click();
          same(T('one row per manufacturer'), await page.locator('[data-maker]:not([data-maker="other"]):not([data-maker="0"])').count(), total);
          for (const pair of PAIRS) {
            const [own, other] = pair;
            const row = page.locator(`[data-maker="${listed(own).id}"]`);
            same(T(`the ${own} row names ${other} and counts both`), (await row.getAttribute('aria-label')).split(/, (?=\D*\d+\.?\d*%)/)[0], `${own} with ${other}, ${sum(pair).toLocaleString('en-US')} Hotspots`);
            same(T(`${other} has no row`), await page.locator(`[data-maker="${listed(other).id}"]`).count(), 0);
            await row.scrollIntoViewIfNeeded();
            same(T(`${own} is not cut short`), await row.evaluate((el, name) => { const span = [...el.querySelectorAll('span')].find((s) => !s.children.length && s.textContent === name); return span.scrollWidth <= span.clientWidth; }, own), true);
            await shot(page, `folds-${where}-${own === 'Helium Inc' ? 'helium' : 'rak'}`);
          }
          await page.getByRole('searchbox', { name: COPY.search }).fill('calchip');
          same(T('a search for a collection finds its manufacturer'), await page.locator('[data-maker]').evaluateAll((els) => els.map((el) => el.dataset.maker)), [String(listed('RAKwireless').id)]);
          await page.getByRole('searchbox', { name: COPY.search }).fill('');
          await page.getByText(COPY.about, { exact: true }).click();
          const notes = page.getByRole('list', { name: COPY.about });
          const text = await notes.innerText();
          check(T('the notes say what each includes'), PAIRS.every((p) => text.includes(`${p[0]} includes the ${p[1]} collection: ${listed(p[1]).located.toLocaleString('en-US')} of its ${sum(p).toLocaleString('en-US')} Hotspots on the map.`)));
          same(T('and call only CalChip Connect a distributor'), text.match(/[^.]* was a distributor[^.]*\./g)?.map((s) => s.trim()), ['CalChip Connect was a distributor of RAKwireless Hotspots.']);
          await notes.locator('li', { hasText: 'RAKwireless includes' }).scrollIntoViewIfNeeded();
          await shot(page, `folds-${where}-notes`);
          await page.getByRole('button', { name: new RegExp(`^${COPY.helpTrigger.replace('?', '\\?')}`) }).focus();
          await page.getByRole('tooltip').waitFor();
          same(T('the help says it too'), await page.getByRole('tooltip').innerText(), COPY.help(rows));
          await sleep(200);
          await shot(page, `folds-${where}-help`);
          await pageDone(page, where);

          // An old link, or an agent's, that names a folded-in collection.
          const linked = await open({ theme, phone, search: `?makers=${listed('CalChip Connect').id}` });
          await sleep(500);
          same(T('a link to CalChip Connect shows RAKwireless'), (await layers(linked))[1].shown, sum(PAIRS[0]));
          same(T('in its own color'), (await layers(linked))[1].colors, [COLORED_MAKERS.find((c) => c.collection === listed('RAKwireless').collection)[theme]]);
          same(T('and the address names the row'), new URL(linked.url()).search, `?makers=${listed('RAKwireless').id}`);
          await shot(linked, `folds-${where}-link`);
          if (phone) {
            await pageDone(linked, `${where} link`);
            continue;
          }
          // A hover, then a click, on a Hotspot of each folded-in collection.
          await linked.getByRole('button', { name: COPY.showAll, exact: true }).click();
          const box = await mapBox(linked);
          const center = [box.x + box.width / 2, box.y + box.height / 2];
          for (const [n, [own, other]] of PAIRS.entries()) {
            const i = apart[n];
            await setView(linked, { longitude: lngOf(i), latitude: latOf(i), zoom: 18 });
            await linked.mouse.move(center[0] + 60, center[1] + 60);
            await linked.mouse.move(...center);
            await linked.locator(TOOLTIP).waitFor();
            same(T(`hovering one of ${other} names ${own}`), await linked.locator(TOOLTIP).innerText(), own);
            await linked.mouse.click(...center);
            const line = linked.locator('[data-spot]').getByText(`${own} (${other} collection)`, { exact: true });
            check(T(`and clicked, its card names both`), await line.waitFor({ timeout: 5000 }).then(() => true, () => false));
            await shot(linked, `folds-${where}-spot-${n}`);
          }
          await pageDone(linked, `${where} link`);
        }
      }
    }

    // ================================================================ spots
    if (wants('spots')) {
      const lists = [...cells.values()];
      // A crowded cell, with a lone one a short way off for the second of two quick clicks.
      const lone = lists.filter((l) => l.length === 1);
      const within = (l, m, lo, hi) => Math.abs(lngOf(l[0]) - lngOf(m[0])) > lo && Math.abs(lngOf(l[0]) - lngOf(m[0])) < hi && Math.abs(latOf(l[0]) - latOf(m[0])) < hi / 3;
      let crowd;
      let elsewhere;
      for (const l of lists.filter((c) => c.length > 3 && c.length < 40 && new Set(c.map((i) => dots.maker[i])).size > 1).sort((p, q) => q.length - p.length)) {
        elsewhere = lone.find((o) => within(o, l, 0.001, 0.003));
        crowd = l;
        if (elsewhere) break;
      }
      for (const l of lists) if (l.length > 1 || l === elsewhere) recordsOf.set(cellAt({ lng: lngOf(l[0]), lat: latOf(l[0]) }), l);
      // Two places within a click of each other at zoom 15, with and without traffic.
      const byGrid = new Map();
      for (const l of lists) {
        const k = `${Math.floor(dots.lng[l[0]] / 30)},${Math.floor(dots.lat[l[0]] / 30)}`;
        if (!byGrid.has(k)) byGrid.set(k, []);
        byGrid.get(k).push(l);
      }
      const mixed = [...byGrid.values()].find((ls) => {
        if (ls.length !== 2) return false;
        const [p, q] = ls.map((l) => l[0]);
        const metres = Math.hypot((lngOf(p) - lngOf(q)) * 111320 * Math.cos((latOf(p) * Math.PI) / 180), (latOf(p) - latOf(q)) * 111320);
        const all = ls.flat();
        return metres < 20 && all.some((i) => dots.flags[i] & 2) && all.some((i) => !(dots.flags[i] & 2));
      });
      for (const l of mixed) recordsOf.set(cellAt({ lng: lngOf(l[0]), lat: latOf(l[0]) }), l);

      for (const theme of THEMES) {
        console.log(`\nspots, ${theme}`);
        const page = await open({ theme });
        const box = await mapBox(page);
        const center = [box.x + box.width / 2, box.y + box.height / 2];
        const card = page.locator('[data-spot]');
        const names = () => card.locator('a').evaluateAll((els) => els.map((el) => el.getAttribute('href').split('/').pop()));
        const T = (what) => `${theme}: ${what}`;
        const title = async () => firstNumber(await card.locator('h2').innerText());

        const spoken = page.locator('[data-spot-status][role="status"]');
        const quiet = await spoken.evaluate((el) => { el.dataset.kept = 'kept'; return [el.textContent, el.dataset.kept]; });
        await setView(page, { longitude: -0.12, latitude: 51.5, zoom: 4 });
        await page.mouse.click(...center);
        await sleep(400);
        const text = await card.innerText();
        check(T('a dense click counts and splits'), (await title()) > 100 && /Bobcat\s+[\d,]+\s+\d/.test(text), text.replace(/\s+/g, ' ').slice(0, 120));
        check(T('and offers to zoom in'), text.includes(COPY.spotFar));
        same(T('with no request'), page.hex.length, 0);
        await shot(page, `spot-${theme}-dense`);
        same(T('announced in a region that was there before the click'), [quiet, await spoken.innerText(), await page.locator('[data-spot] [aria-live]').count()], [['', 'kept'], await card.locator('h2').innerText(), 0]);
        same(T('the same region'), await spoken.getAttribute('data-kept'), 'kept');
        await card.getByRole('button', { name: COPY.zoomIn }).focus();
        await page.keyboard.press('Enter');
        const focusOn = () => page.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('aria-label') || document.activeElement.tagName);
        await sleep(1200);
        same(T('which goes three levels closer'), Math.round((await camera(page)).zoom * 10) / 10, 7);
        same(T('and hands the focus to the map'), await focusOn(), 'deckgl-wrapper');

        const here = { longitude: lngOf(crowd[0]), latitude: latOf(crowd[0]) };
        await setView(page, { ...here, zoom: 18 });
        await page.mouse.click(...center);
        await card.locator('a').first().waitFor();
        const under = await title();
        check(T('a street click names its Hotspots'), under >= crowd.length && (await names()).length === Math.min(60, under), [under, (await names()).length]);
        check(T('and an exact list needs no note'), !/can differ|with and without/.test(await card.innerText()));
        await shot(page, `spot-${theme}-named`);

        // Escape belongs to the search while it has the focus, then closes the card.
        const search = page.getByRole('searchbox', { name: COPY.search });
        await search.fill('neb');
        await search.press('Escape');
        same(T('Escape in the search leaves the card and the focus'), [await card.count(), await focusOn()], [1, COPY.search]);
        await search.fill('');
        await card.getByRole('button', { name: COPY.close }).focus();
        await page.keyboard.press('Escape');
        same(T('Escape on the card closes it and hands the focus to the map'), [await card.count(), await focusOn()], [0, 'deckgl-wrapper']);

        // The card stays right as the picks and filters around it change: its
        // title, its split and its list are the same Hotspots.
        const crowdAll = crowd.map((i) => rows[slotOf[dots.maker[i]]]);
        const lonely = crowdAll.find((r) => r.group === 'colored' && crowdAll.filter((o) => o === r).length < crowdAll.length);
        const agree = async () => {
          const split = await card.locator('ul').first().locator('li').evaluateAll((els) => els.filter((el) => !el.querySelector('a')).map((el) => Number(el.querySelectorAll('span')[2].textContent.replace(/,/g, ''))));
          return { title: await title(), names: (await names()).length, split: split.length ? split.reduce((a, b) => a + b, 0) : null };
        };
        await toggle(page, lonely.key);
        await page.mouse.click(...center);
        await card.locator('a').first().waitFor();
        const alone = await agree();
        const own = crowdAll.filter((r) => r === lonely).length;
        same(T(`a spot clicked with only ${lonely.name} picked`), [alone.title, alone.names], [own, own]);
        await page.getByRole('button', { name: COPY.showAll, exact: true }).click();
        await sleep(300);
        const wide = await agree();
        same(T('after Show all, its title, split and list are every Hotspot there'), wide, { title: crowd.length, names: crowd.length, split: crowd.length });
        same(T('and the live region says so'), await spoken.innerText(), COPY.spotTitle(crowd.length));
        await shot(page, `spot-${theme}-widened`);

        // Two quick clicks: the first place's answer arrives last.
        const slow = cellAt({ lng: here.longitude, lat: here.latitude });
        const page2 = await open({ theme, search: `?at=${here.latitude},${here.longitude},16` });
        await page2.route(`**/v1/gateways/hex/${slow}`, async (route) => {
          await sleep(900);
          await route.fallback().catch(() => {});
        });
        const second = toScreen(await camera(page2), box, lngOf(elsewhere[0]), latOf(elsewhere[0]));
        await page2.mouse.click(...center);
        await sleep(60);
        await page2.mouse.click(...second);
        await sleep(1800);
        const left = await page2.locator('[data-spot] a').evaluateAll((els) => els.map((el) => el.getAttribute('href').split('/').pop()));
        const wantsOnly = apiRows(cellAt({ lng: lngOf(elsewhere[0]), lat: latOf(elsewhere[0]) })).map((r) => r.address);
        check(T("two quick clicks leave only the second's rows"), wantsOnly.every((w) => left.includes(w)) && !apiRows(slow).some((r) => left.includes(r.address)), left.length);
        await pageDone(page2, `${theme} quick clicks`);

        // Traffic: applied to the named list where the file and the list agree.
        const all = mixed.flat();
        const delivered = all.filter((i) => dots.flags[i] & 2);
        const [p, q] = mixed.map((l) => l[0]);
        const between = { longitude: (lngOf(p) + lngOf(q)) / 2, latitude: (latOf(p) + latOf(q)) / 2, zoom: 16 };
        await setView(page, between);
        await page.getByRole('button', { name: COPY.showFilters }).click();
        await page.mouse.click(...center);
        await card.locator('a').first().waitFor();
        same(T('two places, all named'), [await title(), (await names()).length], [all.length, all.length]);
        await radio(page, 'Delivered packets').click();
        await sleep(200);
        same(T('the traffic filter drops the named rows without traffic'), [await title(), (await names()).sort()], [delivered.length, delivered.map((i) => `11check${String(i).padStart(8, '0')}`).sort()]);
        check(T('and says nothing of traffic'), !(await card.innerText()).includes('with and without'));
        await shot(page, `spot-${theme}-traffic`);
        await pageDone(page, `${theme} spots`);

        // A live list that disagrees with the file.
        const off = await open({ theme, search: `?at=${between.latitude},${between.longitude},16`, hexRows: (h3) => [...apiRows(h3), { ...apiRows(h3)[0], address: '11zzzzzz', name: 'New Here Today' }] });
        await off.mouse.click(...center);
        const offCard = off.locator('[data-spot]');
        await offCard.locator('a').first().waitFor();
        check(T('a list that differs says so'), (await offCard.innerText()).includes(COPY.spotNotes.difference(index.day)));
        await off.getByRole('button', { name: COPY.showFilters }).click();
        await radio(off, 'Delivered packets').click();
        await sleep(200);
        check(T('and with a traffic filter says what it cannot tell'), (await offCard.innerText()).includes(COPY.spotNotes.traffic()));
        await shot(off, `spot-${theme}-differs`);
        await pageDone(off, `${theme} differing list`);
      }
    }

    // ================================================================ states
    if (wants('states')) {
      const next = fs.mkdtempSync(path.join(os.tmpdir(), 'makers-map-next-'));
      const renamed = { ...index, buildId: `${index.buildId}-next`, files: { active: index.files.active.map((f) => ({ ...f, url: f.url.replace(index.buildId, `${index.buildId}-next`) })) } };
      fs.writeFileSync(path.join(next, 'index.json'), JSON.stringify(renamed));
      fs.copyFileSync(path.join(FIXTURE, 'active.bin'), path.join(next, 'active.bin'));
      const quiet = fs.mkdtempSync(path.join(os.tmpdir(), 'makers-map-quiet-'));
      const bare = (o) => ({ ...o, withTraffic: null });
      fs.writeFileSync(path.join(quiet, 'index.json'), JSON.stringify({ ...index, traffic: null, totals: bare(index.totals), unresolved: bare(index.unresolved), makers: index.makers.map(bare) }));
      fs.copyFileSync(path.join(FIXTURE, 'active.bin'), path.join(quiet, 'active.bin'));

      for (const theme of THEMES) {
        console.log(`\nstates, ${theme}`);
        const T = (what) => `${theme}: ${what}`;
        const retired = await open({ theme, serve: { failFileOnce: true, nextDir: next } });
        same(T('a retired build is followed to the next'), retired.served.requests, [new URL(MAP_URL).pathname, index.files.active[0].url, new URL(MAP_URL).pathname, renamed.files.active[0].url]);
        same(T('without an error'), await retired.locator('[role="alert"]').count(), 0);
        await pageDone(retired, `${theme} retired`);

        const loading = await open({ theme, wait: 'file', before: (p) => p.route(`${MAP_URL}/**`, () => {}) });
        await sleep(400);
        check(T('counts come before the dots'), (await sentence(loading)).includes(COPY.loadingDots) && (await rowCount(loading, makerRow('Bobcat').key)) === makerRow('Bobcat').located);
        await shot(loading, `state-${theme}-loading`);
        await pageDone(loading, `${theme} loading`);

        // A row clicked while the dots are on their way.
        let release;
        const held = new Promise((r) => { release = r; });
        const early = await open({ theme, wait: 'file', before: (p) => p.route(`${MAP_URL}/**`, async (r) => { await held; await r.fallback(); }) });
        await sleep(500);
        const placedAt = await camera(early);
        await early.getByRole('button', { name: COPY.showOthers }).click();
        await toggle(early, others[2].key);
        release();
        await early.waitForSelector('[data-map-status="ready"]');
        await settle(early);
        await sleep(700);
        check(T('a row clicked while the dots load does not move the map'), near(placedAt, await camera(early)) && (await layers(early)).length > 1, await camera(early));
        await pageDone(early, `${theme} early click`);

        const none = await open({ theme, wait: 'error', before: (p) => p.route(MAP_URL, (r) => r.fulfill({ status: 404, headers: CORS, body: '{"error":"Not found"}' })) });
        check(T('nothing published yet'), (await none.locator('body').innerText()).includes(COPY.unpublished));
        await shot(none, `state-${theme}-unpublished`);
        await pageDone(none, `${theme} unpublished`);

        let down = true;
        const offline = await open({ theme, wait: 'error', before: (p) => p.route(MAP_URL, (r) => (down ? r.abort() : r.fallback())) });
        check(T('offline'), (await offline.locator('[role="alert"]').innerText()) === COPY.indexFailed);
        await shot(offline, `state-${theme}-offline`);
        down = false;
        await offline.getByRole('button', { name: COPY.tryAgain }).click();
        await offline.waitForSelector('[data-map-status="ready"]');
        check(T('Try again recovers'), true);
        await pageDone(offline, `${theme} offline`);

        let broken = true;
        const half = await open({ theme, wait: 'error', before: (p) => p.route(`${MAP_URL}/**`, (r) => (broken ? r.fulfill({ status: 500, headers: CORS, body: 'x' }) : r.fallback())) });
        check(T('the dots failed, the counts stand'), (await half.locator('[role="alert"]').innerText()) === COPY.dotsFailed && (await rowCount(half, makerRow('Bobcat').key)) === makerRow('Bobcat').located);
        await shot(half, `state-${theme}-no-dots`);
        broken = false;
        await half.getByRole('button', { name: COPY.tryAgain }).click();
        await half.waitForSelector('[data-map-status="ready"]');
        await pageDone(half, `${theme} no dots`);

        const blind = await open({ theme, search: '?type=full', wait: 'error', before: (p) => p.route(`${MAP_URL}/**`, (r) => r.fulfill({ status: 500, headers: CORS, body: 'x' })) });
        same(T('with a filter and no dots, no count is claimed'), [await blind.locator('[role="alert"]').innerText(), await blind.locator(`[data-maker="${rows[0].key}"]`).getAttribute('aria-label')], [COPY.dotsFailedFiltered, rows[0].name]);
        await shot(blind, `state-${theme}-no-dots-filtered`);
        await pageDone(blind, `${theme} no dots, filtered`);

        const plain = await open({ theme, fixture: quiet, search: '?traffic=delivered' });
        await plain.getByRole('button', { name: COPY.showFilters }).click();
        same(T('without traffic data there is no traffic filter'), [await radio(plain, 'Delivered packets').count(), firstNumber(await sentence(plain))], [0, index.totals.located]);
        await shot(plain, `state-${theme}-no-traffic`);
        await pageDone(plain, `${theme} no traffic`);
      }
    }

    // ================================================================ agent tools
    if (wants('tools')) {
      console.log('\nagent tools');
      const page = await open({
        search: '?type=data-only&scope=view',
        script: 'window.__tools = new Map(); Object.defineProperty(document, "modelContext", { value: { registerTool(tool, { signal } = {}) { window.__tools.set(tool.name, tool); signal?.addEventListener("abort", () => window.__tools.delete(tool.name)); return Promise.resolve(); } } });',
      });
      const call = (name, input) =>
        page.evaluate(async ([n, i]) => {
          const out = await window.__tools.get(n).execute(i, {});
          return out.isError ? { error: out.content[0].text } : JSON.parse(out.content[0].text);
        }, [name, input]);
      const summary = await call('get-hotspot-manufacturers', {});
      same('the summary has the index totals', summary.totals, index.totals);
      const nebra = makerRow('Nebra Ltd');
      const shown = await call('show-hotspot-manufacturers', { manufacturers: [nebra.id] });
      await sleep(1600);
      same('show answers what the page then shows', [shown.hotspotsShown, (await layers(page))[1].shown, await rowCount(page, nebra.key)], [nebra.located, nebra.located, nebra.located]);
      same('and its link is the page address', new URL(page.url()).pathname + new URL(page.url()).search, shown.url);
      const view = await call('show-hotspot-manufacturers', { area: [-0.5, 51.3, 0.3, 51.7], scope: 'view', type: 'full' });
      await sleep(1600);
      same('in view, its count is the list\'s once the map rests', view.hotspotsShown, firstNumber(await sentence(page)));
      same('the link again', new URL(page.url()).pathname + new URL(page.url()).search, view.url);
      await shot(page, 'tools-view');
      const [w, s, e, n] = [-0.5, 51.3, 0.3, 51.7];
      let inside = 0;
      for (let i = 0; i < dots.length; i++) inside += lngOf(i) >= w && lngOf(i) <= e && latOf(i) >= s && latOf(i) <= n ? 1 : 0;
      same('an area count equals a recount', (await call('count-manufacturers-in-area', { area: [w, s, e, n] })).hotspots, inside);
      const [rak, calchip] = ['RAKwireless', 'CalChip Connect'].map((name) => index.makers.find((m) => m.name === name));
      const folded = await call('show-hotspot-manufacturers', { manufacturers: [calchip.id] });
      same('a folded-in id is its manufacturer', folded.manufacturers.map((m) => [m.id, m.hotspots]), [[rak.id, rak.located + calchip.located]]);
      same('whose collections the summary lists', summary.manufacturers.find((m) => m.id === rak.id).collections.map((c) => [c.id, c.onChainName, c.located]), [rak, calchip].map((m) => [m.id, m.name, m.located]));
      check('a bad id is an error', /no manufacturer with id 65000/.test((await call('show-hotspot-manufacturers', { manufacturers: [65000] })).error ?? ''));
      same('the tools fetched nothing again', page.served.requests.length, 2);
      await pageDone(page, 'tools');
    }

    // ================================================================ phone
    if (wants('phone')) {
      for (const theme of THEMES) {
        console.log(`\nphone, ${theme}`);
        const T = (what) => `${theme}: ${what}`;
        const page = await open({ theme, phone: true });
        const box = await mapBox(page);
        await shot(page, `phone-${theme}`);
        const [dotsAt, landAt] = await page.evaluate(() => [window.__chk.camera(), window.__chk.basemap()]);
        check(T('dots and basemap share the first camera'), near(dotsAt, landAt, 1e-4), dotsAt);
        check(T('collapsed line'), (await page.locator('body').innerText()).includes(COPY.sheet.active(index.totals.located)));
        await page.getByRole('button', { name: COPY.sheet.expand }).tap();
        await sleep(400);
        await shot(page, `phone-${theme}-open`);
        await radio(page, 'In view').tap();
        await setView(page, { longitude: 5, latitude: 50, zoom: 5 });
        // In whole px, as the page measures what covers its map.
        const covered = () => page.locator('.rounded-t-2xl').evaluate((el, end) => Math.round(end - el.getBoundingClientRect().top), box.y + box.height);
        same(T('in view leaves out what the open sheet covers'), firstNumber(await sentence(page)), recount(await camera(page), box, { bottom: await covered() }));
        await page.getByRole('button', { name: COPY.sheet.collapse }).tap();
        await sleep(400);
        const line = await page.locator('.rounded-t-2xl').innerText();
        same(T('and recounts when it closes'), firstNumber(line), recount(await camera(page), box, { bottom: await covered() }));
        same(T('no sideways scroll'), await page.evaluate(() => document.documentElement.scrollWidth), 390);

        // Two fingers turning.
        const cdp = await page.context().newCDPSession(page);
        const turn = (type, angle) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [0, Math.PI].map((o, id) => ({ id, x: 195 + 70 * Math.cos(angle + o), y: 330 + 70 * Math.sin(angle + o) })) });
        await turn('touchStart', 0);
        for (let k = 1; k <= 12; k++) await turn('touchMove', k * 0.1);
        await turn('touchEnd');
        await sleep(500);
        const upright = await camera(page);
        same(T('two fingers do not turn the map'), [upright.pitch, upright.bearing], [0, 0]);

        await setView(page, { longitude: -0.12, latitude: 51.5, zoom: 6 });
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await page.locator('[data-spot]').waitFor();
        await sleep(300);
        await shot(page, `phone-${theme}-spot`);
        const back = page.getByRole('button', { name: COPY.backToManufacturers, exact: true });
        check(T('a tapped spot takes the focus to its back button'), await back.evaluate((el) => el === document.activeElement));
        await back.press('Enter');
        await sleep(200);
        same(T('and back returns to the list'), [await page.locator('[data-spot]').count(), await page.locator('[data-maker]').first().isVisible()], [0, true]);
        same(T('with the focus on the sheet'), await page.evaluate(() => document.activeElement.getAttribute('aria-label')), COPY.sheet.collapse);
        await creditsWork(page, T, `phone-${theme}-credits`);
        const smallTargets = await page.evaluate(() => [...document.querySelectorAll('[data-maker], [aria-label="Zoom in"]')].filter((el) => el.checkVisibility() && el.getBoundingClientRect().height < 44).length);
        same(T('rows and zoom buttons are 44 px'), smallTargets, 0);
        await pageDone(page, `${theme} phone`);
      }
    }

    // ================================================================ performance
    if (wants('perf')) {
      console.log(`\nperformance, ${dots.length.toLocaleString('en-US')} dots, 1440x960`);
      const quantiles = (list) => {
        const t = list.toSorted((a, b) => a - b);
        const pick = (p) => Math.round(t[Math.min(t.length - 1, Math.floor(t.length * p))] * 10) / 10;
        return { p50: pick(0.5), p90: pick(0.9) };
      };
      const small = dots.length <= 150_000; // the size the page ships with; past it, report only

      // As a person sees it: a dragged pan at world zoom, at the display's rate.
      const page = await open();
      await page.mouse.move(900, 500);
      await page.mouse.down();
      await page.evaluate(() => {
        window.__frames = [];
        let last = performance.now();
        const tick = (now) => { window.__frames.push(now - last); last = now; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      for (let i = 0; i < 180; i++) await page.mouse.move(900 + Math.sin(i / 10) * 220, 500 + Math.cos(i / 14) * 60);
      const dragged = quantiles((await page.evaluate(() => window.__frames)).slice(2));
      await page.mouse.up();
      console.log('  dragging the map, ms a frame', JSON.stringify(dragged));
      if (small) check('a dragged pan keeps a 60 Hz display (p90)', dragged.p90 < 17.5, dragged);
      await sleep(500);
      await page.getByRole('button', { name: COPY.showFilters }).click();
      for (const [name, selectors] of [
        ['a type filter', ['[data-value="full"]', '[data-value="data-only"]', '[data-value="all"]']],
        ['isolating and back', [`[data-maker="${rows[0].key}"]`]],
      ]) {
        const times = [];
        for (let i = 0; i < 13; i++) {
          times.push(
            await page.evaluate(async (selector) => {
              const gl = document.getElementById('deckgl-overlay').getContext('webgl2');
              const t0 = performance.now();
              document.querySelector(selector).click();
              await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
              gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); // waits for the GPU
              return performance.now() - t0;
            }, selectors[i % selectors.length]),
          );
          await sleep(150);
        }
        console.log(`  ${name}: click to the finished frame, ms`, JSON.stringify(quantiles(times.slice(1))));
      }
      await pageDone(page, 'at the display rate');

      // What a frame costs: the same page with the frame rate uncapped, so a frame
      // ends when its work does.
      const uncapped = await launch(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
      const fast = await open({ on: uncapped });
      const pan = quantiles(
        await fast.evaluate(async () => {
          const { camera, setView } = window.__chk;
          const from = camera();
          const out = [];
          let last = performance.now();
          for (let i = 0; i < 220; i++) {
            setView({ longitude: from.longitude + Math.sin(i / 10) * 30 });
            const now = await new Promise((r) => requestAnimationFrame(r));
            out.push(now - last);
            last = now;
          }
          setView(from);
          return out.slice(20);
        }),
      );
      console.log('  panning with no frame cap, ms a frame', JSON.stringify(pan));
      if (small) check('a panned frame fits in 16.7 ms (p90)', pan.p90 < 16.7, pan);
      await pageDone(fast, 'uncapped');
      await uncapped.close();
    }

    console.log(failures.length ? `\n${failures.length} failed:\n  ${failures.join('\n  ')}` : '\nall passed');
    console.log(`screenshots in ${OUT}`);
    if (failures.length) process.exitCode = 1;
  },
  { timeoutMs: 20 * 60_000, headless: !process.env.HEADED, args: ['--ignore-gpu-blocklist', ...GPU] },
);
