import { getBridge, type UnlistenFn } from "./sash_bridge";
import { logger } from "./log";

const SLOW_IPC_WARN_MS = 600;

function rawInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const bridge = getBridge();
  if (!bridge?.invoke) {
    return Promise.reject(new Error(`Desktop bridge unavailable (${cmd})`));
  }
  return bridge.invoke<T>(cmd, args);
}

function listen<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  const bridge = getBridge();
  if (!bridge?.onEvent) return Promise.resolve(() => {});
  return Promise.resolve(bridge.onEvent(event, (payload) => cb(payload as T)));
}

const ptyDirectReceivers = new Map<string, (bytes: Uint8Array) => void>();
const ptyFallbackReceivers = new Set<(id: string, bytes: Uint8Array) => void>();
let boundPtyBridge: unknown = null;

function ensureBridgePtyListener() {
  const bridge = getBridge();
  if (!bridge?.onPtyData || boundPtyBridge === bridge) return;
  boundPtyBridge = bridge;
  bridge.onPtyData((id, bytes) => {
    const direct = ptyDirectReceivers.get(id);
    if (direct) {
      direct(bytes);
      return;
    }
    for (const fn of ptyFallbackReceivers) {
      fn(id, bytes);
    }
  });
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const t0 = performance.now();
  return rawInvoke<T>(cmd, args).then(
    (res) => {
      const dt = performance.now() - t0;
      logger.recordIpc(cmd, dt, true);
      if (dt >= SLOW_IPC_WARN_MS && cmd !== "pty_open") {
        logger.warn("ipc", `Slow IPC: ${cmd}`, dt);
      }
      return res;
    },
    (err) => {
      const dt = performance.now() - t0;
      logger.recordIpc(cmd, dt, false);
      logger.error("ipc", `${cmd} failed: ${String(err)}`, dt);
      throw err;
    },
  );
}

export interface SashPerfStats {
  rss_kb: number;
  webkit_rss_kb: number;
  webkit_procs: number;
  open_fds: number;
  threads: number;
  active_ptys: number;
}

export interface HcTerminal {
  address: string;
  name?: string;
  title?: string | null;
  agent?: string | null;
  cwd?: string | null;
  state: string;
  /** Set by the store: its machine does not answer, so this is the last known state. */
  offline?: boolean;
  status?: string | null;
  status_msg?: string | null;
  /** When `status` last changed, in ms since 1970. */
  status_ms?: number | null;
  turn?: number;
  where?: string | null;
  parent?: string | null;
  keep?: boolean;
  template?: string | null;
  labels?: Record<string, string>;
  foreground?: { cwd?: string; name?: string; pid?: number };
}

export interface DockerContainer {
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  /** The Compose project, or "". */
  project: string;
}

export interface SshConfigHost {
  alias: string;
  hostname?: string | null;
  user?: string | null;
}

export interface KnownAgent {
  cmd: string;
  label: string;
  installed: boolean;
  is_template: boolean;
  description?: string | null;
}

export interface QuotaBucket {
  id: string;
  group: string;
  window: "5h" | "weekly" | string;
  remaining_pct: number;
  resets_at_ms?: number | null;
}

export interface SubscriptionProvider {
  id: string;
  name: string;
  plan?: string | null;
  status: "ok" | "cached" | "expired" | "unavailable" | string;
  detail?: string | null;
  buckets: QuotaBucket[];
}

export interface SubscriptionUsageReport {
  fetched_at_ms: number;
  providers: SubscriptionProvider[];
}

export interface GitWorktree {
  path: string;
  branch?: string | null;
  is_main: boolean;
  is_bare: boolean;
  repo_name: string;
  main_path: string;
}

export interface HcMachine {
  name: string;
  host?: string;
  target?: string;
  state: string;
  why?: string | null;
  version?: string;
  temporary?: boolean;
  via?: boolean;
  keeps_running_after_logout?: boolean;
  logout_linger_user?: string | null;
}

export interface HcMachineReconnectResult {
  status: "connected" | "auth_required" | "unreachable" | "dialed" | "in_flight" | "cooldown" | "skipped";
  url?: string | null;
  opened?: boolean;
  detail?: string | null;
}

