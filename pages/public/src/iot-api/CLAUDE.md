# Helium IoT API docs

Live documentation at `/iot-api` for the public Helium IoT API, `https://api-iot.heliumtools.org`. Frontend-only: no worker endpoint, no wallet, no `SolanaProvider`. The API itself is `helium-iot-service`, a separate **private** repo, so this page is the only public reference for it. That repo's `docs/API.md` is the source this page is kept true to.

The page's point is that a reader sees what an endpoint returns before reading a field table: every sample is a real request made from the reader's browser when its section scrolls into view, drawn as a map, chart or card, with the JSON behind it one click away.

## Language (owner's rule, shared with `/lorawan-traffic`)

- The API says "gateways"; prose says Hotspots. Field names stay as the API spells them.
- An operator is introduced as an operator, with its OUI number never dropped. The API returns numbers only; names shown come from Helium's well-known list (`lib/wellKnownOuis.js`) and the page says so.
- "Active" always carries its meaning: connected to the Helium Packet Router during the most recent reported day. Never "online".
- No em dashes in copy.

## Files

- `reference.js`: the whole reference as plain data (no React). `GROUPS` holds every endpoint: path, parameters with sample defaults, notes, what its error statuses mean (`answers`), response fields and which renderer draws it. Also `BASICS`, `VOCABULARY`, `CADENCE`, `STATUS_CODES`, `buildPath`, `defaultValues`. The page and the agent tools both read it, so they cannot describe two APIs. The host is `lib/iotStatusApi.js`'s constant, re-exported.
- `IotApiDocs.jsx`: the page. `Playground` (parameter inputs, Run, the request line, status / time / size / cache headers, the renderer, the trimmed JSON), `EndpointSection`, `AreaExample` (the worked example), the side nav, the live strip at the top.
- `visuals.jsx`: one renderer per endpoint, registered in `VISUALS` by the `visual` key in `reference.js`. `makersMap` (`/v1/iot/makers/map`) draws the index only: the dots are in a binary file, which `callApi` reads as null, so the reference describes its layout in the notes and links to `/hotspot-manufacturers`, whose client (`decodeMakersMap` in `lib/iotStatusApi.js`) is the working decoder. A change to that format changes both.
- `SampleMap.jsx`: the MapLibre map every renderer uses (below), and `useInView`.
- `area.js`: the "active Hotspots in a bounding box" scan, CSV export and presets. Pure (the fetcher is injected), tested in `area.test.js`.
- `client.js`: `callApi` (a raw GET that returns status, timing, headers and parsed body), `fetchHexHotspots` (with retries), `trimForDisplay`. Tested in `client.test.js` against a stubbed `fetch`.
- `webmcpTools.js`: the page's agent tools.

`lib/iotStatusApi.js` is the client the other tools use; it normalizes responses. This page deliberately does not use it: docs show what came back as it came back.

## Adding or changing an endpoint

1. Add or edit its entry in `reference.js` (`GROUPS`). `id` is its anchor, its key for cross-sample links and the name agents call it by; `params[].default` is what runs on scroll, so pick a value that returns something worth looking at. Put what a documented error status means in `answers` (`{ 404: "…" }`).
2. If it needs a new picture, add a renderer to `visuals.jsx` and register it in `VISUALS`. A renderer gets `{ data, values, endpoint, send, rerun }` for a successful response only, and must return a short `Note` for the endpoint's empty and unpublished 200 answers, because those are documented behavior too.
3. Check it against the live API. The page is its own test: a wrong claim sits next to the response that contradicts it.
4. A field documented before the service serves it everywhere must say how a response without it reads, because a reader can run the sample beside it. The maker fields (December 2026) are the pattern: the Hotspot object's `maker` is "always present once the service carries makers; read a missing key as null", the traffic index's `makers[]` and `makersUnresolved` are "optional", left out by a build made before makers, and the GeoJSON's `properties.maker` is optional for the same reason. Once every live response carries the field, drop the rollout clause.

## Samples

