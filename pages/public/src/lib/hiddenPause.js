// Closes a page's live stream once its tab has been hidden for a while.
//
// An open Multi-Gateway stream keeps a Durable Object awake, which Cloudflare
// bills for all of that time, and an open price stream makes one poll every 15
// seconds. A tab forgotten in the background would do that around the clock.

/** How long a hidden tab keeps its stream, so a quick look elsewhere costs nothing. */
export const HIDDEN_PAUSE_MS = 5 * 60_000;

/**
 * Calls `onPause` once the document has been hidden for `delayMs`, and
 * `onVisible(wasPaused)` each time it is shown again. A page that is opened in
 * a background tab counts as hidden from the start. Returns a function that
 * stops watching.
 */
export function pauseWhileHidden({ onPause, onVisible, delayMs = HIDDEN_PAUSE_MS, doc = document }) {
  let timer = null;
  let paused = false;

  const onChange = () => {
    if (doc.visibilityState === "visible") {
      clearTimeout(timer);
      timer = null;
      const wasPaused = paused;
      paused = false;
      onVisible(wasPaused);
    } else if (timer === null && !paused) {
      timer = setTimeout(() => {
        timer = null;
        paused = true;
        onPause();
      }, delayMs);
    }
  };

  doc.addEventListener("visibilitychange", onChange);
  if (doc.visibilityState !== "visible") onChange();

  return () => {
    clearTimeout(timer);
    doc.removeEventListener("visibilitychange", onChange);
  };
}
