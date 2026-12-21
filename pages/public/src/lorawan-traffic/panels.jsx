// The LoRaWAN Traffic Map's panels: filters, the operator and manufacturer
// pickers, the notes, and the list of Hotspots at a clicked spot. Presentational: state lives in
// LorawanTrafficMap.jsx.
import { useEffect, useId, useState } from "react";
import animalHash from "angry-purple-tiger";
import { ArrowTopRightOnSquareIcon, ChevronUpIcon, MagnifyingGlassIcon, XMarkIcon } from "@heroicons/react/24/outline";
import CopyButton from "../components/CopyButton.jsx";
import Tooltip from "../components/Tooltip.jsx";
import { numberFormatter, truncateString } from "../lib/utils.js";
import { WELL_KNOWN_REPO_URL } from "../lib/wellKnownOuis.js";
import { SLIDER_MAX, UNKNOWN_MAKER, WINDOWS, fmtDay, fmtWindow, ouiLabel, rangeLabel, sliderToThreshold, thresholdToSlider } from "./data.js";

const fmt = (n) => numberFormatter.format(n);
const EXPLORER_BASE = "https://world.helium.com/en/network/iot/hotspot/";
/** What an OUI is, in one breath: the page leads with "operator" and keeps the number. */
const OUI_HELP =
  "An OUI is the ID a LoRaWAN network operator registers on Helium. Packets from its devices are routed to it, and it pays for them in Data Credits.";
/**
 * What a maker is, once: the page leads with "manufacturer" (the word people
 * use) and says here what it means on Helium.
 */
const MAKER_HELP =
  "A Hotspot's manufacturer is its maker on Helium: the company that issued it on chain. Each maker mints its Hotspots into its own NFT collection, and the collection's name is shown here.";
const NO_MAKERS = "This build has no manufacturer data yet.";
const HELP_TRIGGER = "cursor-help text-[10px] text-content-tertiary underline decoration-dotted underline-offset-2 hover:text-content-secondary";
/** Hotspots listed for one clicked spot; the rest are counted. */
const LOCATION_ROW_LIMIT = 60;

const INPUT_CLASS =
  "block w-full rounded-lg border border-border bg-surface-raised px-2.5 py-1.5 text-sm text-content placeholder:text-content-tertiary focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20";
const SMALL_BUTTON =
  "rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-content-secondary transition hover:bg-surface-inset hover:text-content";

export function Spinner({ className = "h-4 w-4" }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}

function SectionLabel({ children, id }) {
  return (
    <h2 id={id} className="mb-1.5 text-[10px] font-semibold uppercase tracking-widest text-content-tertiary">
      {children}
    </h2>
  );
}

// ---- time range ----

