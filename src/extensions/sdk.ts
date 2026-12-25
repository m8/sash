import { api } from "../api";
import { logger } from "../log";
import {
  registerExtensionLanguage,
  type ExtensionLanguageSpec,
} from "../panes/languages";
import { registerCompletionSource, type CompletionSource } from "../panes/completions";
import { registerEditorAddon, type EditorAddon } from "../panes/editor_addons";
import { registerPane, unregisterPane, type PanePlugin } from "../panes/registry";
import { settings } from "../settings";
import { store, type PaneModel } from "../store";
import { showToast } from "../ui/dialogs";
import { errorText } from "../ui/error_text";
import { uiIcon, type UiIconName } from "../ui/icons";
import { registerRailSection, type RailSectionSpec } from "../ui/rail_sections";

export interface TopBarButtonSpec {
  id: string;
  label: string;
  icon?: UiIconName;
  title?: string;
  mono?: boolean;
  active?: boolean;
  onClick: () => void;
}

export interface TopBarButtonHandle {
  update: (patch: Partial<Omit<TopBarButtonSpec, "id">>) => void;
}

export interface ExtensionShortcut {
  extId: string;
  chord: string; // e.g. "ctrl+shift+m"
  description: string;
  handler: () => void;
}

export interface ExtensionCommand {
  id: string;
  extId: string;
  /** The name in the Extensions menu of the sidebar. */
  extName: string;
  label: string;
  icon: UiIconName;
  run: () => void;
  /** What waits there: a number, such as of quiet tabs, or a short problem. Asked on every draw. */
  note?: () => number | string;
}

export interface ExtensionTerminal {
  title: string;
  /** The program and its arguments. No shell reads them. */
  argv: string[];
  machine: string | null;
  /** It only shows something, such as a log: closing its tab stops it, and a second click finds the open one. */
  view?: boolean;
  /** It becomes a tab of this pane. */
  viewId: string;
  paneId: string;
}

export interface ExtensionContext {
  id: string;
  api: typeof api;
  uiIcon: typeof uiIcon;
  toast: typeof showToast;
  log: {
    debug: (msg: string) => void;
    info: (msg: string) => void;
    warn: (msg: string) => void;
    error: (msg: string) => void;
  };
  storage: {
    get: <T>(key: string, fallback: T) => T;
    set: (key: string, val: unknown) => void;
  };
  registerPane: (plugin: PanePlugin) => void;
  registerLanguage: (spec: ExtensionLanguageSpec) => void;
  /** Runs for every open text editor (Monaco). */
  registerEditorAddon: (addon: EditorAddon) => void;
  /** Adds rows to the completion list in files of these languages, e.g. ["latex"]. */
  registerCompletions: (languages: string[], source: CompletionSource) => void;
  /** A section at the bottom of the sidebar. The first child of its element is the header. */
  registerSidebarSection: (spec: RailSectionSpec) => void;
  registerTopBarButton: (spec: TopBarButtonSpec) => TopBarButtonHandle;
  registerShortcut: (chord: string, description: string, handler: () => void) => void;
  /** A command in Ctrl+P and in the Extensions menu of the sidebar, without a key. */
  registerCommand: (id: string, label: string, icon: UiIconName, run: () => void, note?: () => number | string) => void;
  /** Draws the notes of the commands again. */
  refreshCommands: () => void;
  /** Runs a program in a lasting terminal. */
  openTerminal: (spec: ExtensionTerminal) => Promise<void>;
  openPane: (
    pluginType: string,
    title: string,
    props?: Record<string, unknown>,
    opts?: { dir?: "row" | "col"; ratio?: number; dedupeKey?: string; toggle?: boolean; asTab?: boolean },
  ) => void;
}

export interface WorkbenchExtension {
  id: string;
  name: string;
  description: string;
  version?: string;
  defaultEnabled?: boolean;
  activate: (ctx: ExtensionContext) => void | (() => void);
}

export interface RegisteredExtension {
  ext: WorkbenchExtension;
  source: "built-in" | "user";
  path?: string;
  enabled: boolean;
  error?: string;
}

interface ActiveDisposables {
  cleanups: Array<() => void>;
}

type ChangeListener = () => void;

