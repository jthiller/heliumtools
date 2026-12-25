// The manufacturer map's panels: the intro, the filters, the manufacturer list,
// the notes, a clicked spot, the tooltip and the zoom buttons. Presentational:
// state lives in HotspotManufacturers.jsx (search and the opened group aside),
// sentences in copy.js, colors in theme.js.
import { useEffect, useId, useRef, useState } from "react";
import animalHash from "angry-purple-tiger";
import { ArrowTopRightOnSquareIcon, CheckIcon, ChevronUpIcon, MagnifyingGlassIcon, MinusIcon, PlusIcon, XMarkIcon } from "@heroicons/react/24/outline";
import Tooltip from "../components/Tooltip.jsx";
import { COPY } from "./copy.js";
import {
  OTHER_KEY,
  SCOPES,
  TRAFFICS,
  TYPES,
  daysSince,
  fmtCount,
  fmtShare,
  groupCount,
  groupHex,
  searchRows,
  swatchHex,
} from "./data.js";

const EXPLORER_BASE = "https://world.helium.com/en/network/iot/hotspot/";
/** Hotspots named for one clicked spot; the rest are counted. */
const SPOT_ROW_LIMIT = 60;
const SKELETON_LIMIT = 5;
/** Days behind today at which the data day is called out as old. */
const STALE_DAYS = 3;

/** The focus ring of a button on a panel. */
export const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40";
const SMALL_BUTTON = `rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-content-secondary transition hover:bg-surface-inset hover:text-content ${FOCUS}`;
const TEXT_BUTTON = `rounded font-medium text-content underline underline-offset-2 hover:opacity-80 ${FOCUS}`;

