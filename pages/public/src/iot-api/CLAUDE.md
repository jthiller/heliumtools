# Helium IoT API docs

Live documentation at `/iot-api` for the public Helium IoT API, `https://api-iot.heliumtools.org`. Frontend-only: no worker endpoint, no wallet, no `SolanaProvider`. The API itself is `helium-iot-service`, a separate **private** repo, so this page is the only public reference for it. That repo's `docs/API.md` is the source this page is kept true to.

The page's point is that a reader sees what an endpoint returns before reading a field table: every sample is a real request made from the reader's browser when its section scrolls into view, drawn as a map, chart or card, with the JSON behind it one click away.

## Language (owner's rule, shared with `/lorawan-traffic`)

- The API says "gateways"; prose says Hotspots. Field names stay as the API spells them.
- An operator is introduced as an operator, with its OUI number never dropped. The API returns numbers only; names shown come from Helium's well-known list (`lib/wellKnownOuis.js`) and the page says so.
- "Active" always carries its meaning: connected to the Helium Packet Router during the most recent reported day. Never "online".
- No em dashes in copy.

## Files

- `reference.js`: the whole reference as plain data (no React, no fetch). `GROUPS` holds every endpoint: path, parameters with sample defaults, notes, response fields and which renderer draws it. Also `BASICS`, `CADENCE`, `STATUS_CODES`, `buildPath`, `defaultValues`. The page and the `get-iot-api-reference` agent tool both read it, so they cannot describe two APIs.
- `IotApiDocs.jsx`: the page. `Playground` (parameter inputs, Run, the request line, status / time / size / cache headers, the renderer, the trimmed JSON), `EndpointSection`, `AreaExample` (the worked example), the side nav, the live strip at the top.
- `visuals.jsx`: one renderer per endpoint, registered in `VISUALS` by the `visual` key in `reference.js`.
- `SampleMap.jsx`: the MapLibre map every renderer uses (below).
- `area.js`: the "active Hotspots in a bounding box" scan, CSV export and presets. Pure (the fetcher is injected), tested in `area.test.js`.
- `client.js`: `callApi` (a raw GET that returns status, timing, headers and parsed body), `fetchHexHotspots`, `trimForDisplay`.
- `webmcpTools.js`: the page's agent tools.

`lib/iotStatusApi.js` is the client the other tools use; it normalizes responses. This page deliberately does not use it: docs show what came back as it came back.

## Adding or changing an endpoint

1. Add or edit its entry in `reference.js` (`GROUPS`). `id` is its anchor and its key for cross-sample links; `params[].default` is what runs on scroll, so pick a value that returns something worth looking at.
2. If it needs a new picture, add a renderer to `visuals.jsx` and register it in `VISUALS`. A renderer gets `{ data, status, values, endpoint, send, rerun }` and must return a short `Note` for its empty, 404 and unpublished answers, because those are documented behavior too.
3. Check it against the live API. The page is its own test: a wrong claim sits next to the response that contradicts it.

## Samples

- A sample runs once when it first comes within 200px of the screen (`useFirstSight`), then on Run. Every request is a GET the edge caches for 5 minutes, so scrolling the page costs the service little.
- `send(endpointId, values)` (from `SamplesContext`) hands values to another sample, runs it and scrolls to it: "Look up" on a search result, a click on a tile hex, "History" on an operator row. `rerun(values)` re-runs the same sample (the coverage map's click).
- The defaults are central London (`SAMPLE` in `reference.js`). If the sample Hotspot ever stops existing or goes unmodeled, its samples show the documented empty answer rather than break; pick another from `/v1/gateways/hex/{SAMPLE.hexRes7}`.
- The GeoJSON sample defaults to a small operator (OUI 3000, about 40 KB). Do not default it to a large one: the biggest file is about 2 MB compressed.

## Maps

- `SampleMap` mounts its MapLibre map only while it is within 600px of the screen and unmounts it when scrolled away. The page has about ten maps and browsers allow roughly sixteen WebGL contexts; without this the early maps go blank as later ones load.
- Scroll-wheel zoom is off so a page of maps does not trap scrolling. Zoom with the buttons, a pinch or a double click.
- The tile maps draw straight from the API's tile URLs with a MapLibre `vector` source, points below zoom 8 and hexes from 8, matching what the TileJSON advertises. The coverage `points` tileset was retired; only `hg.iot-modeled-coverage.hexes` exists.
- Signal colors are viridis (`RSSI_STOPS`), readable on both basemaps.

## Worked example: active Hotspots in an area

The question people actually bring (a city's or a country's active Hotspot locations) has no single endpoint. `scanArea` covers a bounding box with H3 resolution 5 cells (`polygonToCellsExperimental` in overlapping mode, so edge cells are not dropped), calls `/v1/gateways/hex/{cell}` four at a time, keeps rows with `status === 0` that fall inside the box, and dedupes by address. The endpoint returns at most 1,000 rows, active first, so a full response whose last row is still active is split into its seven children (`isTruncated`). London is 21 requests and about 1,200 Hotspots. The result downloads as CSV or GeoJSON, and the same loop is printed as a copyable script.

## WebMCP

Three read-only tools from `webmcpTools.js` (`iotApiTools`), listed in `webmcp/catalog.js`:

- `get-iot-api-reference`: the whole reference from `reference.js` as data, with an example URL per endpoint.
- `call-iot-api`: one GET to a `/v1/...` path or `/health` (validated; `/internal` is unreachable). Arrays and GeoJSON features are capped at 50 in the result.
- `find-active-hotspots-in-area`: `scanArea` for a named area or a bbox of at most 3 degrees per side, paged with `offset`/`limit` (at most 200) and `pagination.nextOffset`, sorted by address so offsets are stable.

Framework: `pages/public/src/webmcp/CLAUDE.md`.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/iot-api.js`, the second card of the Developers section, indigo, `TONES.developers[1]`) is three prints from this page, all from one dpr-3 load at a 640px layout: at the back, the worked example's map (`AreaExample`: London inside the dashed bounding box, one green dot per active Hotspot; `area-map.png`, the anchor); across its top, the "Hotspots in a hex" sample's request line (`Playground`: Run, `GET /v1/gateways/hex/…`, then status, time, size and content type; `hex-request.png`); and on its lower right the count the scan returns ("Active Hotspots in London", the number and the request total under it; `area-figure.png`). `scripts/tool-previews/capture/iot-api.mjs` loads `/iot-api` with no wallet and no mocks, scrolls each captured section into view so its sample runs, waits for the scan's "N requests, N.N s" line and for each map's tiles, and hovers and clicks nothing. Every print is an aggregate (a count, a request line, a swarm of dots): the rows that name Hotspots sit below the crops, so no single Hotspot's name or key is on the card. Figures are live and change daily; the crops frame the layout, not the digits. The script also shoots `coverage-tiles.png` and `stat-trend.png`, which the card does not use.

Re-capture and re-bake when a change touches the worked example's map (its dots, the dashed box, the basemap, `SampleMap`'s height or framing), the `Figure` block or what it reads ("Active Hotspots in {area}", the "N requests, N.N s" line), the `Playground` form (the Run button, the request line, `ResponseMeta`), the London preset or the hex sample's default cell, or anything the script finds: the page h1, the section ids `area`, `hex`, `active-hotspots` and `tiles-coverage`, the "Hotspots in the cell" label, the "Build …" line under the tile map, the `.rounded-2xl` card and `.maplibregl-map` elements (the script reads each map's load state through that element's React fiber). See `pages/public/src/pages/landing/CLAUDE.md`.
