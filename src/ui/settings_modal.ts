import { animationsOn } from "./motion";
import { api, type HcInfo } from "../api";
import { extensions } from "../extensions/sdk";
import {
  settings,
  type SpaceArchiveDays,
  type WorkbenchSettings,
} from "../settings";
import { SANDBOX_REMOVE_DETAIL, sandboxName } from "../sandbox";
import { store } from "../store";
import { FILE_ICON_THEMES, THEMES } from "../theme";
import { availableUpdate, BUILD, checkForUpdate, updateCommand, updateState } from "../updates";
import { confirmDialog, promptDialog, showToast } from "./dialogs";
import { mountDiagnosticsTab } from "./diagnostics_tab";
import { escapeHtml } from "./html";
import { uiIcon } from "./icons";
import { h } from "./dom";
import { keepFocus } from "./focus";
import { createMenu } from "./menu";
import { setTmuxKeys, tmuxPrefixLabel } from "./tmux_keys";
import {
  chordLabel,
  chordOf,
  conflictsOf,
  isDefault,
  isRecordingKeys,
  KEY_COMMANDS,
  keysOf,
  loadKeys,
  resetKeys,
  setKeys,
  setRecordingKeys,
  subscribeKeys,
} from "./keymap";

/** "diagnostics" is not a settings page: it opens from the command palette, without the page list. */
export type SettingsTab = "behavior" | "appearance" | "keys" | "herdr" | "extensions" | "sash" | "diagnostics";

let activeModal: HTMLDivElement | null = null;
let activeClose: (() => void) | null = null;