function WindowPicker({ index, win, onChange }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <SectionLabel id="lt-window">Time range</SectionLabel>
        <span className="text-[10px] text-content-tertiary">Data through {fmtDay(index.dataThrough, { year: true })}</span>
      </div>
      <div role="radiogroup" aria-labelledby="lt-window" className="grid grid-cols-3 overflow-hidden rounded-lg border border-border">
        {WINDOWS.map((w, i) => (
          <button
            key={w}
            type="button"
            role="radio"
            aria-checked={w === win}
            onClick={() => onChange(w)}
            className={`px-1 py-1.5 text-center transition ${i > 0 ? "border-l border-border" : ""} ${
              w === win ? "bg-accent-surface" : "hover:bg-surface-inset"
            }`}
          >
            <span className={`block text-sm ${w === win ? "font-semibold text-accent-text" : "text-content"}`}>{w}</span>
            <span className="block text-[10.5px] leading-tight text-content-tertiary">{fmtWindow(index.windows[w])}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- packet range ----

/** A whole-number field that commits on blur or Enter, so typing isn't clamped mid-number. */
function BoundField({ label, value, max, onCommit }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = Math.floor(Number(draft));
    if (Number.isFinite(n) && n >= 1) onCommit(n);
    else setDraft(String(value));
  };
  return (
    <label className="flex flex-1 items-center gap-1.5 text-xs text-content-secondary">
      {label}
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        step={1}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className={`${INPUT_CLASS} min-w-0 font-mono text-xs tabular-nums`}
      />
    </label>
  );
}

/**
 * The packet range: a two-handle log-scale slider plus exact bounds. `range`
 * is { lo, hi, open } already clamped to `max`; `open` means the upper handle
 * sits at the end of the track (no upper bound).
 */
function PacketRange({ range, max, win, onChange }) {
  const loPos = thresholdToSlider(range.lo, max);
  const hiPos = range.open ? SLIDER_MAX : thresholdToSlider(range.hi, max);

  const setLo = (lo) => {
    const hi = Math.max(range.hi, lo);
    onChange({ lo, hi, open: range.open || hi >= max });
  };
  const setHi = (hi, open) => onChange({ lo: Math.min(range.lo, hi), hi, open });

  return (
    <div>
      <SectionLabel>Packets delivered per Hotspot</SectionLabel>
      <div className="lt-range">
        <div className="lt-range-track" />
        <div className="lt-range-fill" style={{ left: `${(loPos / SLIDER_MAX) * 100}%`, right: `${100 - (hiPos / SLIDER_MAX) * 100}%` }} />
        <input
          type="range"
          min={0}
          max={SLIDER_MAX}
          value={loPos}
          aria-label="Minimum packets"
          aria-valuetext={fmt(range.lo)}
          // Both handles at the far end: keep the lower one on top so it can be dragged back.
          style={{ zIndex: loPos > SLIDER_MAX * 0.9 ? 2 : 1 }}
          onChange={(e) => setLo(sliderToThreshold(Number(e.target.value), max))}
        />
        <input
          type="range"
          min={0}
          max={SLIDER_MAX}
          value={hiPos}
          aria-label="Maximum packets"
          aria-valuetext={range.open ? "no upper limit" : fmt(range.hi)}
          style={{ zIndex: 1 }}
          onChange={(e) => {
            const pos = Number(e.target.value);
            setHi(sliderToThreshold(pos, max), pos >= SLIDER_MAX);
          }}
        />
      </div>
      <div className="mt-0.5 flex gap-2.5">
        <BoundField label="min" value={range.lo} max={max} onCommit={(n) => setLo(Math.min(n, max))} />
        <BoundField
          label="max"
          value={range.hi}
          max={max}
          onCommit={(n) => {
            const hi = Math.min(Math.max(n, range.lo), max);
            setHi(hi, hi >= max);
          }}
        />
      </div>
      <p className="mt-1.5 text-xs leading-snug text-content-secondary">
        Showing Hotspots that delivered {rangeLabel(range)} to an operator in {win}. The busiest delivered {fmt(max)}.
      </p>
    </div>
  );
}

// ---- totals ----

function Stat({ value, label, sub }) {
  return (
    <div className="rounded-lg bg-surface-inset px-3 py-2">
      <p className="font-mono text-lg font-semibold tabular-nums leading-tight text-content">{value}</p>
      <p className="mt-0.5 text-xs text-content-secondary">{label}</p>
      <p className="text-[11px] text-content-tertiary">{sub}</p>
    </div>
  );
}

/** What the map shows now, beside the network-wide totals for the window. */
function ShownStats({ shown, index, win, loading }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <Stat
        value={loading ? "…" : fmt(shown.unique)}
        label="Hotspots shown"
        sub={`of ${fmt(index.totals.hotspots[win])} network-wide`}
      />
      <Stat
        value={loading ? "…" : fmt(shown.packets)}
        label="Packets they delivered"
        sub={`of ${fmt(index.totals.packets[win])} network-wide`}
      />
    </div>
  );
}

// ---- the filters card ----

const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The page's title with its filters under it: time range, packet range and what
 * the map shows. "Hide filters" folds the controls into two lines (the filters
 * in words, then the shown totals), which hands their height to the operator
 * list below: once the filters are set, that list is where people work.
 */
export function FiltersPanel({ index, view = "operator", win, onWin, range, max, onRange, shown, loading, open, onToggle }) {
  const byMaker = view === "maker";
  const bodyId = useId();
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="font-display text-base font-semibold tracking-[-0.01em] text-content">
          {byMaker ? "LoRaWAN traffic by manufacturer" : "LoRaWAN traffic by operator"}
        </h1>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={bodyId}
          className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-content-tertiary transition hover:text-content-secondary"
        >
          {open ? "Hide filters" : "Show filters"}
          <ChevronUpIcon className={`h-3.5 w-3.5 transition-transform ${open ? "" : "rotate-180"}`} aria-hidden="true" />
        </button>
      </div>
      {open ? (
        <div id={bodyId} className="space-y-3.5">
          <p className="mt-0.5 text-xs leading-snug text-content-secondary">
            {byMaker
              ? "Hotspots that delivered LoRaWAN packets, colored by their manufacturer."
              : "Hotspots that delivered LoRaWAN packets, colored by the network operator (OUI) that received them."}
          </p>
          <WindowPicker index={index} win={win} onChange={onWin} />
          <PacketRange range={range} max={max} win={win} onChange={onRange} />
          <ShownStats shown={shown} index={index} win={win} loading={loading} />
        </div>
      ) : (
        <div id={bodyId} className="mt-1 text-xs leading-snug">
          <p className="text-content-secondary">
            {win}, {fmtWindow(index.windows[win])}. {sentence(rangeLabel(range))}.
          </p>
          <p className="mt-0.5 text-content">
            <span className="font-mono font-semibold tabular-nums">{loading ? "…" : fmt(shown.unique)}</span> Hotspots shown,{" "}
            <span className="font-mono font-semibold tabular-nums">{loading ? "…" : fmt(shown.packets)}</span> packets
          </p>
        </div>
      )}
    </div>
  );
}

// ---- operators ----

/** A color dot for an operator. */
function Swatch({ color, className = "h-3 w-3" }) {
  return <span className={`${className} shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15`} style={{ background: color }} />;
}

/**
 * An operator by name, with its OUI number after it; by OUI number alone when
 * Helium's well-known list has no name for it. The number is never dropped:
 * two OUIs can share a name.
 */
function OperatorName({ row, oui, className = "" }) {
  if (!row?.name) return <span className={className}>OUI {row?.oui ?? oui}</span>;
  return (
    <span className={className}>
      {row.name} <span className="font-normal text-content-tertiary">OUI {row.oui}</span>
    </span>
  );
}

function OperatorRow({ row, counts, win, checked, onToggle }) {
  const total = row.hotspots[win];
  const quiet = total === 0;
  return (
    <label
      className={`flex cursor-pointer items-center gap-2.5 border-b border-border-muted px-3 py-1.5 transition last:border-b-0 hover:bg-surface-inset ${
        quiet ? "opacity-50" : ""
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onToggle(row.oui, e.target.checked)}
        aria-label={ouiLabel(row)}
        className="h-4 w-4 shrink-0 rounded border-border text-accent focus:ring-accent/30"
      />
      <Swatch color={row.color} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[13px] font-semibold text-content" title={row.name ?? undefined}>
          {row.name ?? `OUI ${row.oui}`}
        </span>
        {row.name && <span className="block text-[11.5px] text-content-secondary">OUI {row.oui}</span>}
      </span>
      <span className="shrink-0 text-right tabular-nums leading-tight">
        <span className="block text-xs font-medium text-content">
          {quiet ? "0" : `${counts?.loaded ? fmt(counts.pass) : "…"} / ${fmt(total)}`}
        </span>
        <span className="block text-[10.5px] text-content-tertiary">
          {quiet ? `no traffic in ${win}` : counts?.loaded ? `${fmt(counts.passPackets)} packets` : "loading"}
        </span>
      </span>
    </label>
  );
}

const VIEW_OPTION = "text-[10px] font-semibold uppercase tracking-widest transition";

/**
 * Operators | Manufacturers: what the map is colored by and the picker lists.
 * It sits where the "Operators" label was, at the label's size, so the picker
 * gains no height (the list keeps its rows, and the landing card's crop of
 * them stays put). Buttons with role="radio", never a checkbox in a label: the
 * landing capture reads every checkbox label as an operator row. On a build
 * without maker data "Manufacturers" is disabled and says why.
 */
function ViewSwitch({ view, onView, makersAvailable }) {
  const option = (value, label) => {
    const on = view === value;
    return (
      <button
        type="button"
        role="radio"
        aria-checked={on}
        onClick={() => onView(value)}
        className={`${VIEW_OPTION} ${on ? "text-content" : "text-content-tertiary hover:text-content-secondary"}`}
      >
        {label}
      </button>
    );
  };
  return (
    <div role="radiogroup" aria-label="Color the map by" className="mb-1.5 flex items-baseline gap-2.5">
      {option("operator", "Operators")}
      {makersAvailable ? (
        option("maker", "Manufacturers")
      ) : (
        <Tooltip content={NO_MAKERS}>
          <button
            type="button"
            role="radio"
            aria-checked={false}
            aria-disabled="true"
            aria-label={`Manufacturers. ${NO_MAKERS}`}
            className={`${VIEW_OPTION} cursor-not-allowed text-content-tertiary opacity-50`}
          >
            Manufacturers
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** "Also filtered to 3 of 56 operators. Show all": the filter the picker isn't showing. */
function AlsoFiltered({ filter }) {
  if (!filter) return null;
  return (
    <p className="mt-0.5 text-[11px] text-content-tertiary">
      Also filtered to {fmt(filter.on)} of {fmt(filter.of)} {filter.noun}.{" "}
      <button type="button" onClick={filter.onReset} className="font-medium underline hover:text-content-secondary">
        Show all
      </button>
    </p>
  );
}

/**
 * What the operator and manufacturer pickers share: the view switch and help
 * on one line, search, the load progress, the list box, the bulk actions and
 * the footer lines. `renderList(q, query)` draws the rows for a search.
 * `alsoFiltered` ({ on, of, noun, onReset }, or null) is the other view's
 * filter: it still applies, so it is said under the picker.
 */
function PickerFrame({ traffic, viewSwitch, help, searchPlaceholder, searchLabel, renderList, onSetMany, onFit, showing, alsoFiltered, listClassName }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const loading = traffic.status === "layers";

  return (
    <div className="flex flex-1 flex-col">
      <div className="px-4 pt-3">
        <div className="flex items-baseline justify-between gap-2">
          <ViewSwitch {...viewSwitch} />
          <span className="flex items-baseline gap-3">{help}</span>
        </div>
        <div className="relative">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-tertiary" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            autoComplete="off"
            aria-label={searchLabel}
            className={`${INPUT_CLASS} pl-8 text-xs`}
          />
        </div>
        {loading && (
          <div className="mt-2" role="status">
            <div className="h-1 overflow-hidden rounded-full bg-surface-inset">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-300"
                style={{ width: `${traffic.total ? (traffic.loaded / traffic.total) * 100 : 0}%` }}
              />
            </div>
            {/* Files are per operator in both views, so this says operators either way. */}
            <p className="mt-1 text-[11px] text-content-tertiary">
              Loading operators, {fmt(traffic.loaded)} of {fmt(traffic.total)}
            </p>
          </div>
        )}
      </div>

      {/* The scroller is out of flow, so the rows never add to this panel's own
          height: the box around it has a floor (listClassName) and takes what is
          left. The panel's minimum is then its header, that floor and its footer,
          and a card holding it can grow by exactly what "About this data" adds
          rather than squeezing the list to nothing under the buttons. */}
      <div className={`relative mt-2 border-y border-border-muted ${listClassName}`}>
        <div className="absolute inset-0 overflow-y-auto">{renderList(q, query.trim())}</div>
      </div>

      <div className="px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={SMALL_BUTTON} onClick={() => onSetMany(() => true)}>All</button>
          <button type="button" className={SMALL_BUTTON} onClick={() => onSetMany((row) => row.rank < 10)}>Top 10</button>
          <button type="button" className={SMALL_BUTTON} onClick={() => onSetMany(() => false)}>None</button>
          <button type="button" className={`${SMALL_BUTTON} ml-auto`} onClick={onFit}>Fit map</button>
        </div>
        <p className="mt-1.5 text-[11px] text-content-tertiary">{showing}</p>
        <AlsoFiltered filter={alsoFiltered} />
        {traffic.failed.length > 0 && (
          <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-800/50 dark:bg-rose-950/40 dark:text-rose-300">
            Could not load {traffic.failed.join(", ")}. {traffic.failed.length === 1 ? "Its" : "Their"} Hotspots are missing from the
            map.{" "}
            <button type="button" onClick={traffic.reload} className="font-semibold underline">
              Reload
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The operator layers: search, one row per operator (busiest first) with a
 * switch, and the bulk actions. Each row's count is "located Hotspots in the
 * packet range / every Hotspot that delivered for the operator in the window".
 * `listClassName` sizes the list's box: a floor plus `flex-1` where the panel
 * fills a card, a fixed height where it sits in a scrolling sheet.
 * `viewSwitch` is ViewSwitch's props; `alsoFiltered` the maker filter, if any.
 */
export function OperatorPicker({ traffic, shown, enabled, win, onToggle, onSetMany, onFit, viewSwitch, alsoFiltered = null, listClassName = "" }) {
  return (
    <PickerFrame
      traffic={traffic}
      viewSwitch={viewSwitch}
      help={
        <>
          <Tooltip content={OUI_HELP}>
            <button type="button" aria-label={`What's an OUI? ${OUI_HELP}`} className={HELP_TRIGGER}>
              What's an OUI?
            </button>
          </Tooltip>
          <Tooltip content={"Located Hotspots in the packet range,\nout of all that delivered for the operator in the time range.\nThe gap at full range is Hotspots with no asserted location."}>
            <button type="button" className={HELP_TRIGGER}>
              shown / all
            </button>
          </Tooltip>
        </>
      }
      searchPlaceholder="Search operator name or OUI number"
      searchLabel="Search operators"
      renderList={(q, query) => {
        const rows = q ? traffic.rows.filter((r) => r.search.includes(q)) : traffic.rows;
        return (
          <>
            {rows.map((row) => (
              <OperatorRow key={row.oui} row={row} counts={shown.perOui.get(row.oui)} win={win} checked={enabled.has(row.oui)} onToggle={onToggle} />
            ))}
            {rows.length === 0 && <p className="px-4 py-6 text-center text-xs text-content-tertiary">No operator matches “{query}”.</p>}
          </>
        );
      }}
      onSetMany={onSetMany}
      onFit={onFit}
      showing={`Showing ${fmt(enabled.size)} of ${fmt(traffic.rows.length)} operators`}
      alsoFiltered={alsoFiltered}
      listClassName={listClassName}
    />
  );
}

function MakerRow({ row, counts, loaded, win, checked, onToggle }) {
  const total = row.hotspots[win];
  const quiet = total === 0;
  const ready = loaded && counts;
  return (
    <label
      className={`flex cursor-pointer items-center gap-2.5 border-b border-border-muted px-3 py-1.5 transition last:border-b-0 hover:bg-surface-inset ${
        quiet ? "opacity-50" : ""
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onToggle(row.id, e.target.checked)}
        aria-label={row.name}
        className="h-4 w-4 shrink-0 rounded border-border text-accent focus:ring-accent/30"
      />
      <Swatch color={row.color} />
      <span className="block min-w-0 flex-1 truncate text-[13px] font-semibold leading-tight text-content" title={row.collection ?? undefined}>
        {row.name}
      </span>
      <span className="shrink-0 text-right tabular-nums leading-tight">
        <span className="block text-xs font-medium text-content">{quiet ? "0" : `${ready ? fmt(counts.pass) : "…"} / ${fmt(total)}`}</span>
        <span className="block text-[10.5px] text-content-tertiary">
          {quiet ? `no traffic in ${win}` : ready ? `${fmt(counts.passPackets)} packets` : "loading"}
        </span>
      </span>
    </label>
  );
}

/**
 * The manufacturer view's picker: one row per maker (most Hotspots first, then
 * "Unknown manufacturer"), with the operator picker's search, switches and bulk
 * actions. A maker spans every operator's file, so its counts wait for all of
 * them. Each row's count is "located Hotspots in the packet range on the
 * operators that are on / every Hotspot of the maker that delivered in the
 * window", a Hotspot counted once however many operators it delivered for.
 */
export function MakerPicker({ traffic, shown, enabled, win, onToggle, onSetMany, onFit, viewSwitch, alsoFiltered = null, listClassName = "" }) {
  const loaded = traffic.status === "ready";
  return (
    <PickerFrame
      traffic={traffic}
      viewSwitch={viewSwitch}
      help={
        <>
          <Tooltip content={MAKER_HELP}>
            <button type="button" aria-label={`What's a maker? ${MAKER_HELP}`} className={HELP_TRIGGER}>
              What's a maker?
            </button>
          </Tooltip>
          <Tooltip content={"Located Hotspots in the packet range on the operators that are on,\nout of every Hotspot of the maker that delivered in the time range.\nThe gap at full range is Hotspots with no asserted location."}>
            <button type="button" className={HELP_TRIGGER}>
              shown / all
            </button>
          </Tooltip>
        </>
      }
      searchPlaceholder="Search manufacturer name"
      searchLabel="Search manufacturers"
      renderList={(q, query) => {
        const rows = q ? traffic.makerRows.filter((r) => r.search.includes(q)) : traffic.makerRows;
        return (
          <>
            {rows.map((row) => (
              <MakerRow
                key={row.id}
                row={row}
                counts={shown.perMaker?.get(row.id)}
                loaded={loaded}
                win={win}
                checked={enabled.has(row.id)}
                onToggle={onToggle}
              />
            ))}
            {rows.length === 0 && <p className="px-4 py-6 text-center text-xs text-content-tertiary">No manufacturer matches “{query}”.</p>}
          </>
        );
      }}
      onSetMany={onSetMany}
      onFit={onFit}
      showing={`Showing ${fmt(enabled.size)} of ${fmt(traffic.makerRows.length)} manufacturers`}
      alsoFiltered={alsoFiltered}
      listClassName={listClassName}
    />
  );
}

// ---- notes ----

const WellKnownLink = ({ children }) => (
  <a href={WELL_KNOWN_REPO_URL} target="_blank" rel="noopener noreferrer">
    {children}
  </a>
);

export function AboutData({ index, namesLoaded, makersAvailable = false }) {
  return (
    <details className="group px-4 pb-3 text-xs text-content-secondary">
      <summary className="cursor-pointer select-none text-[11px] font-medium text-content-tertiary hover:text-content-secondary">
        About this data
      </summary>
      <ul className="mt-2 max-h-48 list-disc space-y-1.5 overflow-y-auto pl-4 leading-snug">
        <li>{OUI_HELP}</li>
        <li>
          {namesLoaded ? (
            <>
              Operator names come from Helium's <WellKnownLink>well-known list</WellKnownLink>. An operator that isn't on it shows by
              OUI number only. Operators add their name with a pull request there.
            </>
          ) : (
            <>
              Helium's <WellKnownLink>well-known list</WellKnownLink> of operator names didn't load, so every operator shows by OUI
              number only. Reload to try again.
            </>
          )}
        </li>
        {makersAvailable && (
          <>
            <li>{MAKER_HELP}</li>
            <li>
              Manufacturer names are the collection names on chain, so a distributor that issued Hotspots under its own name appears
              under that name. Data-only Hotspots are issued without a maker and appear as “Data-only Hotspots”. A Hotspot with no
              resolved maker is under “Unknown manufacturer”: the API has not read it yet, read it and found no IoT info account or
              collection, or does not know the Hotspot.
            </li>
            <li>
              The packet range applies per operator in the manufacturer view too: a Hotspot that delivered for two operators is two dots
              of one color.
            </li>
          </>
        )}
        <li>
          Counts are uplinks delivered to each operator per Hotspot, as reported by the Helium Packet Router. Join requests and
          copies dropped by multi-buy are not counted.
        </li>
        <li>Time ranges are full UTC calendar days ending {fmtDay(index.dataThrough, { year: true })}, the latest day in the data.</li>
        <li>
          Source: the Helium IoT utilization API (api-iot.heliumtools.org), rebuilt once a day after the previous UTC day
          completes.
        </li>
        <li>
          Dots sit at each Hotspot's on-chain asserted location. A Hotspot without one is counted in the totals but has no dot.
        </li>
        <li>
          Hotspot names are derived from each public key with the standard Helium name hash, so they match World Explorer.
        </li>
        <li>Several Hotspots can share one coordinate. Clicking a spot lists every Hotspot there.</li>
        {index.missingDays.length > 0 && (
          <li>
            Days missing from the 30-day range (totals are lower bounds): {index.missingDays.map((d) => fmtDay(d)).join(", ")}.
          </li>
        )}
      </ul>
    </details>
  );
}

// ---- a clicked spot ----

export function locationTitle(group) {
  const n = group.rows.length;
  if (n === 1) return "1 Hotspot here";
  return group.sameSpot ? `${fmt(n)} Hotspots at this location` : `${fmt(n)} Hotspots near this point`;
}

/**
 * A Hotspot's maker under its name. In the manufacturer view it carries the
 * maker's color (the dot's); in the operator view it is a quiet line, left out
 * when the maker is unknown. Nothing on a build without makers (`maker` null).
 */
function MakerLine({ maker, view, className = "" }) {
  if (!maker) return null;
  if (view === "maker") {
    return (
      <p className={`flex items-center gap-1.5 text-xs text-content-secondary ${className}`}>
        <Swatch color={maker.color} className="h-2.5 w-2.5" />
        <span className="min-w-0 truncate">{maker.name}</span>
      </p>
    );
  }
  if (maker.id === UNKNOWN_MAKER) return null;
  return <p className={`truncate text-[11px] text-content-tertiary ${className}`}>{maker.name}</p>;
}

function LocationRow({ row, rowsByOui, makerOf, view }) {
  const name = animalHash(row.address);
  const maker = makerOf ? makerOf(row) : null;
  const byMaker = view === "maker" && maker;
  return (
    <div className="border-t border-border-muted px-4 py-2.5 first:border-t-0">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-sm font-medium text-content">{name}</p>
        <a
          href={`${EXPLORER_BASE}${encodeURIComponent(row.address)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-1 text-[11px]"
        >
          World Explorer
          <ArrowTopRightOnSquareIcon className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>
      <div className="mt-0.5 flex items-center gap-1.5">
        <code className="font-mono text-[11px] text-content-tertiary" title={row.address}>
          {truncateString(row.address, 10, 6)}
        </code>
        <CopyButton text={row.address} size="h-3.5 w-3.5" label="Copy Hotspot key" />
        <a href={`/hotspot-map?keys=${encodeURIComponent(row.address)}`} className="ml-auto text-[11px]">
          On-chain details
        </a>
      </div>
      {byMaker && <MakerLine maker={maker} view={view} className="mt-1.5" />}
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {row.per.map(({ oui, packets }) => {
          const meta = rowsByOui.get(oui);
          return (
            <span key={oui} className="inline-flex min-w-0 items-center gap-1.5">
              {!byMaker && <Swatch color={meta?.color ?? "#888"} className="h-2.5 w-2.5" />}
              <OperatorName row={meta} oui={oui} className="text-content-secondary" />
              <span className="font-mono tabular-nums text-content">{fmt(packets)}</span>
            </span>
          );
        })}
        {row.per.length > 1 && (
          <span className="text-content-tertiary">
            total <span className="font-mono tabular-nums">{fmt(row.total)}</span>
          </span>
        )}
      </div>
      {!byMaker && <MakerLine maker={maker} view={view} className="mt-1" />}
    </div>
  );
}

/**
 * The Hotspots at a clicked spot, busiest first, each with its packets per
 * operator. `makerOf(row)` names a Hotspot's maker row (null on a build
 * without makers) and `view` says which the map is colored by.
 */
export function LocationRows({ group, rowsByOui, makerOf = null, view = "operator" }) {
  const more = group.rows.length - LOCATION_ROW_LIMIT;
  return (
    <>
      {group.rows.slice(0, LOCATION_ROW_LIMIT).map((row) => (
        <LocationRow key={row.address} row={row} rowsByOui={rowsByOui} makerOf={makerOf} view={view} />
      ))}
      {more > 0 && <p className="border-t border-border-muted px-4 py-2.5 text-xs text-content-tertiary">and {fmt(more)} more</p>}
    </>
  );
}

export function LocationCard({ group, rowsByOui, makerOf = null, view = "operator", win, onClose }) {
  return (
    <div className="pointer-events-auto flex max-h-full min-h-0 flex-col overflow-hidden rounded-xl bg-surface-raised shadow-soft">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-muted px-4 py-2.5">
        <div>
          <p className="text-sm font-semibold text-content">{locationTitle(group)}</p>
          <p className="text-[11px] text-content-tertiary">Packets delivered per operator, {win}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="rounded-md p-1 text-content-tertiary transition hover:bg-surface-inset hover:text-content"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <LocationRows group={group} rowsByOui={rowsByOui} makerOf={makerOf} view={view} />
      </div>
    </div>
  );
}

// ---- hover ----

/**
 * The hovered dot: its Hotspot, the operator it delivered for and its maker
 * (`hover.maker`, null on a build without makers). In the manufacturer view the
 * color dot is the maker's, so it moves to the maker's line.
 */
export function MapTooltip({ hover, view = "operator", win, tooltipRef, initialPos }) {
  const { row, point, packets, maker } = hover;
  const byMaker = view === "maker" && maker;
  return (
    <div
      ref={tooltipRef}
      className="lt-tooltip pointer-events-none absolute z-20 rounded-lg bg-surface-raised px-3 py-2 shadow-soft-lg"
      style={{ left: initialPos.x + 12, top: initialPos.y - 12 }}
    >
      <p className="text-sm font-medium text-content">{animalHash(point.address)}</p>
      {byMaker && <MakerLine maker={maker} view={view} className="mt-0.5" />}
      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-content-secondary">
        {!byMaker && <Swatch color={row.color} className="h-2.5 w-2.5" />}
        <OperatorName row={row} />
      </p>
      {!byMaker && <MakerLine maker={maker} view={view} />}
      <p className="mt-0.5 font-mono text-xs tabular-nums text-content">
        {fmt(packets)} <span className="font-sans text-content-tertiary">packets, {win}</span>
      </p>
    </div>
  );
}
