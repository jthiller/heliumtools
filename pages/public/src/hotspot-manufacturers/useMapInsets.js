import { useCallback, useLayoutEffect, useState } from "react";

/** The map box and what covers it, in whole px: the sidebar's column on the left, the sheet at the bottom. */
function measure(box, sidebar, sheet) {
  const b = box.getBoundingClientRect();
  const side = sidebar?.getBoundingClientRect();
  const low = sheet?.getBoundingClientRect();
  return {
    width: Math.round(b.width),
    height: Math.round(b.height),
    left: side?.width ? Math.max(0, Math.round(side.right - b.left)) : 0,
    bottom: low?.height ? Math.max(0, Math.round(b.bottom - low.top)) : 0,
  };
}

/**
 * { layout, read }. `layout` is { width, height, left, bottom }, null before the
 * first layout, and changes only when a rounded value does; `read()` measures
 * now. The sidebar counts as covering its whole column. A clicked spot's card is
 * not counted, so opening one changes no number. `isMobile` says which of the
 * two panels is on the page.
 */
export default function useMapInsets(boxRef, sidebarRef, sheetRef, isMobile) {
  const [layout, setLayout] = useState(null);
  const read = useCallback(() => measure(boxRef.current, sidebarRef.current, sheetRef.current), [boxRef, sidebarRef, sheetRef]);

  useLayoutEffect(() => {
    const update = () =>
      setLayout((prev) => {
        const next = read();
        return prev && Object.keys(next).every((k) => prev[k] === next[k]) ? prev : next;
      });
    update();
    const observer = new ResizeObserver(update);
    for (const { current } of [boxRef, sidebarRef, sheetRef]) if (current) observer.observe(current);
    return () => observer.disconnect();
  }, [read, isMobile, boxRef, sidebarRef, sheetRef]);

  return { layout, read };
}