export interface MachineAuthUrlEvent {
  machine: string;
  url: string;
  opened: boolean;
}

export interface MachineAuthDoneEvent {
  machine: string;
  ok: boolean;
}

export interface HcServerStatus {
  core?: { id?: string; name?: string };
  version?: string;
  pid?: number;
  live?: number;
  finished?: number;
  uptime_ms?: number;
  keeps_running_after_logout?: boolean;
  logout_linger_user?: string | null;
}

export interface HcInfo {
  cli_version: string;
  hc_bin: string;
  server: HcServerStatus | null;
  machines: HcMachine[];
  config_path: string;
  config_toml: string;
}

export interface HcLsResult {
  machines?: HcMachine[];
  terminals: HcTerminal[];
}

export interface PtyDataEvent {
  id: string;
  data_b64: string;
}

export interface RepoFile {
  status: string;
  path: string;
  staged: boolean;
}

export interface RepoCommit {
  id: string;
  short_id: string;
  message: string;
  author: string;
  age: string;
  refs: string;
}

export interface RepoStatus {
  /** The Space's folder does not exist on its (reachable) machine. */
  missing?: boolean;
  /** Folder that the file paths are relative to, when it is not the asked folder (git root). */
  root?: string;
  branch: string;
  ahead: number;
  behind: number;
  is_jj: boolean;
  files: RepoFile[];
  /** Paths Git ignores, relative to the asked folder; a folder ends with "/". */
  ignored?: string[];
}

export interface RepoBranch {
  name: string;
  current: boolean;
  /** Exists only on a remote. */
  remote: boolean;
}

