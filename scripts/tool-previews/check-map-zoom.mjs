// Headless check of the zoom buttons on the three deck.gl maps whose camera is
// lib/useMapCamera.js behind a larger page: /hotspot-map, the Wallet Dashboard's
// fleet map, and /multi-gateway's map window. Live data, no server, no wallet
// connection, nothing written: the pages make reads only (one is a POST,
// /hotspot-map/resolve).
//
//   BASE=https://heliumtools.org node check-map-zoom.mjs                 # the deployed site
//   (cd ../../pages/public && npx vite build --outDir <dist>)
//   BASE=https://heliumtools.org DIST=<dist> node check-map-zoom.mjs     # a build, from disk
//   ... node check-map-zoom.mjs fleet-map multi-gateway                  # some of them
//
// Wallets: `iotOnly` (about 26 Hotspots) on the Hotspot Map; `single` (one IoT Hotspot) on
// the fleet map. A fleet with no Mobile Hotspot never starts the Mobile activity
// engine, so none of its downloads are made and none need answering here.
// The map window opens with the page's own M key: it has no button for it.
//
// deck.gl owns these cameras, so a control that talks to MapLibre does nothing:
// every check reads the camera deck.gl draws and the zoom the basemap shows. Exits 1
// on any failure and writes screenshots to out/map-zoom/ (OUT_DIR overrides it):
// look at them, the control's look is not checked here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, BASE, MAP_PROBE, SHARP_DECK, WALLETS } from './lib.mjs';

