export interface TrackedListener {
  target: "window" | "document";
  type: string;
  listener: EventListenerOrEventListenerObject;
  capture: boolean;
}

function isCapture(opts?: boolean | AddEventListenerOptions): boolean {
  return typeof opts === "boolean" ? opts : Boolean(opts?.capture);
}

/**
 * Instruments window/document event listeners, setInterval, and requestAnimationFrame
 * so tests can assert ZERO leaked listeners, timers, or rAF callbacks after dispose/close.
 */
export function installLeakTracker() {
  const listeners = new Set<TrackedListener>();
  const intervals = new Set<unknown>();
  const rafs = new Set<number>();

  const origWinAdd = window.addEventListener.bind(window);
  const origWinRem = window.removeEventListener.bind(window);
  const origDocAdd = document.addEventListener.bind(document);
  const origDocRem = document.removeEventListener.bind(document);
  const origSetInterval = window.setInterval.bind(window);
  const origClearInterval = window.clearInterval.bind(window);
  const origRaf = window.requestAnimationFrame.bind(window);
  const origCancelRaf = window.cancelAnimationFrame.bind(window);

  const findEntry = (
    target: "window" | "document",
    type: string,
    listener: EventListenerOrEventListenerObject,
    capture: boolean,
  ) => {
    for (const item of listeners) {
      if (
        item.target === target &&
        item.type === type &&
        item.listener === listener &&
        item.capture === capture
      ) {
        return item;
      }
    }
    return null;
  };

  window.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (listener) {
      const cap = isCapture(options);
      if (!findEntry("window", type, listener, cap)) {
        listeners.add({ target: "window", type, listener, capture: cap });
      }
    }
    return origWinAdd(type, listener as EventListenerOrEventListenerObject, options);
  }) as typeof window.addEventListener;

  window.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) => {
    if (listener) {
      const found = findEntry("window", type, listener, isCapture(options));
      if (found) listeners.delete(found);
    }
    return origWinRem(type, listener as EventListenerOrEventListenerObject, options);
  }) as typeof window.removeEventListener;

  document.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (listener) {
      const cap = isCapture(options);
      if (!findEntry("document", type, listener, cap)) {
        listeners.add({ target: "document", type, listener, capture: cap });
      }
    }
    return origDocAdd(type, listener as EventListenerOrEventListenerObject, options);
  }) as typeof document.addEventListener;

  document.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ) => {
    if (listener) {
      const found = findEntry("document", type, listener, isCapture(options));
      if (found) listeners.delete(found);
    }
    return origDocRem(type, listener as EventListenerOrEventListenerObject, options);
  }) as typeof document.removeEventListener;

  window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    const id = origSetInterval(handler, timeout, ...(args as []));
    intervals.add(id);
    return id;
  }) as typeof window.setInterval;

  window.clearInterval = ((id?: number) => {
    if (id !== undefined) intervals.delete(id);
    return origClearInterval(id);
  }) as typeof window.clearInterval;

  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    let id = 0;
    id = origRaf((ts) => {
      rafs.delete(id);
      cb(ts);
    });
    rafs.add(id);
    return id;
  }) as typeof window.requestAnimationFrame;

  window.cancelAnimationFrame = ((id: number) => {
    rafs.delete(id);
    return origCancelRaf(id);
  }) as typeof window.cancelAnimationFrame;

  return {
    leakedListeners: () => [...listeners].map((l) => `${l.target}:${l.type}`),
    activeIntervals: () => intervals.size,
    pendingRafs: () => rafs.size,
    restore: () => {
      for (const id of [...intervals]) origClearInterval(id as number);
      for (const id of [...rafs]) origCancelRaf(id);
      window.addEventListener = origWinAdd;
      window.removeEventListener = origWinRem;
      document.addEventListener = origDocAdd;
      document.removeEventListener = origDocRem;
      window.setInterval = origSetInterval;
      window.clearInterval = origClearInterval;
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    },
  };
}
