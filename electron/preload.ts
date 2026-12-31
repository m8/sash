// Strict context-isolated preload bridge for Sash. Exposes only typed IPC calls — never Node APIs.

import { contextBridge, ipcRenderer, webUtils } from "electron";

type UnlistenFn = () => void;

const eventListeners = new Map<string, Set<(payload: unknown) => void>>();
const ptyDataListeners = new Set<(id: string, bytes: Uint8Array) => void>();
const closeListeners = new Set<() => void>();

ipcRenderer.on("sash:event", (_ev, name: string, payload: unknown) => {
  const set = eventListeners.get(name);
  if (!set) return;
  for (const cb of [...set]) {
    cb(payload);
  }
});

ipcRenderer.on("sash:pty-data", (_ev, id: string, raw: Uint8Array) => {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  for (const cb of [...ptyDataListeners]) {
    cb(id, bytes);
  }
});

ipcRenderer.on("sash:close-requested", () => {
  for (const cb of [...closeListeners]) {
    cb();
  }
});

contextBridge.exposeInMainWorld("sash", {
  isDesktop: true,
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> =>
    ipcRenderer.invoke("sash:invoke", cmd, args),
  ptyWrite: (id: string, bytes: Uint8Array): void => {
    ipcRenderer.send("sash:pty-write", id, bytes);
  },
  ptyResize: (id: string, cols: number, rows: number): void => {
    ipcRenderer.send("sash:pty-resize", id, cols, rows);
  },
  onEvent: (name: string, cb: (payload: unknown) => void): UnlistenFn => {
    let set = eventListeners.get(name);
    if (!set) {
      set = new Set();
      eventListeners.set(name, set);
    }
    set.add(cb);
    return () => {
      set!.delete(cb);
      if (set!.size === 0) eventListeners.delete(name);
    };
  },
  onPtyData: (cb: (id: string, bytes: Uint8Array) => void): UnlistenFn => {
    ptyDataListeners.add(cb);
    return () => {
      ptyDataListeners.delete(cb);
    };
  },
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  window: {
    minimize: (): Promise<void> => ipcRenderer.invoke("sash:win-minimize"),
    toggleMaximize: (): Promise<void> => ipcRenderer.invoke("sash:win-toggle-maximize"),
    close: (): Promise<void> => ipcRenderer.invoke("sash:win-close"),
    destroy: (): Promise<void> => ipcRenderer.invoke("sash:win-destroy"),
    onCloseRequested: (cb: () => void): UnlistenFn => {
      closeListeners.add(cb);
      ipcRenderer.send("sash:win-close-guard", true);
      return () => {
        closeListeners.delete(cb);
        if (closeListeners.size === 0) {
          ipcRenderer.send("sash:win-close-guard", false);
        }
      };
    },
  },
});
