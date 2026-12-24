import { api } from "./api";
import { applyFileIconTheme, applyThemePalette, FILE_ICON_THEMES } from "./theme";

export type ExplorerSort = "name" | "modified" | "type";
export type SpaceArchiveDays = 0 | 7 | 14 | 30;
export type SpacePurgeDays = 0 | 14 | 30 | 60;

export interface WorkbenchSettings {
  theme: string;
  /** Key of FILE_ICON_THEMES. */
  fileIcons: string;
  zoom: number;
  uiFont: string;
  monoFont: string;
  fontSize: number;
  fontWeight: "400" | "500" | "600";
  terminalLineHeight: number;
  terminalScrollback: number;
  fontLigatures: boolean;
  cursorBlink: boolean;
  /** Panes glide when the layout changes. null: not chosen yet, so the desktop decides. */
  animations: boolean | null;
  wordWrapDocs: boolean;
  /** The tmux prefix and its keys run Sash commands (ui/tmux_keys.ts). null: not asked yet. */
  tmuxKeys: boolean | null;
  /** Save edited files without Ctrl+S (panes/file_save.ts). */
  autoSave: boolean;
  tabSize: 2 | 4;
  previewTabs: boolean;
  showHiddenDefault: boolean;
  explorerOverlay: boolean;
  explorerSort: ExplorerSort;
  autoReloadOnBuild: boolean;
  /** Ask GitHub once a day for a newer release. */
  checkUpdates: boolean;
  autoOpenAuthUrl: boolean;
  notifyOnAgentAttention: boolean;
  soundOnAgentAttention: boolean;
  spaceArchiveDays: SpaceArchiveDays;
  spacePurgeDays: SpacePurgeDays;
  /** Shared agent memory (rules + daily log, git-synced copy on every machine). Machine "" = this computer; dir "" = ~/.config/agents. */
  memoryMachine: string;
  memoryDir: string;
  enabledExtensions: Record<string, boolean>;
}

export const DEFAULT_SETTINGS: WorkbenchSettings = {
  theme: "dark-modern",
  fileIcons: "sash",
  zoom: 1.0,
  uiFont: '"Geist", "Inter", system-ui, -apple-system, sans-serif',
  monoFont: '"JetBrainsMono Nerd Font", "JetBrainsMono NF", "JetBrains Mono", monospace',
  fontSize: 13.5,
  fontWeight: "500",
  terminalLineHeight: 1.05,
  terminalScrollback: 1000,
  fontLigatures: false,
  cursorBlink: true,
  animations: null,
  wordWrapDocs: true,
  tmuxKeys: null,
  autoSave: false,
  tabSize: 2,
  previewTabs: true,
  showHiddenDefault: false,
  explorerOverlay: false,
  explorerSort: "name",
  autoReloadOnBuild: true,
  checkUpdates: true,
  autoOpenAuthUrl: false,
  notifyOnAgentAttention: true,
  soundOnAgentAttention: false,
  spaceArchiveDays: 14,
  spacePurgeDays: 30,
  memoryMachine: "",
  memoryDir: "",
  enabledExtensions: {},
};

const STORAGE_KEY = "workbench.settings.v1";

type SettingsListener = (s: WorkbenchSettings) => void;

/** Saved settings over the defaults. An icon theme that no longer exists (such as "vscode") falls back to the default. */
export function withDefaults(parsed: Partial<WorkbenchSettings>): WorkbenchSettings {
  const v: WorkbenchSettings = {
    ...DEFAULT_SETTINGS,
    ...parsed,
    enabledExtensions: { ...DEFAULT_SETTINGS.enabledExtensions, ...(parsed.enabledExtensions ?? {}) },
  };
  if (!(v.fileIcons in FILE_ICON_THEMES)) v.fileIcons = DEFAULT_SETTINGS.fileIcons;
  return v;
}

class SettingsStore {
  value: WorkbenchSettings;
  private listeners = new Set<SettingsListener>();
  private diskTimer: number | null = null;
  private hydrated = false;

  constructor() {
    this.value = this.load();
    this.applyDom();
  }

  private load(): WorkbenchSettings {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return withDefaults(parsed);
      }
    } catch {}
    return { ...DEFAULT_SETTINGS, enabledExtensions: {} };
  }

  async hydrateFromDisk(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    try {
      const raw = await api.workbenchLoadFile("settings.json");
      if (raw) {
        const parsed = JSON.parse(raw);
        this.value = withDefaults(parsed);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.value));
        } catch {}
        this.applyDom();
        for (const fn of this.listeners) fn(this.value);
      } else {
        // Seed disk file from current localStorage/default settings
        this.saveToDiskNow();
      }
    } catch {}
  }

  private saveToDiskNow() {
    api.workbenchSaveFile("settings.json", JSON.stringify(this.value, null, 2)).catch(() => {});
  }

  private persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.value));
    } catch {}
    if (this.diskTimer) window.clearTimeout(this.diskTimer);
    this.diskTimer = window.setTimeout(() => {
      this.diskTimer = null;
      this.saveToDiskNow();
    }, 150);
  }

  applyDom() {
    applyThemePalette(this.value.theme);
    applyFileIconTheme(this.value.fileIcons);
    const root = document.documentElement.style;
    root.setProperty("--font-ui", this.value.uiFont);
    root.setProperty("--font-mono", this.value.monoFont);
    const clampedZoom = Math.round(Math.min(1.5, Math.max(0.75, this.value.zoom)) * 100) / 100;
    (root as unknown as { zoom: string }).zoom = String(clampedZoom);
  }

  update(patch: Partial<WorkbenchSettings>) {
    this.value = { ...this.value, ...patch };
    this.persist();
    this.applyDom();
    for (const fn of this.listeners) fn(this.value);
    window.dispatchEvent(new Event("resize"));
  }

  setExtensionEnabled(id: string, enabled: boolean) {
    this.value = {
      ...this.value,
      enabledExtensions: { ...this.value.enabledExtensions, [id]: enabled },
    };
    this.persist();
    for (const fn of this.listeners) fn(this.value);
  }

  reset() {
    // Kept: what has no row in Settings (extensions, the memory folder, choices made in the explorer menu).
    const { enabledExtensions, memoryMachine, memoryDir, explorerSort, showHiddenDefault } = this.value;
    this.value = { ...DEFAULT_SETTINGS, enabledExtensions: { ...enabledExtensions }, memoryMachine, memoryDir, explorerSort, showHiddenDefault };
    this.persist();
    this.applyDom();
    for (const fn of this.listeners) fn(this.value);
    window.dispatchEvent(new Event("resize"));
  }

  subscribe(fn: SettingsListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

export const settings = new SettingsStore();
