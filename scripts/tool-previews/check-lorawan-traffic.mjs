// Headless check of /lorawan-traffic's zoom buttons, on the live data. No server:
// the built site comes from disk (lib.mjs DIST); the page makes only GETs.
//
//   (cd ../../pages/public && npx vite build --outDir <dist>)
//   DIST=<dist> node check-lorawan-traffic.mjs
//
// deck.gl owns that page's camera, so a control that talks to MapLibre does
// nothing: every check reads the zoom deck.gl draws and the one the basemap shows.
// Exits 1 on any failure and writes screenshots to out/lorawan-traffic/ (OUT_DIR
// overrides it): look at them, the control's place and look are not checked here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, BASE, MAP_PROBE, SHARP_DECK } from './lib.mjs';

const OUT = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : fileURLToPath(new URL('./out/lorawan-traffic/', import.meta.url));
const FILES = '**/v1/iot/utilization/oui/*.geojson*';
const EUROPE = { longitude: 8, latitude: 48, zoom: 5 };
const MAX_ZOOM = 20;

const failures = [];
function check(what, ok, detail = '') {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}  (${detail})`);
  if (!ok) failures.push(what);
}
const near = (a, b, by = 0.01) => Math.abs(a - b) <= by;

await run(
  async ({ newPage, sleep }) => {
    fs.mkdirSync(OUT, { recursive: true });

    /** The page with every operator in and framed, or, with `hold`, still waiting for its files. */
    async function open({ theme = 'light', phone = false, reduced = false, hold } = {}) {
      const page = await newPage({
        colorScheme: theme,
        ...(phone && { width: 390, height: 844 }),
        initScript: `${SHARP_DECK}\n${MAP_PROBE}`,
        context: { ...(phone && { isMobile: true, hasTouch: true }), reducedMotion: reduced ? 'reduce' : 'no-preference' },
      });
      page.setDefaultTimeout(20000);
      if (hold) await page.route(FILES, async (route) => { await hold; await route.fallback(); });
      await page.goto(`${BASE}/lorawan-traffic`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__map.deck() && window.__map.map()?.isStyleLoaded(), null, { timeout: 60000 });
      if (!hold) await loaded(page, phone);
      return page;
    }
    async function loaded(page, phone) {
      const done = phone ? page.getByText(/^[\d,]+ Hotspots shown, 30d$/) : page.getByText(/^Showing \d+ of \d+ operators$/).first();
      await done.waitFor({ timeout: 90000 });
      await page.waitForFunction(() => !/Loading operators/.test(document.body.innerText), null, { timeout: 180000 });
      await sleep(1200); // the framing's own move
    }
    const camera = (page) => page.evaluate(() => window.__map.camera());
    const setView = async (page, view) => {
      await page.evaluate((v) => window.__map.setView(v), view);
      await sleep(300);
    };
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
    /** Zoomed `by` levels about the same center, with the basemap still under the dots. */
    async function moved(page, what, from, by) {
      const now = await camera(page);
      const basemap = await page.evaluate(() => window.__map.map().getZoom());
      const still = near(now.longitude, from.longitude) && near(now.latitude, from.latitude);
      check(what, near(now.zoom - from.zoom, by) && near(basemap, now.zoom) && still, `zoom ${from.zoom.toFixed(2)} to ${now.zoom.toFixed(2)}, basemap ${basemap.toFixed(2)}${still ? '' : ', center moved'}`);
      return now;
    }
    // At the button's place on the screen, so something lying over it is found out.
    async function press(page, name, n, hit) {
      const at = await button(page, name).boundingBox();
      for (let i = 0; i < n; i++) {
        await hit(at.x + at.width / 2, at.y + at.height / 2);
        await sleep(40);
      }
    }
    const clicks = (page, name, n) => press(page, name, n, (x, y) => page.mouse.click(x, y));
    const taps = (page, name, n) => press(page, name, n, (x, y) => page.touchscreen.tap(x, y));

    for (const theme of ['light', 'dark']) {
      console.log(`\ndesktop, ${theme}`);
      const page = await open({ theme });
      await shot(page, `desktop-${theme}`);
      await setView(page, EUROPE);
      // With a clicked spot's card at its tallest: it leaves the buttons free, and they are not a click on the map.
      const box = await page.locator('#deckgl-wrapper').boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const card = page.locator('[class*="w-[360px]"]');
      await card.waitFor();
      let at = await camera(page);
      await clicks(page, 'Zoom in', 4);
      await sleep(600);
      at = await moved(page, 'four quick clicks on + zoom in four levels', at, 4);
      await clicks(page, 'Zoom out', 1);
      await sleep(600);
      at = await moved(page, 'a click on - zooms out one', at, -1);
      const { height } = await card.boundingBox();
      check('beside a full-height card, which stays open', height > box.height - 90, `${height} px of ${box.height}`);
      await shot(page, `desktop-${theme}-card`);

      // By keyboard: Tab reaches each, Enter and Space press them, the focus shows.
      await button(page, 'Zoom in').focus();
      await page.keyboard.press('Tab');
      const next = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
      check('Tab goes from one button to the other', next === 'Zoom out', next);
      await page.keyboard.press('Shift+Tab');
      await sleep(400); // the ring fades in
      const shadows = await Promise.all(['Zoom in', 'Zoom out'].map((name) => button(page, name).evaluate((el) => getComputedStyle(el).boxShadow)));
      check('the focused button shows it', shadows[0] !== shadows[1] && /px 2px/.test(shadows[0]), shadows[0]);
      await shot(page, `desktop-${theme}-focus`);
      await page.keyboard.press('Enter');
      await sleep(600);
      at = await moved(page, 'Enter on + zooms in one level', at, 1);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      await sleep(600);
      at = await moved(page, 'Space on - zooms out one', at, -1);

      // The user's own move ends what the buttons were doing: the next click starts from there.
      await clicks(page, 'Zoom in', 2);
      await page.mouse.move(900, 500);
      await page.mouse.down();
      await page.mouse.move(700, 420, { steps: 6 });
      await sleep(200); // held still, so there is no inertia
      await page.mouse.up();
      await sleep(600);
      at = await camera(page);
      await clicks(page, 'Zoom in', 1);
      await sleep(600);
      at = await moved(page, 'after a drag, + zooms from where it left the map', at, 1);
      await page.mouse.move(900, 500);
      await page.mouse.wheel(0, 300);
      await sleep(600);
      at = await camera(page);
      await clicks(page, 'Zoom out', 1);
      await sleep(600);
      await moved(page, 'and after the wheel, - does', at, -1);

      // The ends of the range: clicks past one are not saved up.
      await setView(page, { ...EUROPE, zoom: MAX_ZOOM - 1.5 });
      at = await camera(page);
      await clicks(page, 'Zoom in', 4);
      await sleep(600);
      at = await moved(page, 'the closest zoom holds', at, 1.5);
      await clicks(page, 'Zoom out', 1);
      await sleep(600);
      await moved(page, 'and one click leaves it', at, -1);
      await page.context().close();
    }

    console.log('\nreduced motion');
    const calm = await open({ reduced: true });
    await setView(calm, EUROPE);
    const before = await camera(calm);
    // Every zoom the map draws from here on: an instant change has no step between.
    await calm.evaluate(() => {
      window.__zooms = new Set();
      const tick = () => { window.__zooms.add(window.__map.camera().zoom); requestAnimationFrame(tick); };
      tick();
    });
    await clicks(calm, 'Zoom in', 1);
    await sleep(500);
    await moved(calm, '+ zooms in one level', before, 1);
    const zooms = await calm.evaluate(() => [...window.__zooms]);
    check('at once', zooms.length === 2, zooms.join(', '));
    // Out to the whole world from the far north: the map may not show past its edge.
    await setView(calm, { longitude: 8, latitude: 78, zoom: 4 });
    await clicks(calm, 'Zoom out', 6);
    await sleep(500);
    const [far, basemap] = await calm.evaluate(() => { const c = window.__map.map().getCenter(); return [window.__map.camera(), { latitude: c.lat, zoom: window.__map.map().getZoom() }]; });
    check('zoomed all the way out, the dots stay on the basemap', far.zoom < 2 && near(far.zoom, basemap.zoom) && near(far.latitude, basemap.latitude), JSON.stringify({ far, basemap }));
    await calm.context().close();

    console.log('\nwhile the operators load');
    let release;
    const early = await open({ hold: new Promise((resolve) => { release = resolve; }) });
    await button(early, 'Zoom in').waitFor();
    const first = await camera(early);
    await clicks(early, 'Zoom in', 2);
    await sleep(600);
    const chosen = await moved(early, '+ works', first, 2);
    release();
    await loaded(early, false);
    await moved(early, 'and the map is not framed again over it', chosen, 0);
    await early.context().close();

    for (const theme of ['light', 'dark']) {
      console.log(`\nphone, ${theme}`);
      const page = await open({ theme, phone: true });
      await shot(page, `phone-${theme}`);
      await setView(page, EUROPE);
      let at = await camera(page);
      await taps(page, 'Zoom in', 4);
      await sleep(600);
      at = await moved(page, 'four taps on + zoom in four levels', at, 4);
      await taps(page, 'Zoom out', 1);
      await sleep(600);
      await moved(page, 'a tap on - zooms out one', at, -1);
      const sizes = await Promise.all(['Zoom in', 'Zoom out'].map((name) => button(page, name).boundingBox()));
      check('each is at least 44 px', sizes.every((b) => b.width >= 44 && b.height >= 44), sizes.map((b) => `${b.width}x${b.height}`).join(', '));
      await page.context().close();
    }

    console.log(failures.length ? `\n${failures.length} failed:\n  ${failures.join('\n  ')}` : '\nall passed');
    if (failures.length) process.exitCode = 1;
  },
  { timeoutMs: 600000 },
);
