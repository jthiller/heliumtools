import { useLayoutEffect, useRef } from "react";
import { MinusIcon, PlusIcon } from "@heroicons/react/24/outline";

const LAYOUTS = {
  column: "flex-col divide-y",
  row: "flex-row-reverse divide-x divide-x-reverse", // reads "- +", tabs in, out
};

/**
 * A deck.gl map's zoom buttons. Render it beside <DeckGL> in the map's positioned
 * box, never inside <MapGL>: deck.gl's canvas lies over MapLibre's own controls and
 * owns the camera, so a NavigationControl there does nothing. The camera behind the
 * buttons is lib/useMapCamera.js.
 *
 * `layout` is "column" (+ over -) or "row" (- then +), `touch` makes 44 px targets,
 * and `className` says where it sits (offsets from the map's edges). With
 * `onResetNorth`, a compass that turns the map upright follows the other two while
 * `bearing` or `pitch` is not 0. It is added at the bottom of a column and the left
 * of a row, so hang a column from the top and a row from the right: + and - then
 * stay where they are. If the compass has the keyboard's focus when it goes, "Zoom
 * out" gets it, so that it is not lost to the page.
 */
export default function MapZoomControl({ onZoomIn, onZoomOut, onResetNorth, bearing = 0, pitch = 0, layout = "column", touch = false, className = "" }) {
  const zoomOut = useRef(null);
  const size = touch ? "h-11 w-11" : layout === "row" ? "h-7 w-8" : "h-8 w-8";
  const button = `flex items-center justify-center text-content transition hover:bg-surface-inset focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-text ${size}`;
  return (
    <div data-map-zoom="" className={`absolute z-10 flex overflow-hidden rounded-lg bg-surface-raised shadow-soft divide-border ${LAYOUTS[layout]} ${className}`}>
      <button type="button" onClick={onZoomIn} aria-label="Zoom in" className={button}>
        <PlusIcon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
      </button>
      <button ref={zoomOut} type="button" onClick={onZoomOut} aria-label="Zoom out" className={button}>
        <MinusIcon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
      </button>
      {onResetNorth && (bearing !== 0 || pitch !== 0) && (
        <Compass onClick={onResetNorth} bearing={bearing} focusNext={zoomOut} className={button} />
      )}
    </div>
  );
}

function Compass({ onClick, bearing, focusNext, className }) {
  const ref = useRef(null);
  // A layout effect's cleanup runs while the button is still in the page.
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (document.activeElement === button) focusNext.current?.focus();
    };
  }, [focusNext]);
  return (
    <button ref={ref} type="button" onClick={onClick} aria-label="Reset north" className={className}>
      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style={{ transform: `rotate(${-bearing}deg)` }}>
        <path d="M8 0.5 11.5 8h-7z" />
        <path d="M8 15.5 4.5 8h7z" opacity="0.35" />
      </svg>
    </button>
  );
}
