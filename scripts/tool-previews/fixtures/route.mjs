// Serves a manufacturer map fixture (makers-map.mjs) to a Playwright page or
// context by intercepting its requests. No server, and no product code knows.
import fs from 'node:fs';
import path from 'node:path';

export const MAP_URL = 'https://api-iot.heliumtools.org/v1/iot/makers/map';
const HEX_URL = 'https://api-iot.heliumtools.org/v1/gateways/hex/';
export const CORS = { 'access-control-allow-origin': '*' };

const readBuild = (dir) => ({
  index: JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')),
  bytes: fs.readFileSync(path.join(dir, 'active.bin')),
});

/**
 * Answer the map's index and file from `dir`. Install it before page.goto().
 * Everything else, reads of a clicked cell included, goes to the live API, whose
 * rows won't match the fixture's dots: that is the "this list can differ" case.
 *   failFileOnce  the first read of the file answers 404, as a retired build's
 *                 does. With `nextDir` that build is retired for good: the index
 *                 names nextDir's from then on. (The two need different --build ids.)
 *   nextDir       the build that replaces `dir`'s
 *   hexRows       clicked cells answered here too: { [h3]: rows }, or a function
 *                 (h3) => rows; undefined for a cell leaves it to the live API
 * Returns { requests }, the intercepted paths in order.
 */
export async function serveFixture(page, dir, { failFileOnce = false, nextDir, hexRows } = {}) {
  let build = readBuild(dir);
  const next = nextDir ? readBuild(nextDir) : null;
  let failing = failFileOnce;
  const requests = [];
  const json = (route, status, data, cache = 'no-store') =>
    route.fulfill({ status, headers: { ...CORS, 'cache-control': cache, 'content-type': 'application/json' }, body: JSON.stringify(data) });

  // One handler for both URLs: the index is the exact path, a file is below it.
  await page.route((url) => url.href.startsWith(MAP_URL), (route) => {
    const { pathname } = new URL(route.request().url());
    requests.push(pathname);
    if (MAP_URL.endsWith(pathname)) return json(route, 200, build.index, 'public, max-age=60, s-maxage=300');
    if (failing) {
      failing = false;
      if (next) build = next;
      return json(route, 404, { error: 'Not found' });
    }
    if (!build.index.files.active.some((f) => f.url === pathname)) return json(route, 404, { error: 'Not found' });
    return route.fulfill({
      status: 200,
      headers: { ...CORS, 'cache-control': 'public, max-age=31536000, immutable', 'content-type': 'application/octet-stream' },
      body: build.bytes,
    });
  });

  if (hexRows) {
    await page.route((url) => url.href.startsWith(HEX_URL), (route) => {
      const { pathname } = new URL(route.request().url());
      const h3 = pathname.slice(pathname.lastIndexOf('/') + 1);
      const rows = typeof hexRows === 'function' ? hexRows(h3) : hexRows[h3];
      if (!rows) return route.fallback();
      requests.push(pathname);
      return json(route, 200, rows);
    });
  }
  return { requests };
}
