# Hotspot Manufacturers

Network-wide map of active Helium IoT (LoRaWAN) Hotspots by manufacturer at `/hotspot-manufacturers`: one dot per active Hotspot with a location, all the same size, colored by manufacturer: the on-chain collection the Hotspot was issued into, or the manufacturer that collection is counted with. Frontend-only: no worker endpoint, no wallet, no `SolanaProvider`. The data is one JSON index and one binary file per build from `api-iot.heliumtools.org`, usually two builds a night for the same UTC day.

It shows ACTIVE Hotspots only. An Inactive layer is planned as a second list of files in the same index and a second scene under the first; the structure below leaves room for it.

A "color by manufacturer" mode on the LoRaWAN Traffic Map came first and was reverted in December 2026 at the owner's request, in favor of this page. Don't add it back there.

## Language (owner's rules)

- "Manufacturer" is the page's word. It comes from the on-chain collection, which can also be a distributor's or a program's, and `COPY.help` is where the page says so. The API says "maker"; so do the code's ids (`makers`, `data-maker`). "Maker" never appears as a label.
- Names are the chain's, exactly. Collections are counted together only where the owner said so ("Folded collections" below), and the row, the help and the notes all say it. The only display names of the page's own: `DATAONLY` is "Data-only", a Hotspot with no maker is "Unknown", a collection with no name yet is "Unnamed collection".
- "Active" always carries its meaning: connected to a Helium packet router during one UTC day, which the page names. Never "online" or "live" for the map.
- Counts, never a rating. Not used anywhere: best, top, leading, winner, popular, worst, reliable, quality, smaller, market share. The group is "N other manufacturers": the seven with a color are pinned, not ranked, and one of the others can have more Hotspots than one of the seven.
- No packets per manufacturer. A few Hotspots carry most of some manufacturers' packets, so such a chart would mislead.
- No em dashes. `copy.test.js` checks the banned words and the singular forms.

## Files

- `HotspotManufacturers.jsx`: the page. State, the memo chain from data to drawables, counts, URL, clicks, the agent tool's setter, the desktop layout and the phone sheet.
- `MapCanvas.jsx`: the map (basemap, dot layers, ring, tooltip, zoom buttons, credits). It owns the camera and the hover. Its ref exposes `fitBounds`, `setCamera`, `camera`, `zoomBy`, `focus`.
- `data.js`: the pure view model, no DOM, fetch, React or map library: rows and the collections folded into them (`FOLDS`), picks and accents, the scene and its per-dot arrays, projection and cameras, counts, hit tests, the clicked spot, `showPlan` (an agent's request), URL state, number and date formats.
- `load.js`: `loadMakersMap()`, the index and then the dots. Shared by the page (`useMakersMap.js`) and the agent tools.
- `useMakersMap.js`, `useMapInsets.js` (how much of the map the sidebar or sheet covers), `useSpotRows.js` (named rows for a clicked spot).
- `theme.js`: every color and dot measure. `copy.js`: every sentence, but for a folded collection's `about`, which is with its entry in `FOLDS`. `panels.jsx`: the components. No other file holds a hex color or UI copy, but for the zoom buttons' two labels in the shared `MapZoomControl.jsx`.
- `webmcpTools.js`: the agent tools.
- `fixture.js`: the file format's encoder and a small synthetic build. Tests and scripts only; page code never imports it.
- `../lib/iotStatusApi.js`: the client. This page's reads are `fetchMakersMapIndex`, `fetchMakersMapFile`, `decodeMakersMap`, `makersMapFileUrl` and `fetchHexGateways`, at the end of the file.
- Tests: `data.test.js`, `load.test.js`, `copy.test.js`, `webmcpTools.test.js`, `../lib/makersMapApi.test.js`. In a browser: `scripts/tool-previews/check-hotspot-manufacturers.mjs` (below).

`MapCanvas.jsx`, the hit tests and the layout shell started as copies of `../lorawan-traffic/`. Nothing is shared or imported between the two: sharing the dot engine is a later change of its own.

## Data

Read directly from the browser; keyless and CORS-open. The API side is helium-iot-service (private).

- `GET /v1/iot/makers/map`: the index. `day` (the UTC day of the connections), `totals`, per-maker `active`, `located`, `dataOnly`, `withTraffic`, `unresolved` (no maker), `traffic` (the 30-day window, or null) and `files.active`. Read with `cache: "no-store"`, because the edge can hand the browser a max-age of hours and an old index names a file that is eventually retired. 404 means nothing is published.
- `GET {files.active[].url}`: the dots, about 1.3 MB for 120,000 (0.6 MB gzipped). 8 + 11N bytes: position to 1e-5 degree, maker id, two flag bits (data-only, delivered packets). The layout is in `decodeMakersMap`. No address, no name. The URL is immutable; a 404 means its build was retired, and `loadMakersMap` then reads the index again, once.
- `GET /v1/gateways/hex/{h3}`: names, for a clicked spot of at most ten places. Four at a time, revalidated (`no-cache`), one retry.

What the page relies on, and the API promises:

- Records are in res-12 cell order and, within a cell, in address order; a cell is never split across files. `joinCell` matches a cell's nth record to its nth live row on this, which is the only way the page can tell which named Hotspot delivered packets.
- A record's coordinate is its cell's center, so `latLngToCell(lat, lng, 12)` returns the cell and Hotspots in one cell share one coordinate exactly. A location asserted coarser than resolution 12 (none known) is still drawn, but the cell computed from it is another one, so its spot lists other rows and says they can differ.
- The counts add up: `located + nullIsland + unlocated = known`, `noRecord = max(0, active - known)`, and per maker over the same sets.

The loader fails closed: a file whose length, magic or record count disagrees draws nothing and shows an error, never a partial map. When only the dots fail, the index's counts stay, with Try again; with a Type or Traffic filter set there are no counts (the index can't be filtered, and unfiltered ones would contradict the filter the page states).