async function openTerminal({ title, argv, machine, view, viewId, paneId }: ExtensionTerminal) {
  const home = () => store.state.views.find((v) => v.id === viewId);
  const same = (p: PaneModel) =>
    p.type === "terminal" && Boolean(p.address) && p.machine === machine && p.program?.argv.join("\0") === argv.join("\0");
  try {
    const old = view ? Object.values(home()?.panes ?? {}).find(same) : undefined;
    const live = old?.type === "terminal" && store.state.terminals.some((t) => t.address === old.address && t.state === "live");
    const address = live ? old.address : (await api.hcNewTerminal({ machine, argv })).address;
    if (!address) throw new Error("no terminal was started");
    const v = home();
    if (!v) return void api.hcKill(address).catch(() => {}); // the View was closed meanwhile
    store.selectView(viewId);
    store.openTerminalPane({
      spaceId: v.spaceId,
      title,
      address,
      machine,
      cwd: null,
      isAgent: false,
      program: { argv, view },
      targetPaneId: v.panes[paneId] ? paneId : null,
      asTab: true,
    });
  } catch (err) {
    showToast(`Could not open ${title}: ${errorText(err)}`, "error");
  }
}

class ExtensionManager {
  private entries = new Map<string, RegisteredExtension>();
  private active = new Map<string, ActiveDisposables>();
  private topButtons = new Map<string, TopBarButtonSpec & { extId: string }>();
  private shortcuts: ExtensionShortcut[] = [];
  private commands: ExtensionCommand[] = [];
  private listeners = new Set<ChangeListener>();
  extensionsDir = "~/.config/sash/extensions";

