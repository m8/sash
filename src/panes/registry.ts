import { h } from "../ui/dom";
export interface PluginPaneInput {
  id: string;
  type: string;
  title: string;
  props: Record<string, unknown>;
}

export interface PaneContext {
  viewId: string;
  openPdf: (path: string, machine: string | null, split?: boolean) => void;
  openFile?: (
    path: string,
    machine: string | null,
    opts?: { line?: number; split?: boolean; preview?: boolean },
  ) => void;
  getCwd?: () => string | null;
  /** Opens a terminal in peek, from its full address. False when no such terminal is live. */
  peekTerminal?: (address: string) => boolean;
  /** Free room in the pane's title bar, for an extension pane that puts its tabs there. */
  titleBar?: HTMLElement;
  closeSelf: () => void;
  /** Start the pane's program again in a new terminal that takes this pane's place. */
  restartSelf?: () => void;
  pinSelf?: () => void;
}

export interface PaneInstance {
  focus?: () => void;
  resize?: () => void;
  revealLine?: (line: number) => void;
  setVisible?: (visible: boolean) => void;
  dispose: () => void;
}

export interface PanePlugin {
  type: string;
  label: string;
  mount: (container: HTMLElement, pane: PluginPaneInput, ctx: PaneContext) => PaneInstance;
}

const plugins = new Map<string, PanePlugin>();

const paneListeners = new Set<() => void>();

/** Calls `fn` when a pane type appears or disappears (an extension switched on or off). */
export function subscribePanes(fn: () => void): () => void {
  paneListeners.add(fn);
  return () => paneListeners.delete(fn);
}

export function registerPane(plugin: PanePlugin) {
  const isNew = !plugins.has(plugin.type);
  plugins.set(plugin.type, plugin);
  if (isNew) for (const fn of [...paneListeners]) fn();
}

/**
 * Registers a lightweight placeholder pane whose heavy JS bundle (e.g. Monaco or PDF.js)
 * is dynamically imported only when the user actually opens that pane type.
 */
export function registerLazyPane(
  type: string,
  label: string,
  loader: () => Promise<void>,
): () => Promise<void> {
  let loadPromise: Promise<void> | null = null;
  const placeholder: PanePlugin = {
    type,
    label,
    mount(container, pane, ctx) {
      let disposed = false;
      let inner: PaneInstance | null = null;
      let pendingFocus = false;
      let pendingLine = 0;
      let pendingVisible: boolean | null = null;

      const loading = h("div", "pdf-status", { textContent: `Loading ${label}…` });
      container.appendChild(loading);

      if (!loadPromise) {
        loadPromise = loader();
      }
      loadPromise
        .then(() => {
          if (disposed) return;
          loading.remove();
          const real = plugins.get(type);
          if (!real || real === placeholder) return;
          inner = real.mount(container, pane, ctx);
          if (pendingVisible !== null) inner.setVisible?.(pendingVisible);
          if (pendingLine > 0) inner.revealLine?.(pendingLine);
          if (pendingFocus) inner.focus?.();
        })
        .catch((err) => {
          loadPromise = null;
          if (!disposed) {
            loading.style.color = "var(--red)";
            loading.textContent = `Failed to load ${label}: ${String(err)}`;
          }
        });

      return {
        focus: () => {
          if (inner) inner.focus?.();
          else pendingFocus = true;
        },
        resize: () => inner?.resize?.(),
        revealLine: (line: number) => {
          if (inner) inner.revealLine?.(line);
          else pendingLine = line;
        },
        setVisible: (visible: boolean) => {
          if (inner) inner.setVisible?.(visible);
          else pendingVisible = visible;
        },
        dispose: () => {
          disposed = true;
          loading.remove();
          inner?.dispose();
          inner = null;
        },
      };
    },
  };
  plugins.set(type, placeholder);
  /** Loads the bundle ahead of the first use. */
  return () => {
    const p = (loadPromise ??= loader());
    p.catch(() => {
      loadPromise = null;
    });
    return p;
  };
}

export function unregisterPane(type: string) {
  if (plugins.delete(type)) for (const fn of [...paneListeners]) fn();
}

export function getPanePlugin(type: string): PanePlugin | undefined {
  return plugins.get(type);
}

export function listPanePlugins(): PanePlugin[] {
  return [...plugins.values()];
}