## Folded collections

A row can count several on-chain collections. Two do, on the owner's instructions of December 24, 2026:

| Row | Its own collection | Folded in | Why |
|---|---|---|---|
| RAKwireless | RAKwireless `FC2daoG1…` | CalChip Connect `8ckXtbcX…`, and any collection whose on-chain name starts with the word MNTD (none so far) | CalChip Connect was a distributor of RAKwireless Hotspots; MNTD is RAKwireless too |
| Helium Inc | Helium Inc `DPQoDabx…` | Migrated Helium Hotspot `9MaWh59e…` | The same manufacturer |

- `FOLDS` in `data.js` is the one table, by collection address, and everything follows from it. No other code names a manufacturer to treat it differently. Only this page folds: the API and `/iot-api` list every collection by itself.
- `buildRows` sums the counts and gives the row the table's name, its first collection's color, and as `key` the id of the first collection the index lists. So the row keeps its name and color if its own collection is absent. `row.members` are the collections in it, `row.foldedIn` those besides its own.
- `slotLookup` sends every member's id to the row's slot. The dots, counts, hits and a clicked spot follow from that alone.
- **`dotHash` keeps the record's own maker id**, never the row's. With the row's, folding would reshuffle which color is on top in every dense city. A test compares the order with the one from before the fold.
- `fitPicks` turns any member's id into the row's key, so old links and agents' ids keep working; the address is then written with the key.
- The page says it wherever it counts them together: after the name in the list ("with CalChip Connect"; the note gives way to the name, so "with Migrated Helium Hotspot" is cut short, and the row's title and accessible name have it whole), in the help, in the notes with the counts, and on a clicked Hotspot of a folded-in collection ("RAKwireless (CalChip Connect collection)"). Hovering names only the row.

To add one: get the owner's word that the two belong together (a similar name is not enough: Bobcat 5G stays apart from Bobcat), add the address to `FOLDS` with an `about` sentence if there is something to say, and take its color out of `COLORED_MAKERS` if it had one. `COPY.help` and the agent tools' `MANUFACTURER_NOTE` name the folded collections in prose: rewrite both by hand. `COPY.help` has two texts: the second names MNTD, and the page switches to it by itself once the index lists a collection folded by name (`byName` on the member). Don't give a freed color to someone else. When an MNTD collection appears, move it from `alsoNamed` to an address, and keep only the help that names it.

## Counts

- Every count in the list is a count of dots (`located`), in both scopes and under any filter, so the list, the share bar and the map always agree. A manufacturer's `active` is never shown on the page. The gap to the whole active fleet is stated once in the header and itemized in About this data.
- Type and Traffic hide dots and change counts. Picking a manufacturer only fades the others and never changes a count or a share.
- Row order is fixed at load: the seven, then the rest, each by network `located`; Unknown last, and only when it has a dot.
- **In view** counts dots whose center is in the part of the map nothing covers: not under the sidebar's whole column, nor the phone's sheet. A clicked spot's card is not subtracted, so opening it changes nothing. It recounts 150 ms after the map rests, never while it moves. The covered area is measured in whole pixels.
- Type comes from each Hotspot's own record (the flag bit), never from the `DATAONLY` collection.

## Color

- Seven fixed colors in `COLORED_MAKERS`, keyed by collection address, never by rank, name or id: a color can't move when the counts do. Values were chosen on the two real basemaps; `data.test.js` holds each to 3:1 on land and water and each pair to a minimum distance under color-vision deficiency. Changing one hex means passing those again.
- Every other manufacturer is one gray and one group row. Picked on its own, it is lent the lowest free of four accents, keeps it until dropped, and is drawn on top. A fifth is gray, and stays gray when an accent is freed (`nextPicked`): dropping one manufacturer never recolors another. Dropped and picked again, it takes the free one. Accents are weaker than the seven and only appear while others are faded: don't promote one.
- Dots are opaque. Translucent ones mix into hues no swatch has. A swatch is its dot's exact hex.
- Draw order is Unknown, others, then the seven shuffled together by a hash of position and the record's own maker id (`dotHash`), so the color on top in a dense city is a fair sample and stays the same from one day to the next. Never order by rank or size: one color would lid the others.

## Map

- Dots are `ScatterplotLayer`s over typed arrays ("scenes"). `buildScene` runs once per load. A filter or pick rebuilds one `Float32Array` of 0s and 1s; radius and outline are that times a uniform, so a zoom uploads nothing. A selection adds a faded layer underneath from the same positions, and a small scene on top for lent accents.
- No deck picking. Hover and click are the page's own loops over the arrays, with the drawn radius. Faded dots answer neither.
- `repeat: true` on the `MapView`: deck otherwise draws one copy of the world while the basemap repeats, and dots vanish past the 180th meridian.
- **Every camera goes through `fitCamera`** (default, URL, fit, gesture). MapLibre refuses a camera that shows past the poles and moves it, and deck.gl doesn't follow, so without this dots sit on the wrong coastline on tall or phone windows. A transition's own frames are the exception: they must reach `setViewState` unchanged, or the transition ends.
- North is always up: In view and the hit tests assume it. `dragRotate` and `touchRotate` are off, and a modifier with an arrow key, which deck still honors, is dropped in `handleViewStateChange`.
- The zoom buttons are the shared `components/MapZoomControl.jsx`. MapLibre's `NavigationControl` does nothing here, since deck.gl owns the camera. The camera behind them stays this page's own (`zoomBy` in `MapCanvas.jsx`), not the shared `lib/useMapCamera.js`: every camera here goes through `fitCamera`, stops at zoom 18 and stays north up. Quick clicks add up from where the last one was going (`zoomGoal`), not from its transition's current frame, and `isTransitionFrame` in `lib/mapZoom.js` tells such a frame from the user's own move.
- The credits are the page's own too (`MapCredits`), a sibling after `DeckGL`. MapLibre's `AttributionControl` sits under deck.gl's canvas: dots cover it and its links are dead to a pointer. If the basemap changes, copy the new style's `attribution` into `COPY.credits`.
- Under reduced motion every move is instant: `moveTo` for the page's, and `handleViewStateChange` zeroes the duration deck.gl puts on keyboard and double-click moves.
- `/lorawan-traffic`'s cost rules hold too: no multisampling, nothing `pickable`, camera and hover out of page state, `MapCanvas` memoized with stable props.

Measured December 2026 on a MacBook with an A18 Pro, headless Chrome, 1440x960 at 1x, world zoom (`check-hotspot-manufacturers.mjs perf`):

| | 120,000 dots | 1,000,000 dots |
|---|---|---|
| Panned frame, no frame cap, p50 / p90 | 4.6 / 8.4 ms | 43 / 73 ms |
| Dragging at 60 Hz, p50 / p90 | 16.7 / 16.7 ms | 50 / 67 ms |
| Type filter, click to finished frame, p50 / p90 | 29 / 32 ms | 84 / 92 ms |
| Isolating, click to finished frame, p50 / p90 | 29 / 32 ms | 89 / 100 ms |

So an Inactive layer of about a million dots would load and filter acceptably but pan at about 20 frames a second on this machine: it needs work on fill cost before it ships.

## A clicked spot

The count and the split by manufacturer come from memory at once. For ten places or fewer they cover every record at those places that passes the current picks and filters, not only the dots that showed at the click (`spotAt`), because the named list does: widen a filter with the card open and both grow. Over ten places there is no list, and the count is of the dots clicked, so it can only shrink. Ten places or fewer are then named from the live API; more get "Zoom in to list them." and no request.

The file is a daily snapshot and the rows are live, so they can differ. When every cell joins exactly, the named list honors the Traffic filter and nothing is said. Otherwise one line says so: that the list is live and can differ, or, with a Traffic filter set, that it includes Hotspots with and without traffic (`spotNote`).

## URL state

`?makers=2,17,other&type=full&traffic=delivered&scope=view&at=51.5074,-0.1278,9.5`, all optional. `makers` takes ids (any collection's; the page writes the row's), `other` (the group) and `unknown`. Read once on load, written back with `replace` 300 ms after a change, never adding history. `at` (lat, lng, zoom) is written only once someone placed the camera. The parser takes any place on Earth and leaves the limits to `fitCamera`, so whatever the page writes it can read back. A link with manufacturers and no `at` opens on their dots; a row clicked while the dots load moves nothing. Lent accents are handed out in list order on load, so after picking in another order a reload can swap two of them.

## Layout

- Desktop: the sidebar's two cards (what the page shows and its filters, folded; the manufacturers), a clicked spot's card at the right, zoom and credits at the bottom right.
- Phones (< 768px): one bottom sheet. Its height is fixed while the list is in it, because a search that shortened the list would otherwise change what In view counts. The zoom is at the top left, the map credits at the top right. A tapped spot takes the sheet over and gives it back at the old scroll position.
- The list's scroller is absolutely positioned in a box with a floor, as on `/lorawan-traffic`: no `min-h-0` or `overflow-hidden` on that card.

## Checking in a browser

`scripts/tool-previews/check-hotspot-manufacturers.mjs` runs the built page against a synthetic build, both from disk with no server, in light, dark and phone, and compares what the page says with its own recount of the file. Run it after changing anything in this directory, then look at its screenshots (more on `FIXTURE` in the kit's README):

```bash
cd pages/public && npx vite build --outDir /tmp/dist
cd ../../scripts/tool-previews
node fixtures/makers-map.mjs                      # once: out/makers-map
DIST=/tmp/dist FIXTURE=out/makers-map node check-hotspot-manufacturers.mjs [part...]
```

It finds the page by `data-map-status` on the root (`index`, `file`, `ready`, `error`), `data-maker` and `aria-pressed` on the rows, `data-spot` on the clicked spot, and the `default-view` id, through deck's React fiber. Only one of the sidebar and the sheet is in the DOM, and the group's members only while it is open.

## WebMCP

Three tools from `webmcpTools.js` (`makeManufacturerTools({ showManufacturers })`), listed in `webmcp/catalog.js`:

- `get-hotspot-manufacturers` (read-only): the index as data: totals, every manufacturer's `active`, `located`, `dataOnly`, `withTraffic`, most active first, and `unresolved`. One with folded-in collections has `collections` too: each one's id, name on chain, address, `active` and `located`. Reads the index only.
- `show-hotspot-manufacturers`: sets the page's manufacturers, group, Unknown, type, traffic, scope and area in one call; an omitted field goes back to its default. It goes through the page's `showManufacturers`, which waits for the dots (`abortableDelay` polling, so cancelling ends only the wait), applies `showPlan` through the page's setters and returns the plan. The counts and the link are computed from the camera the map is moving to, not read back after the move. Any collection's id shows the manufacturer it is counted with. An unknown id, or a traffic filter when `traffic` is null, is an error.
- `count-manufacturers-in-area` (read-only): the dots inside an exact box, per manufacturer with their share. Reads the index and the dots through the page's caches and moves nothing.

Lists are capped at 100. Unknown has `id: null`. The tools name no Hotspots: `find-active-hotspots-in-area` on `/iot-api` does. Hover, the clicked spot, the search and the opened group are UI-only. Framework: `pages/public/src/webmcp/CLAUDE.md`.

## Landing preview

The `/` card (`pages/public/src/pages/landing/previews/hotspot-manufacturers.js`, the last card of Hotspot Operators, green step 2, `TONES.hotspot[7]`) is two prints from this page: the anchor is Europe's dots over the labelled basemap with the sidebar cropped out (`map-europe.png`); laid over its top is a dpr-3 macro of the first three manufacturer rows (swatch, name, Hotspots, share, share bar; `makers.png`), whose swatches are the map's legend. Those rows are Bobcat, SenseCAP and RAKwireless, which says "with CalChip Connect" after its name. `scripts/tool-previews/capture/hotspot-manufacturers.mjs` loads the page with no wallet and no filters, waits for `data-map-status="ready"`, sets the camera through deck's own `onViewStateChange`, and clicks and hovers nothing, so no Hotspot is named. Figures are live and change daily. `FIXTURE` runs the script against a synthetic build to try it; never bake prints from that.

Re-capture and re-bake when a change touches the dots' look (`theme.js`: any color, radius, outline), the draw order, `FOLDS` in `data.js`, the basemap style, the manufacturer row (`Row` in `panels.jsx`), or anything the script finds: `data-map-status`, `data-maker`, the `h1` and its `.rounded-xl` card, the list's `.overflow-y-auto` scroller, the `deckgl-overlay` canvas. See `pages/public/src/pages/landing/CLAUDE.md`.

## Gotchas

- deck.gl skips a binary attribute whose descriptor object it already holds. Never mutate an array it has been given; build a new one.
- Positions are a `Float64Array`. A `Float32Array` would drift the dots at street zoom.
- deck.gl's wrapper (`#deckgl-wrapper`) is the focusable map, with an inline `outline: none`; `MapCanvas` names it and gives it a focus ring. MapLibre is `interactive={false}`, or its canvas would be a second, dead tab stop.
- On phones, focus moves to the spot's back button after 50 ms: the tap's own mouse events would otherwise hand it to the map.
- A clicked spot is announced by the page's one always-mounted `[data-spot-status]` live region. A region inserted together with its text is often not read, so don't put `aria-live` on the card.
- Closing a spot unmounts whatever had the focus: `closeSpot` and `onSpotZoom` hand it to the map, or to the sheet's handle on a phone. Escape inside a field is the field's own.
- Playwright's emulated `deviceScaleFactor` leaves deck.gl drawing at 1x and stretched. `SHARP_DECK` in `scripts/tool-previews/lib.mjs` corrects it.
- The arrays from `fetchMakersMapFile` are shared (cache, page, tools). Never sort or change them in place.