const OUT = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : fileURLToPath(new URL('./out/map-zoom/', import.meta.url));
const MAX_ZOOM = 20;
const AWAY = { longitude: 134, latitude: -25, zoom: 5, pitch: 0, bearing: 0 }; // from every Hotspot the pages move to
const SETTLE = 600; // a button's 200 ms ease, and room for a slow frame
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
let where = '';
function check(what, ok, detail = '') {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${what}  (${detail})`);
  if (!ok) failures.push(`${where}: ${what}`);
}
const near = (a, b, by = 0.01) => Math.abs(a - b) <= by;
const same = (a, b, by = 1e-6) => ['longitude', 'latitude', 'zoom'].every((k) => near(a[k], b[k], by));
const show = (c) => `${c.longitude.toFixed(4)}, ${c.latitude.toFixed(4)}, zoom ${c.zoom.toFixed(2)}`;
// Which try a case was judged on, given why each one before it was missed.
const MAX_TRIES = 5;
const tryOf = (missed) => `try ${missed.length + 1}${missed.length ? `, after: ${missed.join('; ')}` : ''}`;
const noTry = (missed) => `${missed.length} tries: ${missed.join('; ')}`;

// Each map: `open` leaves it loaded and still; `move(page, i)` starts a camera move
// the page makes by itself, in under `moveMs`, to a different place for i = 0 and 1.
const HOTSPOT_ROW = '.overflow-y-auto > button:visible';
const MAPS = {
  'hotspot-map': {
    compass: true,
    moveMs: 800,
    box: '#deckgl-wrapper',
    async open(page) {
      await page.goto(`${BASE}/hotspot-map`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Wallet', exact: true }).filter({ visible: true }).click();
      await page.locator('input[placeholder^="Af2uu"]:visible').fill(WALLETS.iotOnly);
      await page.getByRole('button', { name: 'Search Wallet' }).filter({ visible: true }).click();
      await page.getByRole('button', { name: /^Add \d+ to Map$/ }).filter({ visible: true }).click();
      await page.waitForFunction(() => window.__map.deck()?.props.layers.find((l) => l.id === 'hotspots')?.props.data.length, null, { timeout: 60000 });
      await sleep(1500); // the fit to them
    },
    async move(page, i) {
      const back = page.getByRole('button', { name: 'Back to list' }).filter({ visible: true });
      if (await back.count()) await back.click(); // the phone's sheet: the list gives way to the card
      const rows = page.locator(HOTSPOT_ROW).filter({ hasText: /-?\d+\.\d{4},/ });
      if (!(await rows.count())) await page.getByText('Tap to expand').click();
      await rows.nth(i).click();
    },
  },
  'fleet-map': {
    compass: false,
    moveMs: 700,
    box: '#deckgl-wrapper',
    async open(page, { hold } = {}) {
      if (hold) await page.route('**/wallet-dashboard/fleet*', async (route) => { await hold; await route.fallback(); });
      await page.goto(`${BASE}/wallet-dashboard/${WALLETS.single}`, { waitUntil: 'domcontentloaded' });
      await page.locator('#deckgl-wrapper').waitFor();
      await page.locator('#deckgl-wrapper').evaluate((el) => el.scrollIntoView({ block: 'center' }));
      if (!hold) await this.fitted(page);
    },
    async fitted(page) {
      await page.waitForFunction(() => window.__map.deck()?.props.layers.find((l) => l.id === 'fleet')?.props.data.length, null, { timeout: 60000 });
      await sleep(1200);
    },
  },
  'multi-gateway': {
    compass: true,
    moveMs: 0, // its fly-to is a jump
    box: '#deckgl-wrapper',
    async open(page) {
      await page.goto(`${BASE}/multi-gateway`, { waitUntil: 'domcontentloaded' });
      await page.locator('tbody tr').nth(1).waitFor({ timeout: 60000 }); // the live gateway list
      await sleep(500);
      await page.keyboard.press('m');
      await page.getByRole('heading', { name: 'Gateway Locations' }).waitFor();
    },
    async move(page, i) {
      const rows = page.locator('.overflow-y-auto > button').filter({ hasText: /-?\d+\.\d{5}, / });
      // Two gateways that are not at one site: the first and the last located.
      await (i ? rows.last() : rows.first()).click();
    },
  },
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MAPS);
for (const name of wanted) if (!MAPS[name]) throw new Error(`unknown map ${name}: use ${Object.keys(MAPS).join(', ')}`);

await run(
  async ({ newPage }) => {
    fs.mkdirSync(OUT, { recursive: true });

    const camera = (page) => page.evaluate(() => window.__map.camera());
    const setView = async (page, view) => {
      await page.evaluate((v) => window.__map.setView(v), view);
      await sleep(300);
    };
    /** The map at AWAY, or what a case that starts there says when it is not. */
    const placeAway = async (page) => {
      await setView(page, AWAY);
      const at = await camera(page);
      return same(at, AWAY) ? null : `the map was put at ${show(AWAY)} and is at ${show(at)}`;
    };
    const button = (page, name) => page.getByRole('button', { name, exact: true });
    const boxOf = (page, name) => button(page, name).boundingBox({ timeout: 5000 });

    async function open(name, { phone, theme = 'light', ...how }) {
      const page = await newPage({
        colorScheme: theme,
        ...(phone && { width: 390, height: 844 }),
        initScript: `${SHARP_DECK}\n${MAP_PROBE}`,
        context: phone && { isMobile: true, hasTouch: true },
      });
      page.setDefaultTimeout(20000);
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(String(e)));
      page.on('console', (m) => { if (m.type() === 'error') page.errors.push(`${m.text()} ${m.location().url.split('?')[0]}`); });
      await MAPS[name].open(page, how);
      // The Deck is asked if it is ready first: it has no device before the page's load
      // event, and until then getViewports() throws, which would end the wait.
      // The probe finds the basemap only once the page has drawn it twice.
      await page.waitForFunction(() => window.__map.deck()?.isInitialized && window.__map.deck().getViewports().length && (window.__map.map() || window.__map.setView({}))?.isStyleLoaded(), null, { timeout: 60000 });
      return page;
    }

    /** Zoomed `by` levels about the same center, turned and tilted as before, with the basemap under the dots. */
    async function moved(page, what, from, by) {
      const now = await camera(page);
      const basemap = await page.evaluate(() => window.__map.map().getZoom());
      const still = near(now.longitude, from.longitude, 1e-6) && near(now.latitude, from.latitude, 1e-6);
      const held = near(now.pitch, from.pitch) && near(now.bearing, from.bearing);
      check(what, near(now.zoom - from.zoom, by) && near(basemap, now.zoom) && still && held, `zoom ${from.zoom.toFixed(2)} to ${now.zoom.toFixed(2)}, basemap ${basemap.toFixed(2)}${still ? '' : ', center moved'}${held ? '' : ', turned or tilted'}`);
      return now;
    }
    // At the button's place on the screen, so something lying over it is found out.
    async function press(page, name, n = 1, phone = false) {
      const at = await boxOf(page, name);
      for (let i = 0; i < n; i++) {
        const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
        await (phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
        await sleep(40);
      }
    }
    async function dragMap(page, box, options) {
      const at = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
      await page.mouse.move(...at(0.7, 0.4));
      await page.mouse.down(options);
      // At a hand's pace: moves that all land inside one frame of an ease are lost to it.
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(...at(0.7 - (0.15 * i) / 8, 0.4 - (0.1 * i) / 8));
        await sleep(30);
      }
      await sleep(200); // held still, so there is no inertia
      await page.mouse.up(options);
      await sleep(SETTLE);
    }

    // The camera of every frame from here on, for a click made while the map moves.
    const record = (page) => page.evaluate(() => {
      window.__frames = [];
      const tick = () => { window.__frames?.push(window.__map.camera()); if (window.__frames) requestAnimationFrame(tick); };
      tick();
    });
    const recorded = (page) => page.evaluate(() => { const f = window.__frames; window.__frames = null; return f; });

    async function exercise(name, phone) {
      const map = MAPS[name];
      const page = await open(name, { phone });
      const shot = (what) => page.screenshot({ path: path.join(OUT, `${name}-${phone ? 'phone' : 'desktop'}-${what}.png`) });
      const click = (what, n) => press(page, what, n, phone);
      const measure = () => page.locator(map.box).boundingBox();
      let box = await measure();
      await shot('loaded');

      // The control itself.
      const names = ['Zoom in', 'Zoom out'];
      const sizes = await Promise.all(names.map((n) => boxOf(page, n)));
      check('one "Zoom in" and one "Zoom out", + over -', (await button(page, names[0]).count()) === 1 && (await button(page, names[1]).count()) === 1 && sizes[0].y < sizes[1].y, sizes.map((b) => `${b.x},${b.y}`).join(' / '));
      if (phone) check('each is at least 44 px', sizes.every((b) => b.width >= 44 && b.height >= 44), sizes.map((b) => `${b.width}x${b.height}`).join(', '));
      check('both inside the map', sizes.every((b) => b.x >= box.x && b.y >= box.y && b.x + b.width <= box.x + box.width && b.y + b.height <= box.y + box.height), JSON.stringify(box));
      const old = await page.locator('.maplibregl-ctrl-group:visible, .maplibregl-ctrl-top-right > *:visible, .maplibregl-ctrl-top-left > *:visible').count();
      check("nothing of MapLibre's own zoom control", old === 0, `${old} found`);

      // Clicks, by pointer or finger.
      await setView(page, { ...AWAY, pitch: 20, bearing: 30 });
      let at = await camera(page);
      await click('Zoom in', 4);
      await sleep(SETTLE);
      at = await moved(page, `four quick ${phone ? 'taps' : 'clicks'} on + zoom in four levels, turned and tilted as it was`, at, 4);
      await click('Zoom out');
      await sleep(SETTLE);
      at = await moved(page, 'one on - zooms out one', at, -1);

      // By keyboard.
      await setView(page, AWAY);
      at = await camera(page);
      await button(page, 'Zoom in').focus();
      await page.keyboard.press('Enter');
      await sleep(SETTLE);
      at = await moved(page, 'Enter on + zooms in one level', at, 1);
      await page.keyboard.press('Tab');
      const next = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
      check('Tab goes on to -', next === 'Zoom out', next);
      await page.keyboard.press('Space');
      await sleep(SETTLE);
      at = await moved(page, 'Space on - zooms out one', at, -1);

      // The user's own move ends what the buttons were doing. Each starts while a
      // click's ease still runs, or its goal still stands.
      await click('Zoom in', 2);
      await dragMap(page, box);
      let left = await camera(page);
      check('a drag moves the map', !near(left.longitude, at.longitude, 0.001), show(left));
      await click('Zoom in');
      await sleep(SETTLE);
      await moved(page, 'after a drag, + counts from where it left the map', left, 1);
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.35);
      await page.mouse.wheel(0, 300);
      await sleep(SETTLE);
      const wheeled = await camera(page);
      check('the wheel zooms the map', wheeled.zoom < left.zoom + 0.9, show(wheeled));
      await click('Zoom out');
      await sleep(SETTLE);
      await moved(page, 'after the wheel, - counts from there', wheeled, -1);
      await notchBehindFrame(page, box, click);
      await notchDuringEase(page, measure, click);
      box = await measure(); // a notch the map did not take can have scrolled the page
      await deadDoubleClick(page, box, click);

      // The page's own move does too.
      if (map.move) {
        await setView(page, AWAY);
        await click('Zoom in', 2);
        await map.move(page, 0);
        await sleep(map.moveMs + SETTLE);
        left = await camera(page);
        check("the page's own move goes somewhere else", !near(left.longitude, AWAY.longitude, 30), show(left));
        await shot('moved');
        await click('Zoom out');
        await sleep(SETTLE);
        await moved(page, 'after it, - counts from where it ended', left, -1);

        // And while it runs: the click stops it, one level in from the frame it was on.
        await setView(page, AWAY);
        await click('Zoom in', 2);
        await sleep(SETTLE);
        const start = await camera(page);
        await map.move(page, 1);
        await record(page);
        await sleep(map.moveMs * 0.35);
        await click('Zoom in');
        await sleep(map.moveMs + SETTLE);
        const end = await camera(page);
        if (map.moveMs) midway(start, end, await recorded(page));
        else {
          await recorded(page);
          await map.move(page, 1);
          await sleep(300);
          await moved(page, 'a click right after it counts from there too', await camera(page), 0);
          check('and not from the older click', near(end.zoom, (await camera(page)).zoom + 1) && near(end.longitude, (await camera(page)).longitude), show(end));
        }
      }

      // Upright again.
      const north = button(page, 'Reset north');
      await setView(page, AWAY);
      check('no "Reset north" while north is up', (await north.count()) === 0);
      if (phone) await setView(page, { bearing: 40, pitch: 30 });
      else await dragMap(page, box, { button: 'right' });
      const turned = await camera(page);
      check(phone ? 'the map turned by its onViewStateChange' : 'a right-button drag turns the map', Math.abs(turned.bearing) > 1, `bearing ${turned.bearing.toFixed(1)}, pitch ${turned.pitch.toFixed(1)}`);
      if (map.compass) {
        check('then it is there', (await north.count()) === 1);
        const after = await Promise.all(names.map((n) => boxOf(page, n)));
        check('and + and - have not moved', JSON.stringify(after) === JSON.stringify(sizes), after.map((b) => `${b.x},${b.y}`).join(' / '));
        const compass = await boxOf(page, 'Reset north');
        check('below them', compass.y >= after[1].y + after[1].height && (!phone || compass.height >= 44), JSON.stringify(compass));
        await shot('turned');
        await click('Reset north');
        await sleep(SETTLE);
        const up = await camera(page);
        check('a click turns the map upright and flat, and nothing else', near(up.bearing, 0, 1e-6) && near(up.pitch, 0, 1e-6) && near(up.zoom, turned.zoom) && near(up.longitude, turned.longitude, 1e-6) && near(up.latitude, turned.latitude, 1e-6), `${show(up)}, bearing ${up.bearing}, pitch ${up.pitch}`);
        check('and it is gone again', (await north.count()) === 0);
        await setView(page, { bearing: 40, pitch: 30 });
        await north.focus();
        await page.keyboard.press('Enter');
        await sleep(SETTLE);
        const focus = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
        check('by keyboard too, and the focus goes to -', (await north.count()) === 0 && focus === 'Zoom out', focus);
      } else check('no "Reset north" on this map, turned or not', (await north.count()) === 0);

      // The ends of the range: clicks past one are not saved up.
      await setView(page, { ...AWAY, zoom: MAX_ZOOM - 1.5 });
      at = await camera(page);
      await click('Zoom in', 4);
      await sleep(SETTLE);
      at = await moved(page, `the closest zoom, ${MAX_ZOOM}, holds`, at, 1.5);
      await click('Zoom out');
      await sleep(SETTLE);
      await moved(page, 'and one click leaves it', at, -1);
      await setView(page, { ...AWAY, latitude: 78, zoom: 4 });
      await click('Zoom out', 7);
      await sleep(SETTLE);
      const far = await camera(page);
      const basemap = await page.evaluate(() => { const m = window.__map.map(); const c = m.getCenter(); return { latitude: c.lat, zoom: m.getZoom() }; });
      const { height } = await page.locator(map.box).boundingBox(); // now: a card beside the fleet map can fill late and make the row taller
      const least = Math.max(0, Math.log2(height / 512));
      check('all the way out, the world fills the height and the dots stay on the basemap', near(far.zoom, least) && near(basemap.zoom, far.zoom) && near(basemap.latitude, far.latitude), `${show(far)}, basemap ${basemap.latitude.toFixed(4)}, zoom ${basemap.zoom.toFixed(2)}, least ${least.toFixed(2)}`);

      if (name === 'multi-gateway') await windowCloses(page);
      check('no console errors', page.errors.length === 0, page.errors.join(' | ').slice(0, 400));
      await page.context().close();
    }

    // A wheel notch right behind a frame of a button's ease, with React still to
    // render the frame: deck.gl has cleared the wheel's flags by the time it does, so
    // a hook that reads them late takes the notch for a frame and keeps the buttons'
    // goal. Nothing here waits for that order to come up by itself. A tap on what
    // deck.gl reports to the page sends the notch behind a real frame, then holds the
    // ease's later frames back until the page has drawn the notch: one that got in
    // first would overwrite it, and there would be no notch left to count from.
    // A try that never got that order is made again, not judged: on a stalled machine
    // the ease's first frame can be its last, and the old mistake would not show. That
    // React has not drawn the frame is checked before the notch goes out, not assumed.
    // A click that starts no ease is no missed try: the check fails there and then.
    async function notchBehindFrame(page, box, click) {
      const what = "a wheel notch lands right behind a frame of a button's ease, not drawn yet";
      const missed = [];
      let seen;
      do {
        if (missed.length) await sleep(SETTLE); // the missed try's ease
        const astray = await placeAway(page);
        if (astray) seen = { missed: astray };
        else {
          await tapNotch(page, box);
          await click('Zoom in');
          seen = await page.evaluate(() => window.__notch);
          if (seen.frame === null) { // the click did nothing, or its ease ran untapped
            await sleep(SETTLE);
            const at = await camera(page);
            if (near(at.zoom, AWAY.zoom, 1e-6)) {
              check(what, false, `the click on + started no ease, the map is still at ${show(at)}, ${tryOf(missed)}`);
              return;
            }
          }
        }
        if (seen.missed) missed.push(seen.missed);
      } while (seen.missed && missed.length < MAX_TRIES);
      const { frame, notch, held, released } = seen;
      check(what, !seen.missed && Boolean(notch), seen.missed ? noTry(missed) : `frame at zoom ${frame.toFixed(3)}, notch ${notch ? show(notch) : 'not reported'}, ${tryOf(missed)}`);
      if (seen.missed) return; // nothing to count from
      const left = await camera(page);
      check('it stands once the page has drawn it', released && same(left, notch), `${show(left)}; ${held} later ${held === 1 ? 'frame' : 'frames'} held back${released ? '' : ', never drawn'}`);
      await click('Zoom in');
      await sleep(SETTLE);
      await moved(page, 'and + counts from there, not from where the button was going', left, 1);
    }

    /** Sets the tap, for the next click on +. `window.__notch` resolves to what came of it, with the tap gone. */
    async function tapNotch(page, box) {
      await page.evaluate(([clientX, clientY, from, settle]) => {
        const { deck } = window.__map;
        const { props } = deck();
        const seen = { missed: 'no frame of the ease', frame: null, notch: null, held: 0, released: false };
        let real = props.onViewStateChange;
        let state = 'armed';
        const isFrame = ({ viewState, interactionState }) => Boolean(interactionState?.inTransition) && viewState.transitionDuration === undefined;
        const drawn = () => ['longitude', 'latitude', 'zoom'].every((k) => Math.abs(props.viewState[k] - seen.notch[k]) < 1e-9);
        let finish;
        let cap;
        const notch = () => {
          if (props.viewState.zoom === seen.frame) {
            seen.missed = 'the page drew the frame before the notch';
            finish();
            return;
          }
          seen.missed = null;
          clearTimeout(cap);
          cap = setTimeout(finish, 3000); // from here, however long the click and its first frame took
          state = 'notch';
          document.getElementById('deckgl-overlay').dispatchEvent(new WheelEvent('wheel', { deltaY: -240, clientX, clientY, bubbles: true, cancelable: true }));
          state = 'holding';
        };
        window.__notch = new Promise((resolve) => {
          finish = () => {
            clearTimeout(cap);
            clearInterval(poll);
            Object.defineProperty(props, 'onViewStateChange', { configurable: true, enumerable: true, writable: true, value: real });
            resolve(seen);
          };
          cap = setTimeout(finish, 3000);
          const release = () => {
            if (state !== 'holding' || !seen.notch || !drawn()) return;
            state = 'released';
            seen.released = true;
            clearTimeout(cap);
            clearInterval(poll);
            setTimeout(finish, settle);
          };
          // Looked for by the clock as well as at each report: a notch the page has
          // drawn ends the ease, and deck.gl then has nothing more to report.
          const poll = setInterval(release, 10);
          const tap = (change) => {
            const { longitude, latitude, zoom } = change.viewState;
            release();
            if (state === 'holding' && isFrame(change)) {
              seen.held++;
              return undefined;
            }
            if (state === 'notch' && !isFrame(change)) seen.notch = { longitude, latitude, zoom };
            // Not the ease's first report, still at its start: deck.gl makes that one
            // inside React's render, which leaves nothing pending behind it.
            if (state === 'armed' && isFrame(change) && zoom > from + 1e-6) {
              seen.frame = zoom;
              state = 'sending';
              if (zoom < from + 1 - 1e-6) queueMicrotask(notch); // after deck.gl's animation frame, before React's task
              else {
                seen.missed = "the ease's first frame was its last";
                queueMicrotask(finish);
              }
            }
            return real(change);
          };
          // An accessor, because every render of the page assigns this prop again.
          Object.defineProperty(props, 'onViewStateChange', { configurable: true, enumerable: true, get: () => tap, set: (next) => { real = next; } });
        });
      }, [box.x + box.width * 0.75, box.y + box.height * 0.4, AWAY.zoom, SETTLE]);
    }

    // The same with nothing held back. The ease's next frame usually overwrites the
    // notch before React has rendered it, and the ease runs to its end. The map did
    // that before it had these buttons, and either end is a pass: what matters is that
    // the next click counts from where the map came to rest.
    // deck.gl's own report of the notch says whether a transition was running. A notch
    // that did not reach the page, was not taken by deck.gl, or came before the press or
    // once the ease was over is a missed try, and so is a press that never reached +. A
    // press that had started no ease by the time the notch came fails at once.
    // "Kept" is at rest on the very camera deck.gl reported for the notch.
    async function notchDuringEase(page, measure, click) {
      const what = "a real wheel notch reaches deck.gl during a button's ease";
      const missed = [];
      let left;
      let still;
      let notch;
      let miss;
      do {
        miss = await placeAway(page);
        if (!miss) {
          await button(page, 'Zoom in').focus(); // before the map is measured: focus() can scroll the page
          const box = await measure(); // at each try: a notch deck.gl does not take can scroll the page
          await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.4);
          await recordNotch(page);
          // By keyboard, so the pointer stays over the map. Enter clicks as it goes down,
          // and the notch has to arrive inside a 200 ms ease: the key comes up after it,
          // so that only one round trip lies between the two.
          await page.keyboard.down('Enter');
          await page.mouse.wheel(0, -240);
          await page.keyboard.up('Enter');
          await sleep(SETTLE);
          left = await camera(page);
          still = false;
          for (let i = 0; i < 20 && !still; i++) {
            await sleep(150);
            const now = await camera(page);
            still = same(now, left, 1e-9);
            left = now;
          }
          const { pressed, wheel } = await page.evaluate(() => window.__reached.stop());
          notch = wheel?.notch;
          if (!pressed) miss = 'the press never reached +';
          else if (!wheel) miss = 'no wheel event reached the page';
          else if (!wheel.taken || !notch) miss = 'deck.gl did not take the notch';
          else if (!wheel.pressed) miss = 'the notch came before the press';
          else if (!wheel.eased && !notch.inTransition) {
            // Wherever the map is drawn. An ease that was over by then had been reported,
            // so `eased` tells it from none.
            check(what, false, `Enter on + started no ease, the map was at zoom ${wheel.zoom.toFixed(2)} when the notch came, ${tryOf(missed)}`);
            return;
          } else if (!notch.inTransition) miss = 'the notch came when the ease was over';
        }
        if (miss) missed.push(miss);
      } while (miss && missed.length < MAX_TRIES);
      check(what, !miss, miss ? noTry(missed) : tryOf(missed));
      if (miss) return; // nothing to judge
      const kept = same(left, notch);
      const dropped = same(left, { ...AWAY, zoom: AWAY.zoom + 1 });
      check('it leaves the map at rest, on the notch or where the button was going', still && (kept || dropped), `${show(left)}: the notch at ${show(notch)} was ${kept ? 'kept' : dropped ? 'dropped for the ease' : 'neither kept nor dropped for the ease'}${still ? '' : ', still moving'}`);
      await click('Zoom in');
      await sleep(SETTLE);
      await moved(page, 'and + counts from where it rests', left, 1);
    }

    /** Records the next press on + and the next wheel event, with what deck.gl reports for it. `window.__reached.stop()` returns them and takes the recorder off. */
    async function recordNotch(page) {
      await button(page, 'Zoom in').evaluate((plus) => {
        const { deck, camera } = window.__map;
        const { props } = deck();
        const seen = { pressed: false, eased: false, wheel: null };
        const listeners = new AbortController();
        const once = { once: true, signal: listeners.signal };
        let real = props.onViewStateChange;
        let dispatching = false;
        const tap = (change) => {
          const { viewState: { longitude, latitude, zoom }, interactionState } = change;
          const inTransition = Boolean(interactionState?.inTransition); // now: deck.gl goes on writing to that object
          if (dispatching) seen.wheel.notch ??= { longitude, latitude, zoom, inTransition };
          else if (inTransition) seen.eased = true;
          return real(change);
        };
        const stop = () => {
          if (listeners.signal.aborted) return seen; // the timer has been: the page's handler is back
          clearTimeout(cap);
          listeners.abort();
          Object.defineProperty(props, 'onViewStateChange', { configurable: true, enumerable: true, writable: true, value: real });
          return seen;
        };
        const cap = setTimeout(stop, 30000); // if nobody reads it: a try sleeps 4 s at most
        // An accessor, because every render of the page assigns this prop again.
        Object.defineProperty(props, 'onViewStateChange', { configurable: true, enumerable: true, get: () => tap, set: (next) => { real = next; } });
        plus.addEventListener('click', () => { seen.pressed = true; }, once);
        // On the window, one before deck.gl's own listener and one after it. deck.gl
        // cancels the wheel events it acts on.
        window.addEventListener('wheel', () => {
          seen.wheel = { pressed: seen.pressed, eased: seen.eased, taken: false, zoom: camera().zoom, notch: null };
          dispatching = true;
        }, { ...once, capture: true });
        window.addEventListener('wheel', (e) => {
          dispatching = false;
          seen.wheel.taken = e.defaultPrevented;
        }, once);
        window.__reached = { stop };
      });
    }

    // A double-click that can zoom no closer starts no transition, and deck.gl then
    // keeps calling the map zoomed by the user until some transition ends.
    async function deadDoubleClick(page, box, click) {
      await setView(page, { ...AWAY, zoom: MAX_ZOOM });
      const from = await camera(page);
      await page.mouse.dblclick(box.x + box.width * 0.6, box.y + box.height * 0.4);
      await sleep(SETTLE);
      const at = await camera(page);
      check('a double-click at the closest zoom changes nothing', near(at.zoom, from.zoom), show(at));
      await click('Zoom out', 4);
      await sleep(SETTLE);
      await moved(page, 'after it, four quick ones on - still zoom out four levels', at, -4);
    }

    /** `end` is one level in from a frame of the move, and that frame was between its ends. */
    function midway(start, end, frames) {
      const from = frames.find((f) => near(f.zoom + 1, end.zoom, 0.02) && near(f.longitude, end.longitude, 1e-6) && near(f.latitude, end.latitude, 1e-6));
      const onTheWay = from && !near(from.longitude, start.longitude, 0.01);
      check('a click while it runs counts from the frame it was on, not from the older click', Boolean(onTheWay), `older click at ${show(start)}; frame ${from ? show(from) : 'not found'}; now ${show(end)}`);
    }

    // The window's own ways out, with the control inside it.
    async function windowCloses(page) {
      const title = page.getByRole('heading', { name: 'Gateway Locations' });
      check("the control's clicks left the window open", (await title.count()) === 1);
      await page.keyboard.press('Escape');
      await sleep(200);
      check('Escape closes it', (await title.count()) === 0);
      await page.keyboard.press('m');
      await title.waitFor();
      await page.mouse.click(5, 5);
      await sleep(200);
      check('and so does a click on the backdrop', (await title.count()) === 0);
    }

    // The fleet map moves by itself once, when the Hotspots arrive: held back, so that
    // the buttons are used before that move, during it and after it.
    async function fleetFit(phone) {
      const map = MAPS['fleet-map'];
      let release;
      const page = await open('fleet-map', { phone, hold: new Promise((resolve) => { release = resolve; }) });
      const click = (what, n) => press(page, what, n, phone);
      const first = await camera(page);
      await click('Zoom in', 2);
      await sleep(SETTLE);
      const start = await moved(page, 'before the Hotspots are in, + works', first, 2);
      await record(page);
      release();
      await page.waitForFunction((z) => window.__map.camera().zoom > z + 0.5, start.zoom, { timeout: 60000, polling: 'raf' });
      await click('Zoom in');
      await sleep(map.moveMs + SETTLE);
      midway(start, await camera(page), await recorded(page));
      await page.context().close();

      const again = await open('fleet-map', { phone, hold: new Promise((resolve) => { release = resolve; }) });
      const before = await camera(again);
      await press(again, 'Zoom out', 1, phone);
      release();
      await map.fitted(again);
      const fitted = await camera(again);
      check('the fit to the Hotspots runs', near(fitted.zoom, 12) && !near(fitted.longitude, before.longitude, 1), show(fitted));
      await press(again, 'Zoom out', 1, phone);
      await sleep(SETTLE);
      await moved(again, 'after it, - counts from where it ended', fitted, -1);

      // A selected Hotspot: the buttons are not a click on the map, which would deselect it.
      await setView(again, { ...fitted, pitch: 0, bearing: 0 });
      const box = await again.locator(map.box).boundingBox();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await (phone ? again.touchscreen.tap(x, y) : again.mouse.click(x, y));
      const panel = again.locator('[data-map-panel]');
      await panel.waitFor();
      await sleep(1500);
      const at = await camera(again);
      await press(again, 'Zoom in', 1, phone);
      await sleep(SETTLE);
      await moved(again, 'with a Hotspot selected, + works', at, 1);
      check('and it stays selected', (await panel.count()) === 1);
      const [p, minus] = [await panel.boundingBox(), await boxOf(again, 'Zoom out')];
      check("its panel is clear of the buttons", p.y >= minus.y + minus.height || p.x + p.width <= minus.x, `panel ${JSON.stringify(p)}, - ${JSON.stringify(minus)}`);
      await again.screenshot({ path: path.join(OUT, `fleet-map-${phone ? 'phone' : 'desktop'}-selected.png`) });
      check('no console errors', again.errors.length === 0, again.errors.join(' | ').slice(0, 400));
      await again.context().close();
    }

    for (const name of wanted) {
      for (const phone of [false, true]) {
        for (const part of [exercise, ...(name === 'fleet-map' ? [(_, p) => fleetFit(p)] : [])]) {
          where = `${name}, ${phone ? 'phone' : 'desktop'}`;
          console.log(`\n${where}`);
          await part(name, phone).catch((e) => check('ran to its end', false, String(e?.message || e).split('\n').slice(0, 2).join(' ')));
        }
      }
    }

    console.log(failures.length ? `\n${failures.length} failed:\n  ${failures.join('\n  ')}` : '\nall passed');
    if (failures.length) process.exitCode = 1;
  },
  { timeoutMs: 900000 },
);