- A sample runs once when it first comes within 200px of the screen (`useFirstSight`), then on Run. Every request is a GET the edge caches for 5 minutes, so scrolling the page costs the service little.
- `send(endpointId, values)` hands values to another sample, runs it and scrolls to it: "Look up" on a search result, a click on a tile hex, "History" on an operator row. `rerun(values)` re-runs the same sample (the coverage map's click). `SamplesContext` is a registry of handlers, not state: each `Playground` registers how it takes values, so a send renders only the sample that receives it. A sample that a send has already run does not run again when the scroll brings it into view.
- An error status is handled once, in `Playground`: a banner with the status and the endpoint's `answers` text (or a generic line), and the JSON body opened. Renderers never see an error body. A renderer that throws on a response it did not expect is caught by `RenderGuard`, which falls back for that sample alone.
- The route is a lazy chunk, so the browser's own jump to `#section` finds nothing on a cold load; `IotApiDocs` scrolls to `location.hash` once it mounts. Section ids are the endpoint ids, the group ids, `basics`, `freshness`, `area` and `errors`.
- The defaults are central London (`SAMPLE` in `reference.js`). If the sample Hotspot ever stops existing or goes unmodeled, its samples show the documented empty answer rather than break; pick another from `/v1/gateways/hex/{SAMPLE.hexRes7}`.
- The GeoJSON sample defaults to a small operator (OUI 3000, about 40 KB). Do not default it to a large one: the biggest file is about 2 MB compressed.

## Maps

- `SampleMap` mounts its MapLibre map only while it is within 600px of the screen and unmounts it when scrolled away. The page has about ten maps and browsers allow roughly sixteen WebGL contexts; without this the early maps go blank as later ones load. The camera the reader left a map at is kept in a ref and restored on remount (a hex click sends them to another sample and back), unless the map's `bounds` changed.
- `cooperativeGestures` is on so a page of maps does not trap scrolling: the wheel and a one-finger drag scroll the page. Zooming takes ctrl or cmd with the wheel (which is what a trackpad pinch sends), two fingers on a touch screen, the buttons or a double click.
- `onHover` and `onZoom` are called only when the feature under the pointer, or the zoom to one decimal, changes. A renderer may set state from them without re-rendering its map per frame.
- The tile maps draw straight from the API's tile URLs with a MapLibre `vector` source, points below zoom 8 and hexes from 8, matching what the TileJSON advertises. The coverage `points` tileset was retired; only `hg.iot-modeled-coverage.hexes` exists.
- Signal colors are viridis (`RSSI_STOPS`), readable on both basemaps.

## Worked example: active Hotspots in an area

The question people actually bring (a city's or a country's active Hotspot locations) has no single endpoint. `scanArea` covers a bounding box with H3 cells, calls `/v1/gateways/hex/{cell}` for each, keeps rows with `status === 0` that fall inside the box, and dedupes by address. London is 22 requests and about 1,200 Hotspots. The result downloads as CSV or GeoJSON, and the same loop is printed as a copyable script (`AREA_SNIPPET`; keep it in step with `area.js`).

What the scan has to get right, each pinned in `area.test.js` or `client.test.js`:

- **The cover follows ancestry, not outlines** (`coverCells`). The endpoint files a Hotspot under the res-5 ancestor of its res-12 cell, and a cell's descendants spill a few hundred metres past its drawn outline. Covering the box with res-5 outlines misses Hotspots near the box's edge (a strip up to 250 m deep in the New York box). So the box is covered at res 8, in overlapping mode, and each fine cell's ancestor is asked for.
- **A full answer is split** (`isTruncated`). The endpoint returns at most 1,000 rows, active first, so a full response whose last row is still active is asked again as its seven children, down to resolution 12, the finest the endpoint tells cells apart. A res-12 cell that is still full cannot be read in full by any request, so `scanArea` returns it in `incomplete`; the page then calls its count a lower bound and the agent tool returns the list. No real area does this today (it takes 1,000 active Hotspots asserted in one 300 m² cell), but a scan must not pass a lower bound off as the whole answer.
- **Rounds, not a worker pool.** Children are queued after their parent answers; workers that had already seen an empty queue would leave them to one straggler.
- **Size sets the plan** (`scanPlan`). A box up to 1° a side starts at res 5, four requests at a time. A larger one starts at res 4 with two at a time: a seventh as many requests, and a coarse cell is a heavier query for the API (six coarse cells at once once drew a 500 from it).
- **A 5xx is retried** (`fetchHexHotspots`: three tries, 400 ms then 1.2 s apart). One failure would otherwise discard the whole scan. A 4xx and the caller's own cancellation are not retried.
- **A CSV's columns are its rows' keys** (`toCsv`). A scan's rows are active by construction; a hex's rows (`flattenHotspots`) carry `status`, because a hex lists active and inactive Hotspots together. Both carry the API's `antenna` block as three flat columns (`antennaColumns`: `gain_dbi`, `elevation_m`, `antenna_read_at`), empty when the block is null. The area's GeoJSON is `toGeoJson` of the same rows (every column but `lat`/`lng` as a property), never a hand-picked list: one once dropped `antenna_read_at`.

## WebMCP

Three read-only tools from `webmcpTools.js` (`iotApiTools`), listed in `webmcp/catalog.js`:

- `get-iot-api-reference`: the whole reference from `reference.js` as data, with an example URL per endpoint.
- `call-iot-api`: one GET to a documented endpoint, as `{ endpoint, params }`: `endpoint` is an id from the reference (the schema's enum) and `params` its parameters by name. The path comes from `buildPath`, never from the agent, so the tool reaches only what the page documents. `buildPath` percent-encodes each parameter; the two values encoding cannot disarm, `.` and `..`, are refused in `validate`. A list longer than 50 rows comes back 50 at a time, whether it is the body itself or a field of it (`features`, an operator's `days`, the index's `ouis`: the API wraps most lists in an object). `pagination.lists` gives each long list's total and `offset` reaches the rest, so the cap bounds one result without putting any row out of reach (the API has no paging of its own).
- `find-active-hotspots-in-area`: `scanArea` for a named area or a bbox of at most 3 degrees per side (about 100 requests at most), paged with `offset`/`limit` (at most 200) and `pagination` (`offset`, `limit`, `total`, `returned`, `nextOffset`), sorted by address so offsets are stable. One scan per box is shared for five minutes (`dedupeAsync`), so the pages of an answer do not each repeat it. The result carries `incomplete` only when the scan could not read a cell in full.

Framework: `pages/public/src/webmcp/CLAUDE.md`.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/iot-api.js`, the second card of the Developers section, indigo, `TONES.developers[1]`) is three prints from this page, all from one dpr-3 load at a 640px layout: at the back, the worked example's map (`AreaExample`: London inside the dashed bounding box, one green dot per active Hotspot; `area-map.png`, the anchor); across its top, the "Hotspots in a hex" sample's request line (`Playground`: Run, `GET /v1/gateways/hex/…`, then status, time, size and content type; `hex-request.png`); and on its lower right the count the scan returns ("Active Hotspots in London", the number and the request total under it; `area-figure.png`). `scripts/tool-previews/capture/iot-api.mjs` loads `/iot-api` with no wallet and no mocks, scrolls each captured section into view so its sample runs, waits for the scan's "N requests, N.N s" line and for each map's tiles, and hovers and clicks nothing. Every print is an aggregate (a count, a request line, a swarm of dots): the rows that name Hotspots sit below the crops, so no single Hotspot's name or key is on the card. Figures are live and change daily; the crops frame the layout, not the digits. The script also shoots `coverage-tiles.png` and `stat-trend.png`, which the card does not use.

Re-capture and re-bake when a change touches the worked example's map (its dots, the dashed box, the basemap, `SampleMap`'s height or framing), the `Figure` block or what it reads ("Active Hotspots in {area}", the "N requests, N.N s" line), the `Playground` form (the Run button, the request line, `ResponseMeta`), the London preset or the hex sample's default cell, or anything the script finds: the page h1, the section ids `area`, `hex`, `active-hotspots` and `tiles-coverage`, the "Hotspots in the cell" label, the "Build …" line under the tile map, the `.rounded-2xl` card and `.maplibregl-map` elements (the script reads each map's load state through that element's React fiber). See `pages/public/src/pages/landing/CLAUDE.md`.
