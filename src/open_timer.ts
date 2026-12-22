import { logger } from "./log";

// How long a file takes from the click to the picture. A slow one goes to the log (Ctrl+P, "?") with the time
// of each step, so that the slow step is known.

const SLOW_MS = 300;
const opens = new Map<string, { at: number; steps: string[] }>();

export function openStarted(path: string) {
  opens.clear(); // only the last click counts
  opens.set(path, { at: performance.now(), steps: [] });
}

export function openStep(path: string, step: string) {
  const o = opens.get(path);
  o?.steps.push(`${step} ${Math.round(performance.now() - o.at)}`);
}

/** The content is in the page: the timer ends with the frame that draws it. */
export function openDone(path: string) {
  const o = opens.get(path);
  if (!o) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (opens.get(path) !== o) return;
      opens.delete(path);
      const ms = performance.now() - o.at;
      const kind = path.split("/").pop()!.split(".").pop();
      if (ms >= SLOW_MS) logger.warn("open", `Slow to open a file (${kind}): ${o.steps.join(", ")}, visible ${Math.round(ms)}`, ms);
    }),
  );
}
