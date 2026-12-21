import { logger } from "../log";

/**
 * Records how scrolling behaves on this machine: the wheel events WebKitGTK delivers and the gaps
 * between painted frames. The summary goes to the log (~/.config/sash/sash.log).
 */
export interface ScrollSample {
  t: number;
  deltaY: number;
  deltaMode: number;
  wheelDeltaY: number;
}

export interface ScrollSummary {
  events: number;
  /** Median and largest |deltaY| in pixels, for pixel-mode events. */
  medianDelta: number;
  maxDelta: number;
  lineModeEvents: number;
  /** Events whose old wheelDeltaY is 0 although deltaY is not: Monaco drops them. */
  droppedByMonaco: number;
  /** Median and largest gap between two wheel events, in ms. */
  medianEventGap: number;
  maxEventGap: number;
  /** Frames while scrolling: median and 95th percentile gap, and frames over 25 ms. */
  medianFrame: number;
  p95Frame: number;
  slowFrames: number;
  frames: number;
}

const pct = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))] * 10) / 10;
};

export function summarizeScroll(samples: ScrollSample[], frameGaps: number[]): ScrollSummary {
  const px = samples.filter((s) => s.deltaMode === 0).map((s) => Math.abs(s.deltaY));
  const gaps = samples.slice(1).map((s, i) => s.t - samples[i].t);
  return {
    events: samples.length,
    medianDelta: pct(px, 0.5),
    maxDelta: Math.round(Math.max(0, ...px) * 10) / 10,
    lineModeEvents: samples.filter((s) => s.deltaMode !== 0).length,
    droppedByMonaco: samples.filter((s) => s.deltaY !== 0 && s.wheelDeltaY === 0).length,
    medianEventGap: pct(gaps, 0.5),
    maxEventGap: Math.round(Math.max(0, ...gaps)),
    medianFrame: pct(frameGaps, 0.5),
    p95Frame: pct(frameGaps, 0.95),
    slowFrames: frameGaps.filter((g) => g > 25).length,
    frames: frameGaps.length,
  };
}

/** Records for `ms` milliseconds. Frames count only within 150 ms of a wheel event. */
export function recordScrolling(ms = 6000): Promise<ScrollSummary> {
  const samples: ScrollSample[] = [];
  const frameGaps: number[] = [];
  let raf = 0;
  let last = 0;
  const onWheel = (e: WheelEvent) => {
    const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY ?? 0;
    samples.push({ t: e.timeStamp, deltaY: e.deltaY, deltaMode: e.deltaMode, wheelDeltaY: legacy });
  };
  const onFrame = (now: number) => {
    const lastWheel = samples[samples.length - 1]?.t ?? -Infinity;
    if (last && now - lastWheel < 150) frameGaps.push(now - last);
    last = now;
    raf = requestAnimationFrame(onFrame);
  };
  window.addEventListener("wheel", onWheel, { capture: true, passive: true });
  raf = requestAnimationFrame(onFrame);
  return new Promise((resolve) => {
    window.setTimeout(() => {
      window.removeEventListener("wheel", onWheel, { capture: true });
      cancelAnimationFrame(raf);
      const sum = summarizeScroll(samples, frameGaps);
      logger.info("scroll", `scroll test ${JSON.stringify(sum)}`);
      logger.info("scroll", `scroll events ${JSON.stringify(samples.slice(0, 400).map((s) => [Math.round(s.t), +s.deltaY.toFixed(2), s.deltaMode, s.wheelDeltaY]))}`);
      resolve(sum);
    }, ms);
  });
}