  subscribe(fn: ChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  list(): RegisteredExtension[] {
    return [...this.entries.values()];
  }

  listTopBarButtons(): Array<TopBarButtonSpec & { extId: string }> {
    return [...this.topButtons.values()];
  }

  listShortcuts(): ExtensionShortcut[] {
    return [...this.shortcuts];
  }

  listCommands(): ExtensionCommand[] {
    return [...this.commands];
  }

  register(ext: WorkbenchExtension, source: "built-in" | "user" = "built-in", path?: string) {
    const saved = settings.value.enabledExtensions[ext.id];
    const shouldEnable = saved !== undefined ? saved : Boolean(ext.defaultEnabled);
    const rec: RegisteredExtension = {
      ext,
      source,
      path,
      enabled: false,
    };
    this.entries.set(ext.id, rec);
    if (shouldEnable) {
      this.activateEntry(rec);
    }
    this.emit();
  }

  private activateEntry(rec: RegisteredExtension) {
    if (this.active.has(rec.ext.id)) return;
    const cleanups: Array<() => void> = [];
    const extId = rec.ext.id;

    const ctx: ExtensionContext = {
      id: extId,
      api,
      uiIcon,
      toast: showToast,
      log: {
        debug: (msg) => logger.debug(`ext:${extId}`, msg),
        info: (msg) => logger.info(`ext:${extId}`, msg),
        warn: (msg) => logger.warn(`ext:${extId}`, msg),
        error: (msg) => logger.error(`ext:${extId}`, msg),
      },
      storage: {
        get: <T>(key: string, fallback: T): T => {
          try {
            const raw = localStorage.getItem(`workbench.ext.${extId}.${key}`);
            return raw ? (JSON.parse(raw) as T) : fallback;
          } catch {
            return fallback;
          }
        },
        set: (key: string, val: unknown) => {
          try {
            localStorage.setItem(`workbench.ext.${extId}.${key}`, JSON.stringify(val));
          } catch {}
        },
      },
      registerPane: (plugin) => {
        registerPane(plugin);
        cleanups.push(() => {
          store.closeCustomPanesByPlugin(plugin.type);
          unregisterPane(plugin.type);
        });
      },
      registerLanguage: (spec) => {
        const disposeLang = registerExtensionLanguage(spec);
        cleanups.push(disposeLang);
      },
      registerEditorAddon: (addon) => {
        cleanups.push(registerEditorAddon(addon));
      },
      registerCompletions: (languages, source) => {
        cleanups.push(registerCompletionSource(languages, source));
      },
      registerSidebarSection: (spec) => {
        cleanups.push(registerRailSection(spec));
      },
      registerTopBarButton: (spec) => {
        const fullId = `${extId}:${spec.id}`;
        const stored = { ...spec, id: fullId, extId };
        this.topButtons.set(fullId, stored);
        this.emit();
        cleanups.push(() => {
          this.topButtons.delete(fullId);
        });
        return {
          update: (patch) => {
            const cur = this.topButtons.get(fullId);
            if (!cur) return;
            Object.assign(cur, patch);
            this.emit();
          },
        };
      },
      registerShortcut: (chord, description, handler) => {
        const item: ExtensionShortcut = {
          extId,
          chord: chord.toLowerCase().replace(/\s+/g, ""),
          description,
          handler,
        };
        this.shortcuts.push(item);
        cleanups.push(() => {
          this.shortcuts = this.shortcuts.filter((s) => s !== item);
        });
      },
      registerCommand: (id, label, icon, run, note) => {
        const item: ExtensionCommand = { id: `ext.${extId}.${id}`, extId, extName: rec.ext.name, label, icon, run, note };
        this.commands.push(item);
        cleanups.push(() => {
          this.commands = this.commands.filter((c) => c !== item);
        });
      },
      refreshCommands: () => this.emit(),
      openTerminal,
      openPane: (pluginType, title, props = {}, opts = {}) => {
        store.openCustomPane(pluginType, title, props, opts);
      },
    };

    try {
      const disposeFn = rec.ext.activate(ctx);
      if (typeof disposeFn === "function") {
        cleanups.push(disposeFn);
      }
      rec.enabled = true;
      rec.error = undefined;
      this.active.set(extId, { cleanups });
    } catch (err) {
      for (const fn of cleanups.reverse()) {
        try {
          fn();
        } catch {}
      }
      rec.enabled = false;
      rec.error = String(err);
      logger.error("ext", `Failed to activate "${extId}": ${String(err)}`);
    }
  }

  private deactivateEntry(rec: RegisteredExtension) {
    const act = this.active.get(rec.ext.id);
    if (act) {
      for (const fn of [...act.cleanups].reverse()) {
        try {
          fn();
        } catch {}
      }
      this.active.delete(rec.ext.id);
    }
    rec.enabled = false;
  }

  setEnabled(id: string, enabled: boolean) {
    const rec = this.entries.get(id);
    if (!rec) return;
    settings.setExtensionEnabled(id, enabled);
    if (enabled) this.activateEntry(rec);
    else this.deactivateEntry(rec);
    this.emit();
  }

  async reloadUserExtensions(): Promise<number> {
    // Unload existing user extensions cleanly
    for (const [id, rec] of [...this.entries.entries()]) {
      if (rec.source === "user") {
        this.deactivateEntry(rec);
        this.entries.delete(id);
      }
    }

    let loaded = 0;
    try {
      const [dir, files] = await api.listUserExtensions();
      this.extensionsDir = dir;
      for (const f of files) {
        const blob = new Blob([f.code], { type: "text/javascript" });
        const url = URL.createObjectURL(blob);
        try {
          const mod = await import(/* @vite-ignore */ url);
          const ext = (mod.default ?? mod.extension) as WorkbenchExtension | undefined;
          if (!ext || typeof ext.activate !== "function") {
            throw new Error("Extension must export default { id, name, description, activate(ctx) }");
          }
          const id = ext.id || f.id;
          if (this.entries.get(id)?.source === "built-in") {
            throw new Error(`The id "${id}" belongs to a built-in extension. Choose another id.`);
          }
          const normalized: WorkbenchExtension = {
            ...ext,
            id,
            name: ext.name || f.id,
            description: ext.description || f.path,
          };
          this.register(normalized, "user", f.path);
          loaded++;
        } catch (err) {
          // Never replace a built-in entry by the entry of a file that failed.
          const key = this.entries.get(f.id)?.source === "built-in" ? `${f.id}.js` : f.id;
          this.entries.set(key, {
            ext: {
              id: key,
              name: f.id,
              description: f.path,
              activate: () => {},
            },
            source: "user",
            path: f.path,
            enabled: false,
            error: String(err),
          });
        } finally {
          URL.revokeObjectURL(url);
        }
      }
    } catch {}
    this.emit();
    return loaded;
  }
}

export const extensions = new ExtensionManager();