export interface DiscoveredRepo {
  path: string;
  rel: string;
  name: string;
  branch: string;
  dirty_count: number;
  is_jj: boolean;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export interface UserExtensionFile {
  id: string;
  path: string;
  code: string;
}

export interface HerdrLayoutNode {
  id: string;
  type: "row" | "column" | "block";
  size?: { weight?: number };
  children?: HerdrLayoutNode[];
  content?: { terminal?: string };
}

export interface HerdrTab {
  id: string;
  name?: string;
  root?: HerdrLayoutNode | null;
}

export interface HerdrSpace {
  id: string;
  name?: string;
  folder?: string;
  tabs?: HerdrTab[];
}

export interface HerdrSpacesPayload {
  local: HerdrSpace[];
  remotes: Record<string, HerdrSpace[]>;
  versions?: Record<string, number>;
  liveCwds?: Record<string, string>;
  colors: Record<string, string>;
}

export type ClipboardPasteResult =
  | { kind: "text"; text: string }
  | { kind: "image"; path: string; mime: string; bytes: number }
  | { kind: "empty" };

/** Last unfinished fallback input write per terminal (when invoke fallback is used in tests). */
const ptyTails = new Map<string, Promise<void>>();

function sendPtyInOrder(id: string, dataB64: string): Promise<void> {
  const send = () => invoke<void>("pty_write", { id, dataB64 });
  const prev = ptyTails.get(id);
  const cur = prev ? prev.then(send, send) : send();
  ptyTails.set(id, cur);
  const done = () => {
    if (ptyTails.get(id) === cur) ptyTails.delete(id);
  };
  cur.then(done, done);
  return cur;
}

export const api = {
  hcLs: () => invoke<HcLsResult>("hc_ls"),
  hcMachines: () => invoke<{ machines: HcMachine[] }>("hc_machines"),
  hcNewTerminal: (opts: { machine?: string | null; cwd?: string | null; argv?: string[] }) =>
    invoke<{ address?: string }>("hc_new_terminal", {
      machine: opts.machine ?? null,
      cwd: opts.cwd ?? null,
      argv: opts.argv ?? null,
    }),
  dockerPs: (machine: string | null) => invoke<DockerContainer[]>("docker_ps", { machine }),
  /** Started with --rm: Docker deletes it when it stops. */
  dockerGoneAfterStop: (name: string, machine: string | null) => invoke<boolean>("docker_gone_after_stop", { name, machine }),
  dockerAction: (action: "start" | "stop" | "restart", name: string, machine: string | null) =>
    invoke<void>("docker_action", { action, name, machine }),
  hcKill: (address: string) => invoke<void>("hc_kill", { address }),
  hcInterrupt: (address: string) => invoke<void>("hc_interrupt", { address }),
  hcLiveCwd: (address: string) => invoke<string>("hc_live_cwd", { address }),
  /** The program in front in a terminal now, such as "zsh" or "make". */
  /** What would end with this terminal; "" for an idle shell. */
  hcBusy: (address: string) => invoke<string>("hc_busy", { address }),
  hcForeground: (address: string) => invoke<string>("hc_foreground", { address }),
  hcTerminalKeep: (address: string, keep: boolean) =>
    invoke<unknown>("hc_terminal_keep", { address, keep }),
  sshConfigHosts: () => invoke<SshConfigHost[]>("ssh_config_hosts"),
  knownAgents: (machine?: string | null) =>
    invoke<KnownAgent[]>("known_agents", { machine: machine ?? null }),
  subscriptionUsage: () => invoke<SubscriptionUsageReport>("subscription_usage"),
  notifyDesktop: (title: string, body: string) =>
    invoke<void>("notify_desktop", { title, body }),
  hcInfo: () => invoke<HcInfo>("hc_info"),
  hcServerAction: (action: "start" | "stop" | "restart") =>
    invoke<string>("hc_server_action", { action }),
  hcUpdateCli: () => invoke<string>("hc_update_cli"),
  hcInstalled: () => invoke<boolean>("hc_installed"),
  hcInstallCommand: () => invoke<string>("hc_install_command"),
  hcInstall: () => invoke<string>("hc_install"),
  hcMachineAdd: (opts: {
    target: string;
    name?: string | null;
    via?: string | null;
    install?: boolean;
    temp?: boolean;
  }) =>
    invoke<string>("hc_machine_add", {
      target: opts.target,
      name: opts.name ?? null,
      via: opts.via ?? null,
      install: opts.install ?? true,
      temp: opts.temp ?? false,
    }),
  hcMachineRemove: (name: string) => invoke<string>("hc_machine_remove", { name }),
  hcMachineRename: (oldName: string, newName: string) =>
    invoke<string>("hc_machine_rename", { oldName, newName }),
  hcMachineUpdate: (name: string) => invoke<string>("hc_machine_update", { name }),
  hcMachineReconnect: (machine: string, autoOpen: boolean, manual: boolean) =>
    invoke<HcMachineReconnectResult>("hc_machine_reconnect", { machine, autoOpen, manual }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  hcHerdrSpaces: () => invoke<HerdrSpacesPayload>("hc_herdr_spaces"),
  hcHerdrSyncSpace: (opts: {
    action: "upsert" | "delete";
    machine: string | null;
    herdrId: string;
    name: string;
    folder: string;
  }) =>
    invoke<string>("hc_herdr_sync_space", {
      action: opts.action,
      machine: opts.machine ?? null,
      herdrId: opts.herdrId,
      name: opts.name,
      folder: opts.folder,
    }),
  workbenchLoadFile: (name: "state.json" | "settings.json" | "keys.json") =>
    invoke<string | null>("workbench_load_file", { name }),
  workbenchSaveFile: (name: "state.json" | "settings.json" | "keys.json" | "sash.log", content: string) =>
    invoke<void>("workbench_save_file", { name, content }),
  /** The text of the user's tmux.conf, or null without one. */
  tmuxConf: () => invoke<string | null>("tmux_conf"),
  workbenchBinaryChanged: () => invoke<boolean>("workbench_binary_changed"),
  sashExePath: () => invoke<string>("sash_exe_path"),
  workbenchRelaunch: () => invoke<void>("workbench_relaunch"),
  sashPerfStats: () => invoke<SashPerfStats>("sash_perf_stats"),

  ptyOpen: (
    id: string,
    opts: {
      address?: string | null;
      cwd?: string | null;
      cols: number;
      rows: number;
      onData?: (bytes: Uint8Array) => void;
    },
  ) => {
    ensureBridgePtyListener();
    if (opts.onData) {
      ptyDirectReceivers.set(id, opts.onData);
    }
    return invoke<void>("pty_open", {
      id,
      address: opts.address ?? null,
      cwd: opts.cwd ?? null,
      cols: opts.cols,
      rows: opts.rows,
    });
  },
  ptyWrite: (id: string, data: string) => {
    const bytes = new TextEncoder().encode(data);
    const bridge = getBridge();
    if (bridge?.ptyWrite) {
      bridge.ptyWrite(id, bytes);
      return Promise.resolve();
    }
    return sendPtyInOrder(id, bytesToB64(bytes));
  },
  ptyResize: (id: string, cols: number, rows: number) => {
    const bridge = getBridge();
    if (bridge?.ptyResize) {
      bridge.ptyResize(id, cols, rows);
      return Promise.resolve();
    }
    return invoke<void>("pty_resize", { id, cols, rows });
  },
  ptyClose: (id: string) => {
    ptyTails.delete(id);
    ptyDirectReceivers.delete(id);
    return invoke<void>("pty_close", { id });
  },

  onPtyData: (cb: (ev: PtyDataEvent) => void): Promise<UnlistenFn> => {
    ensureBridgePtyListener();
    const onBin = (id: string, bytes: Uint8Array) => cb({ id, data_b64: bytesToB64(bytes) });
    ptyFallbackReceivers.add(onBin);
    const unsubEv = listen<PtyDataEvent>("pty-data", cb);
    return unsubEv.then((off) => () => {
      ptyFallbackReceivers.delete(onBin);
      off();
    });
  },
  onPtyExit: (cb: (id: string) => void): Promise<UnlistenFn> => listen<string>("pty-exit", cb),
  onHcEvent: (cb: () => void): Promise<UnlistenFn> => listen<void>("hc-event", () => cb()),
  onMachineAuthUrl: (cb: (ev: MachineAuthUrlEvent) => void): Promise<UnlistenFn> =>
    listen<MachineAuthUrlEvent>("machine-auth-url", cb),
  onMachineAuthDone: (cb: (ev: MachineAuthDoneEvent) => void): Promise<UnlistenFn> =>
    listen<MachineAuthDoneEvent>("machine-auth-done", cb),

  fileStat: (path: string, machine?: string | null) =>
    invoke<string>("file_stat", { path, machine: machine ?? null }),
  fileReadBytes: async (path: string, machine?: string | null): Promise<Uint8Array> => {
    const b64 = await invoke<string>("file_read_b64", { path, machine: machine ?? null });
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
  fileReadText: (path: string, machine?: string | null) =>
    invoke<string>("file_read_text", { path, machine: machine ?? null }),
  fsWrite: (path: string, content: string, machine?: string | null) =>
    invoke<void>("fs_write", { path, content, machine: machine ?? null }),
  /** Syncs the shared agent memory folder; returns "<epoch> ok" or "<epoch> error <reason>". */
  memorySync: (dir: string, machine?: string | null) =>
    invoke<string>("memory_sync", { dir, machine: machine ?? null }),
  fsMkdir: (path: string, machine?: string | null) => invoke<void>("fs_mkdir", { path, machine: machine ?? null }),
  /** A Space folder as a full path: on a machine, terminals cannot start in "~/x". */
  fullFolder: async (path: string, machine: string | null) =>
    machine && path.startsWith("~/") ? invoke<string>("fs_pwd", { path, machine }) : path,
  fsTouch: (path: string, machine?: string | null) => invoke<void>("fs_touch", { path, machine: machine ?? null }),
  sandboxAvailable: () => invoke<boolean>("sandbox_available"),
  /** Starts a sandbox that can change only this folder. `folder` is the path without links. */
  sandboxCreate: (path: string) => invoke<{ machine: string; folder: string }>("sandbox_create", { path }),
  sandboxRemove: (name: string, machine: string) => invoke<void>("sandbox_remove", { name, machine }),
  /** New empty folder in the temporary directory of the machine. Returns its path. */
  fsMktemp: (machine?: string | null) => invoke<string>("fs_mktemp", { machine: machine ?? null }),
  /** Moves to the trash; returns its folder on a machine. `deleteForever` only after its own question. */
  fsRm: (path: string, machine?: string | null, deleteForever = false) =>
    invoke<string>("fs_rm", { path, deleteForever, machine: machine ?? null }),
  /** Fails when `to` exists. */
  fsMv: (from: string, to: string, machine?: string | null) =>
    invoke<void>("fs_mv", { from, to, machine: machine ?? null }),

  fileDownload: (path: string, machine?: string | null, destDir?: string | null) =>
    invoke<string>("file_download", { path, machine: machine ?? null, destDir: destDir ?? null }),
  pickLocalPaths: (directory = false) =>
    invoke<string[]>("pick_local_paths", { directory }),
  /** Copies local files and folders to `destDir`. With names in `existing` nothing was copied: ask, then `overwrite`. */
  fileUpload: (localPaths: string[], destDir: string, overwrite: boolean, machine?: string | null) =>
    invoke<{ uploaded: string[]; existing: string[] }>("file_upload", { localPaths, destDir, overwrite, machine: machine ?? null }),
  repoStatus: (cwd: string, machine?: string | null) =>
    invoke<RepoStatus>("repo_status", { cwd, machine: machine ?? null }),
  repoOriginalFile: (cwd: string, relPath: string, machine?: string | null) =>
    invoke<string>("repo_original_file", { cwd, relPath, machine: machine ?? null }),
  repoFileAt: (cwd: string, rev: string, relPath: string, machine?: string | null) =>
    invoke<string>("repo_file_at", { cwd, rev, relPath, machine: machine ?? null }),
  repoStage: (cwd: string, path: string | null, stage: boolean, machine?: string | null) =>
    invoke<void>("repo_stage", { cwd, path, stage, machine: machine ?? null }),
  /** Edits go to `git stash`, new files (`untracked`) to the trash. `jj`: the paths come from jj, which has its own undo. */
  repoDiscard: (cwd: string, paths: string[], opts: { untracked?: boolean; jj?: boolean; deleteForever?: boolean }, machine: string | null) =>
    invoke<void>("repo_discard", { cwd, paths, untracked: !!opts.untracked, jj: !!opts.jj, deleteForever: !!opts.deleteForever, machine }),
  repoCommit: (cwd: string, message: string, stageAll: boolean, machine?: string | null) =>
    invoke<string>("repo_commit", { cwd, message, stageAll, machine: machine ?? null }),
  /** Commits the changes of file `name` (in folder `cwd`) that touch lines from..to; says what it did. */
  repoCommitLines: (cwd: string, name: string, from: number, to: number, message: string, push: boolean, machine?: string | null) =>
    invoke<string>("repo_commit_lines", { cwd, name, from, to, message, push, machine: machine ?? null }),
  repoSync: (cwd: string, action: "push" | "push-new" | "pull", machine?: string | null) =>
    invoke<string>("repo_sync", { cwd, action, machine: machine ?? null }),
  repoLog: (cwd: string, limit = 25, machine?: string | null) =>
    invoke<RepoCommit[]>("repo_log", { cwd, limit, machine: machine ?? null }),
  /** Unified diff text of the working copy (rev "") or of one revision. */
  repoCommitFiles: (cwd: string, rev: string, machine?: string | null) =>
    invoke<RepoFile[]>("repo_commit_files", { cwd, rev, machine: machine ?? null }),
  repoDiscover: (cwd: string, machine?: string | null) =>
    invoke<DiscoveredRepo[]>("repo_discover", { cwd, machine: machine ?? null }),
  repoBranches: (cwd: string, machine?: string | null) =>
    invoke<RepoBranch[]>("repo_branches", { cwd, machine: machine ?? null }),
  repoSwitch: (cwd: string, branch: string, create: boolean, machine?: string | null) =>
    invoke<void>("repo_switch", { cwd, branch, create, machine: machine ?? null }),
  repoWorktrees: (cwd: string, machine?: string | null) =>
    invoke<GitWorktree[]>("repo_worktrees", { cwd, machine: machine ?? null }),
  repoWorktreeAdd: (opts: {
    cwd: string;
    branch: string;
    path?: string | null;
    createBranch?: boolean;
    machine?: string | null;
  }) =>
    invoke<string>("repo_worktree_add", {
      cwd: opts.cwd,
      branch: opts.branch,
      path: opts.path ?? null,
      createBranch: opts.createBranch ?? true,
      machine: opts.machine ?? null,
    }),
  repoWorktreeRemove: (opts: {
    cwd: string;
    worktreePath: string;
    /** Also when files would be lost: the folder goes to the trash. */
    force?: boolean;
    deleteForever?: boolean;
    machine?: string | null;
  }) =>
    invoke<string>("repo_worktree_remove", {
      cwd: opts.cwd,
      worktreePath: opts.worktreePath,
      force: opts.force ?? false,
      deleteForever: opts.deleteForever ?? false,
      machine: opts.machine ?? null,
    }),
  findFiles: (cwd: string, machine?: string | null, limit?: number) =>
    invoke<string[]>("find_files", { cwd, machine: machine ?? null, limit: limit ?? 3000 }),
  searchFiles: (cwd: string, query: string, machine?: string | null, limit?: number) =>
    invoke<string[]>("search_files", { cwd, query, machine: machine ?? null, limit: limit ?? 200 }),
  frequentDirs: (machine?: string | null) =>
    invoke<string[]>("frequent_dirs", { machine: machine ?? null }),
  searchText: (cwd: string, query: string, machine?: string | null) =>
    invoke<SearchHit[]>("search_text", { cwd, query, machine: machine ?? null }),
  /** The .bib files of the paper that `dir` belongs to, as one text, and its labels as [name, file]. */
  latexIndex: (dir: string, machine?: string | null) =>
    invoke<{ bib: string; labels: [string, string][] }>("latex_index", { dir, machine: machine ?? null }),
  /** Lists several folders in one command; null for a folder that cannot be read or is over `limit`. */
  listDirs: (paths: string[], limit: number, machine?: string | null, newestFirst = false) =>
    invoke<Array<string[] | null>>("list_dirs", { paths, limit, machine: machine ?? null, newestFirst }),
  listDir: (path: string, machine?: string | null, newestFirst = false) =>
    invoke<string[]>("list_dir", { path, machine: machine ?? null, newestFirst }),
  getHome: () => invoke<string>("get_home"),
  listUserExtensions: () => invoke<[string, UserExtensionFile[]]>("list_user_extensions"),
  clipboardReadForTerminal: (
    address?: string | null,
    machine?: string | null,
    imageOnly = false,
  ) =>
    invoke<ClipboardPasteResult>("clipboard_read_for_terminal", {
      address: address ?? null,
      machine: machine ?? null,
      imageOnly,
    }),
  saveTempImage: (
    bytesB64: string,
    ext: string,
    address?: string | null,
    machine?: string | null,
  ) =>
    invoke<string>("save_temp_image", {
      bytesB64,
      ext,
      address: address ?? null,
      machine: machine ?? null,
    }),
  clipboardWrite: async (text: string): Promise<void> => {
    try {
      await invoke<void>("clipboard_write", { text });
    } catch {
      await navigator.clipboard?.writeText(text).catch(() => {});
    }
  },
  clipboardWriteImage: (opts: { bytesB64?: string | null; path?: string | null; machine?: string | null }) =>
    invoke<void>("clipboard_write_image", {
      bytesB64: opts.bytesB64 ?? null,
      path: opts.path ?? null,
      machine: opts.machine ?? null,
    }),
};

export function machineOf(address: string): string | null {
  const idx = address.indexOf("/");
  return idx > 0 ? address.slice(0, idx) : null;
}

export function basename(p: string): string {
  const clean = p.replace(/\/+$/, "");
  return clean.split("/").pop() || clean || "/";
}

const SHELL_PROGS = new Set([
  "",
  "zsh",
  "bash",
  "sh",
  "fish",
  "nu",
  "dash",
  "ksh",
  "tcsh",
  "csh",
  "shell",
  "tmux",
  "screen",
  "nvim",
  "vim",
]);

export function isAgentTerminal(t: HcTerminal): boolean {
  const prog = (t.agent ?? "").trim().toLowerCase();
  if (prog && !SHELL_PROGS.has(prog)) return true;
  if (t.status && t.status.trim().length > 0) return true;
  return false;
}

export function agentShortName(agent?: string | null): string {
  const raw = (agent ?? "").trim().toLowerCase();
  if (raw === "claude-code" || raw === "claude") return "claude";
  if (raw === "antigravity" || raw === "agy") return "agy";
  return raw || "agent";
}
