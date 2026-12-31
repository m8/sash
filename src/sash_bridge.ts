// Typed global bridge exposed by electron/preload.ts on `window.sash`.

export type UnlistenFn = () => void;

export interface SashWindowBridge {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  destroy: () => Promise<void>;
  onCloseRequested: (cb: () => void) => UnlistenFn;
}

export interface SashBridge {
  isDesktop: boolean;
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  ptyWrite?: (id: string, bytes: Uint8Array) => void;
  ptyResize?: (id: string, cols: number, rows: number) => void;
  onEvent: (name: string, cb: (payload: unknown) => void) => UnlistenFn;
  onPtyData: (cb: (id: string, bytes: Uint8Array) => void) => UnlistenFn;
  getPathForFile: (file: File) => string;
  window: SashWindowBridge;
}

declare global {
  interface Window {
    sash?: SashBridge;
  }
}

export function getBridge(): SashBridge | undefined {
  return typeof window !== "undefined" ? window.sash : undefined;
}

export function isDesktopApp(): boolean {
  return Boolean(getBridge()?.isDesktop);
}