export function Spinner({ className = "h-4 w-4" }) {
  return (
    <svg className={`shrink-0 animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}

function SectionLabel({ children, id, as: Tag = "h2", className = "" }) {
  return (
    <Tag id={id} className={`text-[10px] font-semibold uppercase tracking-widest text-content-secondary ${className}`}>
      {children}
    </Tag>
  );
}

function Swatch({ color, className = "h-3 w-3" }) {
  return (
    <span aria-hidden="true" className={`${className} shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15`} style={{ background: color }} />
  );
}

/**
 * One choice of a few, as joined segments: one tab stop, and the arrow keys move
 * and select. `options` is [[value, label]]. A disabled one can't be chosen.
 */
function Segmented({ options, value, onChange, disabled = [], columns, className = "", ...aria }) {
  const box = useRef(null);
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const open = options.map(([v]) => v).filter((v) => !disabled.includes(v));
    const next = open[(open.indexOf(value) + step + open.length) % open.length];
    if (next === value) return;
    onChange(next);
    box.current.querySelector(`[data-value="${next}"]`)?.focus();
  };
  return (
    <div
      ref={box}
      role="radiogroup"
      onKeyDown={onKeyDown}
      className={`grid overflow-hidden rounded-lg border border-border ${className}`}
      style={{ gridTemplateColumns: columns ?? `repeat(${options.length}, 1fr)` }}
      {...aria}
    >
      {options.map(([v, label], i) => {
        const checked = v === value;
        const off = disabled.includes(v);
        return (
          <button
            key={v}
            type="button"
            role="radio"
            data-value={v}
            aria-checked={checked}
            aria-disabled={off || undefined}
            tabIndex={checked ? 0 : -1}
            onClick={() => !off && !checked && onChange(v)}
            className={`h-[30px] whitespace-nowrap px-1 text-center text-xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 max-md:h-9 ${
              i > 0 ? "border-l border-border" : ""
            } ${checked ? "bg-accent-surface font-semibold text-accent-text" : off ? "cursor-default text-content opacity-50" : "text-content hover:bg-surface-inset"}`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

function ErrorBox({ children }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-snug text-rose-700 dark:border-rose-800/50 dark:bg-rose-950/40 dark:text-rose-300"
    >
      {children}
    </p>
  );
}

const PrimaryButton = ({ onClick, children }) => (
  <button type="button" onClick={onClick} className={`rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 ${FOCUS}`}>
    {children}
  </button>
);

const Loading = ({ children, className = "" }) => (
  <span className={`flex items-center gap-2 ${className}`}>
    <Spinner className="h-3.5 w-3.5" />
    {children}
  </span>
);

// ---- the intro ----

/** Why there is no map, with the way out when there is one. Only for a failure that left no index. */
export function StatusBlock({ error, onRetry }) {
  if (error === "unpublished") return <p className="mt-2.5 rounded-lg bg-surface-inset px-3 py-2 text-xs leading-snug text-content">{COPY.unpublished}</p>;
  const outdated = error === "format";
  return (
    <div className="mt-2.5 space-y-2.5">
      <ErrorBox>{outdated ? COPY.outdated : COPY.indexFailed}</ErrorBox>
      <PrimaryButton onClick={outdated ? () => window.location.reload() : onRetry}>{outdated ? COPY.reload : COPY.tryAgain}</PrimaryButton>
    </div>
  );
}

const Coverage = ({ totals }) => (
  <p className="mt-1.5 text-xs leading-snug text-content-secondary">
    {COPY.coverage(totals).map((part, i) =>
      typeof part === "number" ? (
        <span key={i} className="font-mono font-semibold tabular-nums text-content">
          {fmtCount(part)}
        </span>
      ) : (
        part
      ),
    )}
  </p>
);

/** The page's title, what it shows and the day it shows it for. `compact` leaves out the subtitle (phones). */
export function PageIntro({ status, error, index, onRetry, compact = false }) {
  return (
    <div>
      <h1 className="font-display text-base font-semibold tracking-[-0.01em] text-content">{COPY.title}</h1>
      {!compact && <p className="mt-0.5 text-xs leading-snug text-content-secondary">{COPY.subtitle}</p>}
      {index ? (
        <p className="mt-2 text-xs font-medium leading-snug text-content">{COPY.day(index.day, daysSince(index.day) >= STALE_DAYS)}</p>
      ) : (
        status === "index" && (
          <p role="status" className="mt-2 text-xs font-medium leading-snug text-content">
            <Loading>{COPY.loadingIndex}</Loading>
          </p>
        )
      )}
      <p className={`${index || status === "index" ? "mt-0.5" : "mt-2"} text-xs leading-snug text-content-secondary`}>{COPY.definition}</p>
      {index && <Coverage totals={index.totals} />}
      {status === "error" && !index && <StatusBlock error={error} onRetry={onRetry} />}
    </div>
  );
}

// ---- type and traffic ----

/** The filters, folded into a sentence until opened. `trafficData` is the index's `traffic`; without it there is no traffic filter. */
export function FiltersFold({ type, onType, traffic, onTraffic, trafficData, disabled, onReset }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const set = type !== TYPES[0] || traffic !== TRAFFICS[0];
  return (
    <div>
      <div className="flex items-start justify-between gap-3 text-xs leading-snug">
        <p className={set ? "text-content" : "text-content-secondary"}>
          {COPY.filters({ type, traffic }, trafficData)}
          {set && !disabled && (
            <>
              {" "}
              <button type="button" onClick={onReset} className={TEXT_BUTTON}>
                {COPY.reset}
              </button>
            </>
          )}
        </p>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          disabled={disabled}
          aria-expanded={open}
          aria-controls={id}
          className={`flex shrink-0 items-center gap-1 rounded font-medium text-content-secondary transition hover:text-content disabled:pointer-events-none disabled:opacity-50 max-md:-my-2 max-md:py-2 ${FOCUS}`}
        >
          {open ? COPY.hideFilters : COPY.showFilters}
          <ChevronUpIcon className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${open ? "" : "rotate-180"}`} aria-hidden="true" />
        </button>
      </div>
      <div id={id} hidden={!open} className="mt-3 space-y-3">
        <div>
          <SectionLabel as="h3" id={`${id}-type`} className="mb-1.5">
            {COPY.type}
          </SectionLabel>
          <Segmented aria-labelledby={`${id}-type`} options={TYPES.map((v) => [v, COPY.types[v]])} value={type} onChange={onType} />
        </div>
        {trafficData && (
          <div>
            <SectionLabel as="h3" id={`${id}-traffic`} className="mb-1.5">
              {COPY.traffic}
            </SectionLabel>
            <Segmented
              aria-labelledby={`${id}-traffic`}
              options={TRAFFICS.map((v) => [v, COPY.traffics[v]])}
              value={traffic}
              onChange={onTraffic}
              columns="0.7fr 1.6fr 0.7fr"
            />
            <p className="mt-1 text-[11px] text-content-secondary">{COPY.trafficWindow(trafficData)}</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- the manufacturers ----

const percent = (n, total) => (total > 0 ? Math.min(100, (100 * n) / total) : 0);

/** The whole split as one bar: the colored manufacturers, those picked from the others, the rest, Unknown. */
function ShareBar({ rows, counts, colors, picks, isDark }) {
  if (!counts) return <div className="h-2.5 rounded-full bg-surface-inset" />;
  const own = (r) => ({ key: r.key, name: r.name, n: counts.bySlot[r.slot], color: colors[r.slot] });
  const picked = rows.filter((r) => r.group === "other" && picks.includes(r.key)).map(own);
  const others = groupCount(rows, counts.bySlot);
  const groupSize = rows.filter((r) => r.group === "other").length;
  const segments = [
    ...rows.filter((r) => r.group === "colored").map(own),
    ...picked,
    { key: OTHER_KEY, name: COPY.others(groupSize), n: others - picked.reduce((n, s) => n + s.n, 0), color: groupHex(picks, isDark) },
    ...rows.filter((r) => r.group === "unknown").map(own),
  ].filter((s) => s.n > 0);
  const spoken = segments
    .filter((s) => !picked.includes(s))
    .map((s) => ({ name: s.name, share: fmtShare(s.key === OTHER_KEY ? others : s.n, counts.total) }));
  return (
    <div
      role="img"
      aria-label={COPY.shareBar(spoken)}
      className={`flex h-2.5 gap-0.5 overflow-hidden rounded-full ${segments.length ? "" : "bg-surface-inset"}`}
    >
      {segments.map((s) => (
        <span key={s.key} className="min-w-[2px]" style={{ flex: `${s.n} 1 0%`, background: s.color }} />
      ))}
    </div>
  );
}

const ROW = "flex h-10 w-full items-start gap-2.5 px-4 pt-[6px] text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 max-md:h-11 max-md:pt-2 [&>span:first-child]:mt-0.5";
const LINE = "relative border-b border-border-muted last:border-b-0";

/**
 * One row. `detail` is small text right after the name, which gives way to the
 * name when the row is too narrow for both; `note` is the group's, which doesn't.
 * `count` null means not known yet, `networkCount` null the network scope. The
 * columns and the height are the same either way.
 */
function Row({ rowKey, name, detail, note, color, count, total, networkCount, networkTotal, picked, faded, indent, control, onToggle }) {
  const inView = networkCount !== null;
  const own = count === null ? "" : fmtShare(count, total);
  const network = inView ? fmtShare(networkCount, networkTotal) : null;
  const fullName = detail ? `${name} ${detail}` : name;
  return (
    <button
      type="button"
      data-maker={rowKey}
      aria-pressed={picked}
      aria-label={COPY.row({ name: `${fullName}${note ?? ""}`, count, share: own, networkShare: network })}
      title={fullName}
      onClick={() => onToggle(rowKey)}
      className={`${ROW} ${indent ? "!pl-[38px]" : ""} ${picked ? "bg-accent-surface" : "hover:bg-surface-inset"}`}
    >
      <Swatch color={color} />
      <span className="min-w-0 flex-1">
        <span className={`flex h-4 items-center ${control ? "pr-3.5" : ""}`}>
          <span
            className={`${detail ? "shrink-0 whitespace-nowrap" : "truncate"} font-semibold leading-4 ${note ? "text-xs" : "text-[13px]"} ${faded || count === 0 ? "text-content-secondary" : "text-content"}`}
          >
            {name}
          </span>
          {detail && <span className="ml-1.5 min-w-0 truncate text-[10.5px] leading-4 text-content-secondary">{detail}</span>}
          {note && <span className="shrink-0 whitespace-nowrap text-[10.5px] leading-4 text-content-secondary">{note}</span>}
          {picked && <CheckIcon className="ml-1 h-3.5 w-3.5 shrink-0 text-accent-text" strokeWidth={2.5} aria-hidden="true" />}
        </span>
        <span aria-hidden="true" className="relative mt-[5px] block h-1 rounded-full bg-surface-inset">
          <span
            className="block h-full rounded-full transition-[width] duration-200 motion-reduce:transition-none"
            style={{ width: `${count === null ? 0 : percent(count, total)}%`, minWidth: count > 0 ? 2 : 0, background: color }}
          />
          {inView && (
            <span
              className="absolute -top-0.5 h-2 w-0.5 -translate-x-1/2 bg-content"
              style={{ left: `clamp(1px, ${percent(networkCount, networkTotal)}%, calc(100% - 1px))` }}
            />
          )}
        </span>
      </span>
      <span className="w-[102px] shrink-0 text-right tabular-nums">
        <span className="flex h-4 items-center justify-end text-xs leading-4 text-content">
          <span className="w-12 font-medium">{count === null ? COPY.unknownCount : fmtCount(count)}</span>
          <span className="w-[54px]">{own}</span>
        </span>
        <span className="block h-[13px] text-[10.5px] leading-[13px] text-content-secondary">{inView ? COPY.networkShare(network) : null}</span>
      </span>
    </button>
  );
}

/**
 * The manufacturers: the scope, the split, and one row each. Clicking a row
 * isolates its dots. `slotColors` and `slotOn` are data.js slotHex and slotMask
 * for `picks`. `counts` ({ bySlot, total }, null while not known) is for the
 * scope on show and `networkCounts` for the whole network, both under the same
 * type and traffic. `state` is "loading", "failed" (the dots; the counts stand
 * unless a filter is set) or "ready". `listClassName` gives the list a floor and its own scroller; without it
 * the rows sit in the page's flow (the phone's sheet).
 */
export function ManufacturerPanel({
  index,
  rows,
  slotColors,
  slotOn,
  picks,
  isDark,
  onToggle,
  onClear,
  onFit,
  counts,
  networkCounts,
  scope,
  onScope,
  filtered,
  state,
  onRetry,
  listClassName,
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const membersId = useId();
  const labelId = useId();
  const colors = swatchHex(slotColors, slotOn, isDark);
  const inView = scope === "view";

  const found = searchRows(rows, query).filter((r) => r.group !== "unknown" || r.located > 0);
  const others = rows.filter((r) => r.group === "other");
  const othersPicked = others.filter((r) => picks.includes(r.key)).length;
  const groupOn = picks.includes(OTHER_KEY);

  const line = {
    total: counts?.total ?? 0,
    networkTotal: networkCounts?.total ?? 0,
    onToggle,
  };
  const maker = (row, indent) => (
    <li key={row.key} className={LINE}>
      <Row
        {...line}
        rowKey={row.key}
        name={row.name}
        detail={row.foldedIn.length ? COPY.foldedIn(row.foldedIn.map((m) => m.name)) : null}
        color={colors[row.slot]}
        count={counts ? counts.bySlot[row.slot] : null}
        networkCount={inView && networkCounts ? networkCounts.bySlot[row.slot] : null}
        picked={picks.includes(row.key)}
        faded={!slotOn[row.slot]}
        indent={indent}
      />
    </li>
  );

  const flat = query.trim() !== "";
  const list = (
    <ul aria-label={COPY.manufacturers}>
      {found.filter((r) => flat || r.group === "colored").map((r) => maker(r))}
      {!flat && others.length > 0 && (
        <li className={LINE}>
          <Row
            {...line}
            rowKey={OTHER_KEY}
            name={COPY.others(others.length)}
            note={!open && othersPicked > 0 ? COPY.othersPicked(othersPicked) : null}
            color={groupHex(picks, isDark)}
            count={counts ? groupCount(rows, counts.bySlot) : null}
            networkCount={inView && networkCounts ? groupCount(rows, networkCounts.bySlot) : null}
            picked={groupOn}
            faded={picks.length > 0 && !groupOn}
            control
          />
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls={membersId}
            aria-label={open ? COPY.hideOthers : COPY.showOthers}
            className={`absolute right-[115px] top-0 flex h-7 w-7 items-center justify-center rounded text-content-secondary transition hover:text-content max-md:right-[107px] max-md:h-11 max-md:w-11 max-md:items-start max-md:pt-[9px] ${FOCUS}`}
          >
            <ChevronUpIcon className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${open ? "" : "rotate-180"}`} strokeWidth={2} aria-hidden="true" />
          </button>
          <ul id={membersId} hidden={!open} aria-label={COPY.others(others.length)} className="border-t border-border-muted">
            {open && others.map((r) => maker(r, true))}
          </ul>
        </li>
      )}
      {!flat && found.filter((r) => r.group === "unknown").map((r) => maker(r))}
    </ul>
  );
  const empty = flat && found.length === 0 && <p className="px-4 py-6 text-center text-xs text-content-secondary">{COPY.searchEmpty(query.trim())}</p>;

  return (
    <div className="flex flex-1 flex-col">
      <div className="px-4 pt-3">
        <div className="flex items-baseline justify-between gap-2">
          <SectionLabel id={labelId}>{COPY.manufacturers}</SectionLabel>
          <Tooltip content={COPY.help(rows)}>
            <button
              type="button"
              aria-label={`${COPY.helpTrigger} ${COPY.help(rows)}`}
              className={`cursor-help rounded text-[11px] text-content-secondary underline decoration-dotted underline-offset-2 hover:text-content ${FOCUS}`}
            >
              {COPY.helpTrigger}
            </button>
          </Tooltip>
        </div>
        <Segmented
          aria-label={COPY.scope}
          className="mt-1.5"
          options={SCOPES.map((v) => [v, COPY.scopes[v]])}
          value={scope}
          onChange={onScope}
          disabled={state === "ready" ? [] : ["view"]}
        />
        <p role="status" className="mt-2 min-h-[18px] text-xs leading-[18px] text-content-secondary">
          {state === "loading" ? (
            <Loading className="h-[18px]">{COPY.loadingDots}</Loading>
          ) : (
            state === "ready" &&
            counts &&
            COPY.scopeSentence({ scope, count: counts.total, total: networkCounts.total, located: index.totals.located, filtered })
          )}
        </p>
        <div className="mt-1.5">
          <ShareBar rows={rows} counts={counts} colors={colors} picks={picks} isDark={isDark} />
        </div>
        {state === "failed" && (
          <div className="mt-2.5 space-y-2">
            <ErrorBox>{counts ? COPY.dotsFailed : COPY.dotsFailedFiltered}</ErrorBox>
            <PrimaryButton onClick={onRetry}>{COPY.tryAgain}</PrimaryButton>
          </div>
        )}
        <div className="relative mt-2.5">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-tertiary" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={COPY.search}
            autoComplete="off"
            aria-label={COPY.search}
            // Under 16px, iOS zooms the page when the field takes focus.
            className="block h-8 w-full rounded-lg border border-border bg-surface-raised py-0 pl-8 pr-2.5 text-xs text-content placeholder:text-content-secondary focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 max-md:h-10 max-md:text-base"
          />
        </div>
      </div>

      {listClassName ? (
        // The scroller is out of flow, so the rows never add to the card's own
        // height: the box around it has a floor and takes what is left, and the
        // card grows by exactly what "About this data" adds.
        <div className={`relative mt-2 border-y border-border-muted ${listClassName}`}>
          <div className="absolute inset-0 overflow-y-auto">
            {list}
            {empty}
          </div>
        </div>
      ) : (
        <div className="mt-2 border-y border-border-muted">
          {list}
          {empty}
        </div>
      )}

      <div className="flex items-center justify-between px-4 py-2.5">
        <button
          type="button"
          aria-disabled={picks.length === 0 || undefined}
          onClick={() => picks.length > 0 && onClear()}
          className={`${SMALL_BUTTON} max-md:py-2 ${picks.length === 0 ? "cursor-default opacity-50" : ""}`}
        >
          {COPY.showAll}
        </button>
        <button type="button" onClick={onFit} className={`${SMALL_BUTTON} max-md:py-2`}>
          {COPY.fitMap}
        </button>
      </div>
    </div>
  );
}

// ---- notes ----

export function AboutData({ index, rows }) {
  const { before, link, after } = COPY.source;
  return (
    <details className="px-4 pb-3 text-xs text-content-secondary">
      <summary className={`cursor-pointer select-none rounded font-medium hover:text-content ${FOCUS}`}>{COPY.about}</summary>
      <ul tabIndex={0} aria-label={COPY.about} className={`mt-2 max-h-48 list-disc space-y-1.5 overflow-y-auto pl-4 leading-snug max-md:max-h-none ${FOCUS}`}>
        {COPY.aboutNotes(index, rows).map((note) => (
          <li key={note}>{note}</li>
        ))}
        <li>
          {before}
          <a href="/iot-api">{link}</a>
          {after}
        </li>
      </ul>
    </details>
  );
}

// ---- a clicked spot ----

/** The spot's manufacturers, most Hotspots first, by name and never grouped. */
function SpotSplit({ rows, summary, slotColors }) {
  const present = rows.filter((r) => summary.bySlot[r.slot] > 0).sort((a, b) => summary.bySlot[b.slot] - summary.bySlot[a.slot] || a.slot - b.slot);
  return (
    <ul className="px-4 py-2">
      {present.map((r) => (
        <li key={r.key} className="flex h-7 items-center gap-2.5 text-xs tabular-nums text-content">
          <Swatch color={slotColors[r.slot]} />
          <span className="min-w-0 flex-1 truncate text-[13px]">{r.name}</span>
          <span className="shrink-0 font-medium">{fmtCount(summary.bySlot[r.slot])}</span>
          <span className="w-12 shrink-0 text-right">{fmtShare(summary.bySlot[r.slot], summary.total)}</span>
        </li>
      ))}
    </ul>
  );
}

function SpotRow({ hotspot, row, color }) {
  const name = hotspot.name ?? animalHash(hotspot.address);
  return (
    <li className="border-t border-border-muted px-4 py-2.5 first:border-t-0">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate text-sm font-medium text-content" title={name}>
          {name}
        </p>
        <a
          href={`${EXPLORER_BASE}${encodeURIComponent(hotspot.address)}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${COPY.explorer}: ${name}`}
          className={`inline-flex shrink-0 items-center gap-1 rounded text-[11px] ${FOCUS}`}
        >
          {COPY.explorer}
          <ArrowTopRightOnSquareIcon className="h-3 w-3" aria-hidden="true" />
        </a>
      </div>
      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-content">
        <Swatch color={color} className="h-2.5 w-2.5" />
        {COPY.spotManufacturer(row.name, row.foldedIn.find((m) => m.id === hotspot.makerId)?.name)}
      </p>
      <p className="mt-0.5 text-xs text-content-secondary">{COPY.spotDetail(hotspot)}</p>
    </li>
  );
}

/** Placeholders for the names on their way. A fast answer never shows them. */
function SpotSkeleton({ count }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className="space-y-2 px-4 py-2.5">
      <p role="status" className="text-xs text-content-secondary">
        {COPY.spotLoading}
      </p>
      {Array.from({ length: Math.min(count, SKELETON_LIMIT) }, (_, i) => (
        <div key={i} className="h-[58px] animate-pulse rounded bg-surface-inset motion-reduce:animate-none" />
      ))}
    </div>
  );
}

/**
 * What is at a clicked spot: its split by manufacturer, and under it the named
 * Hotspots, or the way to them when the click covers too many places. `names` is
 * { status, rows, failed: null | "some" | "all", note } from the page.
 */
export function SpotBody({ summary, day, rows, slotColors, names, onRetry, onZoomIn }) {
  const manufacturers = summary.bySlot.reduce((n, c) => n + (c > 0 ? 1 : 0), 0);
  const far = names.status === "far";
  const more = names.rows.length - SPOT_ROW_LIMIT;
  // A single manufacturer is named by its Hotspots' own rows, once there are any.
  const split = far || manufacturers > 1 || (names.status === "ready" && names.rows.length === 0);
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {split && <SpotSplit rows={rows} summary={summary} slotColors={slotColors} />}
        {names.status === "loading" && (
          <div className={split ? "border-t border-border-muted" : ""}>
            <SpotSkeleton count={summary.total} />
          </div>
        )}
        {names.rows.length > 0 && (
          <ul className={split ? "border-t border-border-muted" : ""}>
            {names.rows.slice(0, SPOT_ROW_LIMIT).map((h) => (
              <SpotRow key={h.address} hotspot={h} row={rows[h.slot]} color={slotColors[h.slot]} />
            ))}
          </ul>
        )}
        {more > 0 && <p className="border-t border-border-muted px-4 py-2.5 text-xs text-content-secondary">{COPY.more(more)}</p>}
        {names.note && <p className="border-t border-border-muted px-4 py-2.5 text-xs leading-snug text-content-secondary">{COPY.spotNotes[names.note](day)}</p>}
        {names.failed && (
          <div className="flex items-center justify-between gap-3 border-t border-border-muted px-4 py-2.5 text-xs text-content">
            <span role="alert">{names.failed === "all" ? COPY.spotFailed : COPY.spotPartlyFailed}</span>
            <button type="button" onClick={onRetry} className={`${SMALL_BUTTON} shrink-0`}>
              {COPY.tryAgain}
            </button>
          </div>
        )}
      </div>
      {far && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border-muted px-4 py-2.5 text-xs text-content-secondary">
          {COPY.spotFar}
          <button type="button" onClick={onZoomIn} className={`${SMALL_BUTTON} shrink-0 max-md:py-2`}>
            {COPY.zoomIn}
          </button>
        </div>
      )}
    </>
  );
}

/** The clicked spot beside the map (desktop). */
export function SpotCard({ day, onClose, ...body }) {
  const title = COPY.spotTitle(body.summary.total);
  return (
    <section data-spot aria-label={title} className="pointer-events-auto flex max-h-full min-h-0 flex-col overflow-hidden rounded-xl bg-surface-raised shadow-soft">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-muted px-4 py-2.5">
        <div>
          <h2 className="text-sm font-semibold text-content">{title}</h2>
          <p className="text-[11px] text-content-secondary">{COPY.spotDay(day)}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={COPY.close}
          className={`rounded-md p-1 text-content-secondary transition hover:bg-surface-inset hover:text-content ${FOCUS}`}
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>
      <SpotBody day={day} {...body} />
    </section>
  );
}

// ---- the phone's sheet ----

/** The collapsed sheet: one line, all of it a button. */
export function SheetSummary({ text, action, onOpen }) {
  return (
    <button type="button" onClick={onOpen} className={`flex w-full items-center gap-2 px-4 pb-4 pt-1 text-left ${FOCUS}`}>
      <span className="min-w-0 truncate text-sm font-semibold text-content">{text}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-content-secondary">
        {action}
        <ChevronUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </button>
  );
}

// ---- on the map ----

/** Names the manufacturer of the dot under the pointer, whatever color the dot has. */
export function MapTooltip({ row, color, tooltipRef, initialPos }) {
  return (
    <div
      ref={tooltipRef}
      className="pointer-events-none absolute z-20 flex items-center gap-2 whitespace-nowrap rounded-lg bg-surface-raised px-3 py-2 text-sm font-medium text-content shadow-soft-lg"
      style={{ left: initialPos.x + 12, top: initialPos.y - 12 }}
    >
      <Swatch color={color} className="h-2.5 w-2.5" />
      {row.name}
    </div>
  );
}

/** The map's zoom: side by side at the bottom right, clear of a clicked spot's card, or stacked at a phone's top left. */
export function ZoomControl({ onZoomIn, onZoomOut, isMobile }) {
  const button = `flex items-center justify-center text-content transition hover:bg-surface-inset focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${
    isMobile ? "h-11 w-11" : "h-7 w-8"
  }`;
  return (
    <div
      className={`absolute z-10 flex overflow-hidden rounded-lg bg-surface-raised shadow-soft ${
        isMobile ? "left-3 top-3 flex-col divide-y divide-border" : "bottom-9 right-4 flex-row-reverse divide-x divide-x-reverse divide-border"
      }`}
    >
      <button type="button" onClick={onZoomIn} aria-label={COPY.zoomIn} className={button}>
        <PlusIcon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
      </button>
      <button type="button" onClick={onZoomOut} aria-label={COPY.zoomOut} className={button}>
        <MinusIcon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * The basemap's credits, beside the map and not in it: MapLibre's own control
 * lies under deck.gl's canvas, where dots cover it and its links can't be clicked.
 * At the top on phones, where the sheet would cover it.
 */
export function MapCredits({ isMobile }) {
  return (
    <p
      className={`absolute right-0 z-[5] flex gap-1.5 whitespace-nowrap bg-surface-raised px-1.5 py-0.5 text-[11px] leading-4 text-content-secondary ${
        isMobile ? "top-0 rounded-bl-md" : "bottom-0 rounded-tl-md"
      }`}
    >
      {COPY.credits.map(({ before, link, href, after }) => (
        <span key={link}>
          {before}
          <a href={href} target="_blank" rel="noopener noreferrer" className={`rounded !text-content-secondary underline-offset-2 hover:underline ${FOCUS}`}>
            {link}
          </a>
          {after}
        </span>
      ))}
    </p>
  );
}