function formatUptime(ms?: number): string {
  if (!ms || ms < 0) return "—";
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export interface SettingsModalOpts {
  onRefreshHc?: () => void;
  onSyncHerdrSpaces?: () => Promise<void> | void;
  onReconnectMachine?: (machine: string) => Promise<void> | void;
  onOpenFile?: (path: string) => void;
  focusAddMachine?: boolean;
}

const NAV: Array<[SettingsTab, string]> = [
  ["behavior", "General"],
  ["appearance", "Appearance"],
  ["keys", "Keys"],
  ["herdr", "Machines"],
  ["extensions", "Extensions"],
  ["sash", "Sash"],
];

/** Settings whose value is true or false. */
type ToggleKey = {
  [K in keyof WorkbenchSettings]: WorkbenchSettings[K] extends boolean ? K : never;
}[keyof WorkbenchSettings];

export function toggleSettingsModal(
  initialTab: SettingsTab = "behavior",
  opts: SettingsModalOpts = {},
) {
  if (activeClose) {
    activeClose();
    return;
  }

  let currentTab: SettingsTab = initialTab;
  let shownTab: SettingsTab | null = null;
  let pendingFocusAddMachine = Boolean(opts.focusAddMachine);
  let hcInfoCache: HcInfo | null = null;
  let hcLoading = false;
  let hcError: string | null = null;
  let sshHosts: string[] = [];
  let addOptionsOpen = false;
  let menu: HTMLElement | null = null;

  const loadHcInfo = async () => {
    hcLoading = true;
    hcError = null;
    if (currentTab === "herdr") renderAll();
    try {
      hcInfoCache = await api.hcInfo();
    } catch (err) {
      hcError = String(err);
    } finally {
      hcLoading = false;
      if (activeModal === backdrop && currentTab === "herdr") renderAll();
    }
  };

  const backdrop = h("div", "modal-backdrop");
  const modal = h("div", "modal settings-modal", { tabIndex: -1 });
  const giveFocusBack = keepFocus();
  const nav = h("div", "settings-nav");
  const content = h("div", "settings-content");
  const closeBtn = h("button", "icon-btn settings-close", { innerHTML: uiIcon("close", 14), title: "Close (Esc)" });
  modal.append(nav, content, closeBtn);
  backdrop.appendChild(modal);
  document.body.appendChild(backdrop);
  modal.focus({ preventScroll: true }); // else keys still go to the terminal behind it
  activeModal = backdrop;

  let cleanupDiagnostics: (() => void) | null = null;

  const closeMenu = () => {
    menu?.remove();
    menu = null;
  };

  const close = () => {
    closeMenu();
    cleanupDiagnostics?.();
    cleanupDiagnostics = null;
    window.removeEventListener("keydown", onKey, true);
    stopRecording();
    unsubKeys();
    unsubSettings();
    unsubExt();
    backdrop.remove();
    giveFocusBack();
    if (activeModal === backdrop) {
      activeModal = null;
      activeClose = null;
    }
  };
  activeClose = close;

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || isRecordingKeys()) return;
    if ([...document.querySelectorAll(".modal-backdrop")].pop() !== backdrop) return; // a question on top closes first
    e.preventDefault();
    e.stopPropagation();
    if (menu) closeMenu();
    else close();
  };
  window.addEventListener("keydown", onKey, true);
  closeBtn.onclick = close;
  backdrop.addEventListener("click", (e) => {
    closeMenu();
    if (e.target === backdrop) close();
  });

  // --- Building blocks: one row = name and short explanation on the left, one control on the right ---

  const row = (label: string, desc: string, ...controls: HTMLElement[]) => {
    const el = h("div", "set-row");
    const info = h("div", "set-info", {
      innerHTML: `<div class="set-label">${escapeHtml(label)}</div>${desc ? `<div class="set-desc">${escapeHtml(desc)}</div>` : ""}`,
    });
    el.append(info, ...controls);
    return el;
  };

  const heading = (text: string) => {
    const el = h("div", "set-heading", { textContent: text });
    return el;
  };

  const toggle = (checked: boolean, onChange: (val: boolean) => void) => {
    const btn = h("button", `set-switch${checked ? " on" : ""}`);
    btn.setAttribute("role", "switch");
    btn.setAttribute("aria-checked", String(checked));
    btn.innerHTML = `<span class="set-thumb"></span>`;
    btn.onclick = () => onChange(!checked);
    return btn;
  };

  const toggleRow = (key: ToggleKey, label: string, desc: string) =>
    row(label, desc, toggle(settings.value[key], (v) => settings.update({ [key]: v })));

  const select = <T extends string | number>(value: T, options: Array<[T, string]>, onChange: (v: T) => void) => {
    const el = h("select", "set-select");
    // A value from an older version or an edited file still shows as it is.
    const all = options.some(([v]) => v === value) ? options : [[value, String(value)] as [T, string], ...options];
    for (const [v, label] of all) {
      const o = h("option", "", { value: String(v), textContent: label });
      o.selected = v === value;
      el.appendChild(o);
    }
    el.onchange = () => onChange(all[el.selectedIndex][0]);
    return el;
  };

  const stepper = (text: string, step: (dir: 1 | -1) => void) => {
    const el = h("div", "set-stepper");
    const btn = (label: string, dir: 1 | -1) => {
      const b = h("button", "btn", { textContent: label, onclick: () => step(dir) });
      return b;
    };
    const val = h("span", "set-val", { textContent: text });
    el.append(btn("−", -1), val, btn("+", 1));
    return el;
  };

  const textInput = (value: string, placeholder: string, onChange: (v: string) => void) => {
    const el = h("input", "dialog-input set-text", { value, placeholder });
    el.onchange = () => onChange(el.value.trim());
    return el;
  };

  const button = (label: string, onClick: (b: HTMLButtonElement) => unknown, cls = "") => {
    const b = h("button", `btn ${cls}`.trim(), { textContent: label });
    b.onclick = (e) => {
      e.stopPropagation();
      void onClick(b);
    };
    return b;
  };

  /** Runs a slow action: the button shows `busy` meanwhile, and an error becomes a message. */
  const run = async (b: HTMLButtonElement | null, busy: string, action: () => Promise<string | void>) => {
    const label = b?.textContent ?? "";
    if (b) {
      b.disabled = true;
      b.textContent = busy;
    }
    try {
      const done = await action();
      if (done) showToast(done);
      opts.onRefreshHc?.();
      await loadHcInfo();
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      if (b) {
        b.disabled = false;
        b.textContent = label;
      }
    }
  };

  const fold = (label: string, open: boolean, onToggle: (open: boolean) => void, ...children: HTMLElement[]) => {
    const el = h("details", "set-fold");
    el.open = open;
    const sum = h("summary", "", { textContent: label });
    el.append(sum, ...children);
    el.ontoggle = () => onToggle(el.open);
    return el;
  };

  // --- Tabs ---

  const renderNav = () => {
    nav.innerHTML = `<div class="settings-nav-title">Settings</div>`;
    for (const [id, label] of NAV) {
      const b = h("button", `settings-nav-item${currentTab === id ? " active" : ""}`, { textContent: label });
      b.onclick = () => {
        currentTab = id;
        renderAll();
      };
      nav.appendChild(b);
    }
  };

  const renderGeneral = () => {
    const s = settings.value;
    content.append(
      toggleRow("notifyOnAgentAttention", "Notify when an agent is done", "Also when it needs you. Only while Sash is in the background."),
      toggleRow("soundOnAgentAttention", "Play a sound too", ""),
      toggleRow("autoSave", "Auto save", "When you stop typing or leave the editor. Never over a change by an agent."),
      row(
        "Archive unused Spaces",
        "Pinned Spaces stay. Files are never touched.",
        select(
          s.spaceArchiveDays as number,
          [0, 7, 14, 30].map((d) => [d, d === 0 ? "Never" : `After ${d} days`] as [number, string]),
          (v) => settings.update({ spaceArchiveDays: v as SpaceArchiveDays }),
        ),
      ),
      row(
        "Terminal history",
        "Lines kept per terminal.",
        select(
          s.terminalScrollback,
          [300, 1000, 2500, 5000].map((n) => [n, `${n} lines`] as [number, string]),
          (v) => settings.update({ terminalScrollback: v }),
        ),
      ),
      row(
        "Reset settings",
        "Extensions stay as they are.",
        button("Reset", async () => {
          const ok = await confirmDialog({
            title: "Reset settings",
            message: "Set all settings back to their defaults?",
            confirmLabel: "Reset",
            danger: true,
          });
          if (!ok) return;
          settings.reset();
          showToast("Settings reset to defaults");
        }),
      ),
    );
  };

  const renderAppearance = () => {
    const s = settings.value;
    content.append(
      row(
        "Theme",
        "",
        select(s.theme, Object.values(THEMES).map((t) => [t.id, t.label] as [string, string]), (v) =>
          settings.update({ theme: v }),
        ),
      ),
      row(
        "File icons",
        "",
        select(s.fileIcons, Object.entries(FILE_ICON_THEMES).map(([id, t]) => [id, t.label] as [string, string]), (v) =>
          settings.update({ fileIcons: v }),
        ),
      ),
      row(
        "Zoom",
        "Ctrl + and Ctrl - also work.",
        stepper(`${Math.round(s.zoom * 100)}%`, (d) =>
          settings.update({ zoom: Math.min(1.5, Math.max(0.75, +(s.zoom + d * 0.1).toFixed(2))) }),
        ),
      ),
      row("Animations", "Short transitions for panes, menus and dialogs.", toggle(animationsOn(), (v) => settings.update({ animations: v }))),
      row("Code font", "Used in the editor and in terminals.", textInput(s.monoFont, "", (v) => settings.update({ monoFont: v || s.monoFont }))),
      row(
        "Code font size",
        "",
        stepper(`${s.fontSize}px`, (d) =>
          settings.update({ fontSize: Math.min(20, Math.max(10, +(s.fontSize + d * 0.5).toFixed(1))) }),
        ),
      ),
    );
  };

  const showMachineMenu = (anchor: HTMLElement, m: HcInfo["machines"][number], localVer: string) => {
    const wasOpen = menu !== null;
    closeMenu();
    if (wasOpen) return;
    const r = anchor.getBoundingClientRect();
    const { el, item: add } = createMenu(
      closeMenu,
      { left: Math.max(8, r.right - 180), top: r.bottom + 4 },
      "over-modal",
    );
    add(`Install hc ${localVer} there`, () =>
      void run(null, "", async () => {
        showToast(`Updating hc on ${m.name}…`);
        await api.hcMachineUpdate(m.name);
        return `Updated hc on ${m.name}`;
      }),
    );
    add("Rename…", async () => {
      const next = (await promptDialog({ title: "Rename machine", defaultValue: m.name, confirmLabel: "Rename" }))?.trim();
      if (!next || next === m.name) return;
      void run(null, "", async () => {
        await api.hcMachineRename(m.name, next);
        return `Renamed ${m.name} to ${next}`;
      });
    });
    add(
      "Remove…",
      async () => {
        const box = sandboxName(m);
        const ok = await confirmDialog({
          title: "Remove machine",
          message: `Remove "${m.name}" from the list?`,
          detail: box ? SANDBOX_REMOVE_DETAIL : "Terminals on that machine keep running.",
          confirmLabel: "Remove",
          danger: true,
        });
        if (!ok) return;
        void run(null, "", async () => {
          await (box ? api.sandboxRemove(box, m.name) : api.hcMachineRemove(m.name));
          return `Removed ${m.name}`;
        });
      },
      "danger",
    );
    document.body.appendChild(el);
    menu = el;
  };

  const renderMachines = () => {
    if (!hcInfoCache) {
      if (hcError) {
        content.append(row("Could not reach hc", hcError, button("Retry", () => loadHcInfo())));
        return;
      }
      const note = h("div", "set-desc", { textContent: "Loading machines…" });
      content.append(note);
      if (!hcLoading) void loadHcInfo();
      return;
    }
    const info = hcInfoCache;
    const srv = info.server;
    const running = Boolean(srv?.pid);
    const localVer = srv?.version || info.cli_version.replace(/^hc\s+/, "");

    for (const m of info.machines) {
      const online = m.state === "connected" || m.state === "online";
      const outdated = Boolean(m.version && localVer && m.version !== localVer);
      const target = m.target || m.host || m.name;
      const desc = [
        online ? "Connected" : m.why || (m.state === "offline" ? "Offline" : m.state),
        target === m.name ? "" : target,
        outdated ? `hc ${m.version}, here ${localVer}` : "",
      ].filter(Boolean);
      const el = row(m.name, desc.join(" · "));
      const dot = h("span", `herdr-dot ${online ? "online" : ""}`);
      el.querySelector(".set-label")!.prepend(dot);
      if (!online) {
        const auth = Boolean(store.state.machineAuthUrls[m.name]);
        el.append(
          button(auth ? "Log in" : "Reconnect", (b) =>
            run(b, "Checking…", async () => {
              if (opts.onReconnectMachine) await opts.onReconnectMachine(m.name);
              else await api.hcMachineReconnect(m.name, true, true);
            }),
          ),
        );
      }
      const more = h("button", "icon-btn");
      more.innerHTML = uiIcon("more", 14);
      more.title = "Update, rename or remove";
      more.onclick = (e) => {
        e.stopPropagation();
        showMachineMenu(more, m, localVer);
      };
      el.append(more);
      content.append(el);
    }

    // Add a machine: the SSH name is enough, the rest is optional.
    const target = textInput("", "SSH name, or user@host", () => {});
    target.setAttribute("list", "sash-ssh-hosts");
    const hosts = document.createElement("datalist");
    hosts.id = "sash-ssh-hosts";
    const fillHosts = () => {
      const known = new Set(info.machines.flatMap((m) => [m.name, m.target, m.host]));
      hosts.innerHTML = sshHosts
        .filter((h) => !known.has(h))
        .map((h) => `<option value="${escapeHtml(h)}"></option>`)
        .join("");
    };
    fillHosts();
    const name = textInput("", "Same as the SSH name", () => {});
    const via = textInput("", "For example: fly ssh console -a app -C", () => {});
    let install = true;
    const installRow = row("Install hc there", "");
    const drawInstall = () => {
      installRow.querySelector("button")?.remove();
      installRow.append(
        toggle(install, (v) => {
          install = v;
          drawInstall();
        }),
      );
    };
    drawInstall();
    const add = button("Add", (b) => {
      const t = target.value.trim();
      const v = via.value.trim();
      const n = name.value.trim();
      if (!t && !v) {
        target.focus();
        return;
      }
      if (v && !n) {
        showToast("A connection command also needs a name", "error");
        name.focus();
        return;
      }
      return run(b, "Connecting…", async () => {
        await api.hcMachineAdd({ target: t, name: n || null, via: v || null, install, temp: false });
        return `Added ${n || t}`;
      });
    });
    target.onkeydown = (e) => {
      if (e.key === "Enter") add.click();
    };
    const addRow = row("Add a machine", "Any host that you can reach with SSH.", target, add);
    addRow.append(hosts);
    content.append(
      addRow,
      fold(
        "More options for a new machine",
        addOptionsOpen,
        (o) => (addOptionsOpen = o),
        row("Name", "", name),
        row("Custom connect command", "Replaces SSH for this machine.", via),
        installRow,
      ),
      toggleRow("autoOpenAuthUrl", "Open login pages automatically", "When a machine asks you to log in again."),
    );
    if (sshHosts.length === 0) {
      api
        .sshConfigHosts()
        .then((list) => {
          sshHosts = list.map((h) => h.alias);
          fillHosts();
        })
        .catch(() => {});
    }
    if (pendingFocusAddMachine) {
      pendingFocusAddMachine = false;
      requestAnimationFrame(() => target.focus());
    }

    // hc itself
    const status = running
      ? `Running for ${formatUptime(srv?.uptime_ms)} · ${srv?.live ?? 0} open terminals`
      : "Not running";
    const open = () => {
      if (!opts.onOpenFile) return;
      close();
      opts.onOpenFile(info.config_path);
    };
    content.append(
      heading("Terminal server"),
      row(
        info.cli_version,
        status,
        button("Update", (b) =>
          run(b, "Checking…", async () => (await api.hcUpdateCli()).trim().split("\n")[0] || "hc is up to date"),
        ),
        button(running ? "Restart" : "Start", (b) =>
          run(b, running ? "Restarting…" : "Starting…", async () => {
            await api.hcServerAction(running ? "restart" : "start");
            return running ? "hc restarted" : "hc started";
          }),
        ),
      ),
      row("Configuration file", info.config_path, button("Open", open)),
    );
  };

  // --- Keys: like Obsidian's hotkeys. Search, a chip per key, + to record one, ↺ back to the default ---

  let keyQuery = "";
  let recordingId: string | null = null;
  let keyList: HTMLElement | null = null;

  const onRecordKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    const id = recordingId;
    if (!id) return;
    if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      stopRecording();
      drawKeyList();
      return;
    }
    const chord = chordOf(e);
    if (!chord) return; // a modifier alone: wait for the key
    stopRecording();
    if (!keysOf(id).includes(chord)) setKeys(id, [...keysOf(id), chord]);
    const others = conflictsOf(chord, id);
    if (others.length) {
      const names = others.map((o) => KEY_COMMANDS.find((c) => c.id === o)?.name ?? o).join(", ");
      showToast(`${chordLabel(chord)} is also the key of ${names}. The first one in the list wins.`, "error");
    }
  };

  function stopRecording() {
    if (!recordingId) return;
    recordingId = null;
    setRecordingKeys(false);
    window.removeEventListener("keydown", onRecordKey, true);
  }

  const startRecording = (id: string) => {
    stopRecording();
    recordingId = id;
    setRecordingKeys(true);
    window.addEventListener("keydown", onRecordKey, true);
    drawKeyList();
  };

  const keyRow = (c: (typeof KEY_COMMANDS)[number]) => {
    const keys = h("div", "key-chips");
    for (const k of keysOf(c.id)) {
      const others = conflictsOf(k, c.id);
      const chip = h("span", `key-chip${others.length ? " conflict" : ""}`, {
        textContent: chordLabel(k),
        title: others.length ? `Also used by: ${others.map((o) => KEY_COMMANDS.find((x) => x.id === o)?.name ?? o).join(", ")}` : "",
      });
      const del = h("button", "key-chip-del", { innerHTML: uiIcon("close", 10), title: "Remove this key" });
      del.onclick = (e) => {
        e.stopPropagation();
        setKeys(c.id, keysOf(c.id).filter((x) => x !== k));
      };
      chip.append(del);
      keys.append(chip);
    }
    if (recordingId === c.id) keys.append(h("span", "key-chip recording", { textContent: "Press a key… (Esc cancels)" }));
    const add = h("button", "icon-btn", { innerHTML: uiIcon("plus", 12), title: "Add a key" });
    add.onclick = (e) => {
      e.stopPropagation();
      startRecording(c.id);
    };
    const reset = h("button", "icon-btn", { innerHTML: uiIcon("refresh", 12), title: "Back to the default key" });
    reset.onclick = (e) => {
      e.stopPropagation();
      resetKeys(c.id);
    };
    reset.style.visibility = isDefault(c.id) ? "hidden" : "visible";
    const el = row(c.name, "", keys, add, reset);
    el.classList.add("key-row");
    return el;
  };

  function drawKeyList() {
    if (!keyList) return;
    const q = keyQuery.trim().toLowerCase();
    keyList.innerHTML = "";
    let group = "";
    for (const c of KEY_COMMANDS) {
      const text = `${c.name} ${keysOf(c.id).map(chordLabel).join(" ")}`.toLowerCase();
      if (q && !text.includes(q)) continue;
      if (c.group !== group) {
        group = c.group;
        keyList.append(heading(group));
      }
      keyList.append(keyRow(c));
    }
    if (!keyList.childElementCount) keyList.append(h("div", "set-desc", { textContent: "No command matches." }));
  }

  const renderKeys = () => {
    const search = h("input", "dialog-input set-text key-search", { value: keyQuery, placeholder: "Search a command or a key" });
    search.oninput = () => {
      keyQuery = search.value;
      drawKeyList();
    };
    keyList = h("div", "key-list");
    content.append(
      search,
      row(
        "tmux keys",
        settings.value.tmuxKeys
          ? `${tmuxPrefixLabel()}, then a tmux key such as % or c. In a terminal where tmux runs, the keys go to tmux.`
          : "Use the prefix from your tmux.conf (or Ctrl+B) and the usual tmux keys for panes and Views.",
        toggle(settings.value.tmuxKeys === true, (v) => void setTmuxKeys(v)),
      ),
      row(
        "keys.json",
        "Your keys are saved in ~/.config/sash/keys.json. You can also edit the file and reload it here.",
        button("Reload", async () => {
          const err = await loadKeys();
          showToast(err ?? "Keys reloaded", err ? "error" : undefined);
        }),
      ),
      keyList,
    );
    drawKeyList();
  };
  const unsubKeys = subscribeKeys(() => {
    if (currentTab === "keys") drawKeyList();
  });

  const renderExtensions = () => {
    const list = extensions.list();
    for (const rec of list) {
      const own = rec.source === "user" ? "Your extension. " : "";
      const el = row(
        rec.ext.name,
        `${own}${rec.ext.description}`,
        toggle(rec.enabled, (next) => extensions.setEnabled(rec.ext.id, next)),
      );
      if (rec.error) {
        const err = h("div", "ext-err", { textContent: rec.error });
        el.querySelector(".set-info")!.appendChild(err);
      }
      content.append(el);
    }
    content.append(
      row(
        "Extensions folder",
        extensions.extensionsDir,
        button("Reload", async () => {
          const n = await extensions.reloadUserExtensions();
          showToast(`Loaded ${n} extension${n === 1 ? "" : "s"}`);
        }),
      ),
    );
  };

  // --- Sash itself: which build runs, and is there a newer one ---

  let exePath: string | null = null;
  let checking = false;

  const renderSash = () => {
    const redraw = () => {
      if (activeModal === backdrop && currentTab === "sash") renderAll();
    };
    if (exePath === null) {
      exePath = "";
      api.sashExePath().then((p) => {
        exePath = p;
        redraw();
      }, () => {});
    }
    const when = (t: string | number) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const built = [
      BUILD.commit && `Commit ${BUILD.commit}${BUILD.changed ? " with local changes" : ""}`,
      BUILD.time && `built ${when(BUILD.time)}`,
    ].filter(Boolean);

    const check = button(checking ? "Checking…" : "Check now", async () => {
      checking = true;
      redraw();
      try {
        await checkForUpdate();
      } catch (err) {
        showToast(`Could not check for updates: ${err instanceof Error ? err.message : String(err)}`, "error");
      } finally {
        checking = false;
        redraw();
      }
    });
    check.disabled = checking;

    const { checkedAt, latest } = updateState();
    const newer = availableUpdate();
    const command = newer && exePath ? updateCommand(exePath) : "";
    const status = !checkedAt ? "Not checked yet" : `${latest ? "Up to date" : "No release yet"} · checked ${when(checkedAt)}`;
    const updates = newer
      ? row(`Sash ${newer} is available`, command && `Run this in a terminal: ${command}`)
      : row("Updates", status);
    if (command) {
      updates.append(
        button("Copy command", async () => {
          await api.clipboardWrite(command);
          showToast("Copied. Run it in a terminal.");
        }),
      );
    }
    updates.append(check);

    content.append(
      row(`Sash ${BUILD.version}`, built.join(" · ")),
      updates,
      toggleRow("checkUpdates", "Check once a day", "Asks GitHub for the newest release. Nothing is installed by itself."),
    );
  };

  const renderAll = () => {
    closeMenu();
    cleanupDiagnostics?.();
    cleanupDiagnostics = null;
    // A change redraws the tab; it must not jump back to the top.
    const top = shownTab === currentTab ? content.scrollTop : 0;
    shownTab = currentTab;
    renderNav();
    content.innerHTML = "";
    const title = h("h2", "settings-title", {
      textContent: currentTab === "diagnostics" ? "Diagnostics" : (NAV.find(([id]) => id === currentTab)?.[1] ?? ""),
    });
    content.append(title);
    modal.classList.toggle("no-nav", currentTab === "diagnostics");
    if (currentTab === "appearance") renderAppearance();
    else if (currentTab === "behavior") renderGeneral();
    else if (currentTab === "herdr") renderMachines();
    else if (currentTab === "keys") renderKeys();
    else if (currentTab === "diagnostics") cleanupDiagnostics = mountDiagnosticsTab(content);
    else if (currentTab === "sash") renderSash();
    else renderExtensions();
    content.scrollTop = top;
  };

  const unsubSettings = settings.subscribe(renderAll);
  const unsubExt = extensions.subscribe(renderAll);
  renderAll();
}
