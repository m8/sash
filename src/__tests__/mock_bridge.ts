import type { SashBridge, UnlistenFn } from "../sash_bridge";

export interface MockBridgeOptions {
  invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  onEvent?: (name: string, cb: (payload: unknown) => void) => UnlistenFn;
  onPtyData?: (cb: (id: string, bytes: Uint8Array) => void) => UnlistenFn;
  ptyWrite?: (id: string, bytes: Uint8Array) => void;
  ptyResize?: (id: string, cols: number, rows: number) => void;
}

export function installMockBridge(opts: MockBridgeOptions = {}): SashBridge {
  const bridge: SashBridge = {
    isDesktop: false,
    invoke: (opts.invoke ?? (async () => ({}))) as SashBridge["invoke"],
    onEvent: opts.onEvent ?? (() => () => {}),
    onPtyData: opts.onPtyData ?? (() => () => {}),
    ptyWrite: opts.ptyWrite,
    ptyResize: opts.ptyResize,
    getPathForFile: (file: File) => file.name,
    window: {
      minimize: async () => {},
      toggleMaximize: async () => {},
      close: async () => {},
      destroy: async () => {},
      onCloseRequested: () => () => {},
    },
  };
  if (typeof window !== "undefined") {
    window.sash = bridge;
  }
  return bridge;
}
