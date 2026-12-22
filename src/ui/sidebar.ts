import {
  agentShortName,
  api,
  isAgentTerminal,
  type HcTerminal,
} from "../api";
import { store, type SpaceModel } from "../store";
import { settings } from "../settings";
import { choiceDialog, confirmDialog, promptDialog, showToast } from "./dialogs";
import { escapeHtml } from "./html";
import { uiIcon } from "./icons";
import { pressGuard } from "./press_guard";
import { listRailSections, subscribeRailSections, type RailSectionInstance } from "./rail_sections";
import type { SettingsTab } from "./settings_modal";
import { h } from "./dom";
import { keyLabel } from "./keymap";
import { createMenu } from "./menu";

const SEEN_TURNS_KEY = "workbench.seenTurns.v1";
const ACTIVITY_KEY = "workbench.agentActivity.v1";

function loadJsonMap<T>(key: string): Record<string, T> {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {};
}

function saveJsonMap(key: string, val: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

function formatShortAge(ts?: number): string {
  if (!ts) return "";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return "<1m";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function formatArchiveAge(ts?: number): string {
  if (!ts) return "";
  const days = Math.max(0, Math.floor((Date.now() - ts) / 86_400_000));
  return days === 0 ? "today" : `${days}d`;
}

export interface SidebarCallbacks {
  onNewSpace: (defaultMachine: string | null) => void;
  onEditSpace: (space: SpaceModel) => void;
  onRemoveSpace: (space: SpaceModel, killAddresses: string[]) => void;
  onNewTerminal: (space: SpaceModel, dir?: "row" | "col") => void;
  onNewAgent: (space: SpaceModel, cmd: string, label: string, dir?: "row" | "col") => void;
  onKillSession: (term: HcTerminal) => void;
  onPeekAgent?: (term: HcTerminal) => void;
  onOpenWorktrees?: (space: SpaceModel) => void;
  onReconnectMachine?: (machine: string) => void;
  onOpenSettings: (tab?: SettingsTab, opts?: { focusAddMachine?: boolean }) => void;
}

const AGENT_PRESETS: Array<{ label: string; cmd: string }> = [
  { label: "Claude", cmd: "claude" },
  { label: "Antigravity", cmd: "agy" },
  { label: "Codex", cmd: "codex" },
  { label: "Gemini", cmd: "gemini" },
  { label: "OpenCode", cmd: "opencode" },
];


export interface SpaceNews {
  stage: "blocked" | "working" | "done";
  text: string;
  /** Agents with news. */
  count: number;
}

/** What a Space's row says about its agents: the most urgent state. Null when nothing happens there. */
export function spaceNews(
  agents: HcTerminal[],
  isUnseen: (t: HcTerminal) => boolean,
  age: (t: HcTerminal) => string,
): SpaceNews | null {
  const on = agents.filter((t) => !t.offline);
  const blocked = on.filter((t) => t.status === "blocked" || t.status === "error");
  const working = on.filter((t) => t.status === "working");
  const done = on.filter(isUnseen);
  const count = blocked.length + working.length + done.length;
  if (blocked.length) return { stage: "blocked", text: "Waiting for you", count };
  if (working.length) {
    const t = working[0];
    return { stage: "working", text: cleanAgentTitle(t.title || t.status_msg, agentShortName(t.agent)) || "Working", count };
  }
  if (done.length) {
    const ago = age(done[0]);
    return { stage: "done", text: !ago || ago === "<1m" ? "Finished just now" : `Finished ${ago} ago`, count };
  }
  return null;
}

export function cleanAgentTitle(raw?: string | null, agentName?: string | null): string {
  const cleaned = (raw ?? "")
    .replace(/^(?:\[[.! ]+\]\s*|[\u2800-\u28FF]\s*|[✦✳✢✶✻✽✋⏳●○·\-–—]+\s*)+/u, "")
    .trim();
  if (!cleaned) return "";
  if (/^[~/]|^[A-Za-z]:\\/.test(cleaned)) return "";
  if (cleaned.includes("@")) return "";
  const low = cleaned.toLowerCase();
  const agLow = (agentName ?? "").trim().toLowerCase();
  if (agLow && (low === agLow || low === "claude code" || low === "antigravity")) {
    return "";
  }
  return cleaned;
}

function playAttentionChime(kind: "blocked" | "done") {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = kind === "blocked" ? [523.25, 440] : [587.33, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.08;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.04, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.15);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 400);
  } catch {}
}

export function createSidebar(cbs: SidebarCallbacks) {
  const el = h("aside", "sidebar");

  let activeMenu: HTMLDivElement | null = null;
  const collapsedMachines = new Set<string>();
  let hiddenSpacesCollapsed = true;
  let isDraggingSpace = false;
  let suppressSpaceClickUntil = 0;
  const seenTurns = loadJsonMap<number>(SEEN_TURNS_KEY);
  const agentActivity = loadJsonMap<{ sig: string; ts: number }>(ACTIVITY_KEY);
  const prevAgentStatus: Record<string, string> = {};

  /** The agent finished a turn that the user has not looked at. */
  const isUnseen = (t: HcTerminal) => t.status === "done" && (t.turn ?? 0) > (seenTurns[t.address] ?? 0);

  const markAgentsSeen = (terms: HcTerminal[]) => {
    let dirty = false;
    for (const term of terms) {
      const turn = term.turn ?? 0;
      if (seenTurns[term.address] !== turn) {
        seenTurns[term.address] = turn;
        dirty = true;
      }
    }
    if (dirty) saveJsonMap(SEEN_TURNS_KEY, seenTurns);
  };

  /** Agents by Space, from the last draw. */
  let agentsOfSpace = new Map<string, HcTerminal[]>();

  /** Shows the agent in its View. One that is not open anywhere is shown in the peek window. */
  const goToAgent = (term: HcTerminal) => {
    markAgentsSeen([term]);
    for (const view of store.state.views) {
      const pane = Object.values(view.panes).find((p) => p.type === "terminal" && p.address === term.address);
      if (!pane) continue;
      store.selectView(view.id);
      store.focusPane(view.id, pane.id);
      return;
    }
    cbs.onPeekAgent?.(term);
  };

  /** Sections added by extensions, by id. */
  const extSections = new Map<string, RailSectionInstance>();
  const closeMenu = () => {
    activeMenu?.remove();
    activeMenu = null;
    el.querySelector(".rail-host-btn")?.classList.remove("open");
    for (const s of extSections.values()) s.closePopover?.();
  };
  const onBeforeOpenPopover = () => {
    activeMenu?.remove();
    activeMenu = null;
    el.querySelector(".rail-host-btn")?.classList.remove("open");
  };
  window.addEventListener("click", closeMenu);

  const showAgentLauncher = (anchor: HTMLElement, space: SpaceModel) => {
    closeMenu();
    const rect = anchor.getBoundingClientRect();
    const { el: menu, item, sep } = createMenu(closeMenu, {
      left: Math.min(rect.left, window.innerWidth - 195),
      top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 210)),
    });

    const header = h("div", "ctx-head", { textContent: `New agent in ${space.name}` });
    menu.appendChild(header);

    const renderLauncherItems = (
      items: Array<{
        cmd: string;
        label: string;
        installed?: boolean;
        is_template?: boolean;
        description?: string | null;
      }>,
    ) => {
      menu.innerHTML = "";
      menu.appendChild(header);
      const regular = items.filter((i) => !i.is_template);
      const templates = items.filter((i) => i.is_template);
      regular.sort((a, b) => Number(b.installed !== false) - Number(a.installed !== false));

      for (const preset of regular) {
        const installed = preset.installed !== false;
        item(
          {
            title: installed ? `Start ${preset.label}` : `${preset.cmd} not detected in PATH`,
            innerHTML: `<span class="ctx-icon">${uiIcon("agent", 13)}</span><span>${escapeHtml(preset.label)}</span><span class="meta">${escapeHtml(preset.cmd)}</span>${preset.installed !== undefined ? `<span class="launcher-dot${installed ? " ok" : ""}"></span>` : ""}`,
          },
          () => cbs.onNewAgent(space, preset.cmd, preset.label),
          `ctx-row${installed ? "" : " dim"}`,
        );
      }

      if (templates.length > 0) sep();
      for (const tpl of templates) {
        item(
          {
            title: tpl.description ?? "",
            innerHTML: `<span class="ctx-icon">${uiIcon("puzzle", 13)}</span><span>${escapeHtml(tpl.label)}</span><span class="meta">template</span>`,
          },
          () => cbs.onNewAgent(space, tpl.cmd, tpl.label),
          "ctx-row",
        );
      }
    };

    renderLauncherItems(AGENT_PRESETS);
    document.body.appendChild(menu);
    activeMenu = menu;

    api
      .knownAgents(space.machine)
      .then((list) => {
        if (activeMenu === menu && Array.isArray(list) && list.length > 0) {
          renderLauncherItems(list);
        }
      })
      .catch(() => {});
  };

  const showSpaceMenu = (x: number, y: number, space: SpaceModel, anchor: HTMLElement) => {
    closeMenu();
    const { el: menu, item: addItem, sep: addSep } = createMenu(closeMenu, {
      left: Math.min(x, window.innerWidth - 205),
      top: y,
    });

    const head = h("div", "ctx-head", { textContent: space.machine ? `${space.name} · ${space.machine}` : space.name });
    menu.appendChild(head);

    // 1. Launch
    addItem("New Agent…", () => showAgentLauncher(anchor, space));
    addItem("New Shell", () => cbs.onNewTerminal(space));

    // 2. The agents that run here
    const running = (agentsOfSpace.get(space.id) ?? []).filter((t) => !t.offline);
    const agentLabel = (t: HcTerminal) => {
      const agent = agentShortName(t.agent);
      const task = cleanAgentTitle(t.title || t.status_msg, agent);
      const text = task ? `${agent}: ${task}` : agent;
      return text.length > 32 ? `${text.slice(0, 31)}…` : text;
    };
    addSep();
    for (const t of running) addItem(`Open ${agentLabel(t)}`, () => goToAgent(t));
    for (const t of running) addItem(`Stop ${agentLabel(t)}`, () => cbs.onKillSession(t), "danger");

    // 3. Customize Space
    addSep();
    addItem("Rename…", async () => {
      const next = await promptDialog({
        title: "Rename Space",
        defaultValue: space.name,
        confirmLabel: "Rename",
      });
      if (next?.trim()) store.renameSpace(space.id, next.trim());
    }, "", keyLabel("space.rename"));
    addItem("Edit Folder…", () => cbs.onEditSpace(space));
    if (cbs.onOpenWorktrees) {
      addItem("Worktrees…", () => cbs.onOpenWorktrees?.(space));
    }

    // 4. Pin, Visibility & Remove
    const visibleSpaceCount = store.state.spaces.filter((s) => !s.hidden).length;
    const canToggleHide = Boolean(space.hidden) || visibleSpaceCount > 1;
    const canRemove = store.state.spaces.length > 1;
    addSep();
    if (space.pinned) {
      addItem("Unpin Space", () => store.setSpacePinned(space.id, false));
    } else {
      addItem("Pin Space", () => store.setSpacePinned(space.id, true));
    }
    if (space.hidden) {
      addItem("Restore", () => store.setSpaceHidden(space.id, false));
    } else if (canToggleHide && visibleSpaceCount > 1) {
      addItem("Archive", () => store.setSpaceHidden(space.id, true));
    }

    if (canRemove) {
      addItem(
        "Remove",
        async () => {
          // Collect all live hc sessions belonging to this space (either in its views or matched by cwd)
          const addrSet = new Set<string>();
          for (const v of store.viewsInSpace(space.id)) {
            for (const p of Object.values(v.panes)) {
              if (p.type === "terminal" && p.address) addrSet.add(p.address);
            }
          }
          for (const t of store.state.terminals) {
            if (t.state === "live" && store.matchSpaceForTerminal(t)?.id === space.id) {
              addrSet.add(t.address);
            }
          }
          const liveAddrs = [...addrSet].filter((a) =>
            store.state.terminals.some((t) => t.address === a && t.state === "live"),
          );

          if (liveAddrs.length === 0) {
            const ok = await confirmDialog({
              title: "Remove Space",
              message: `Remove "${space.name}" from the sidebar?`,
              detail: "Your files on disk are never touched.",
              confirmLabel: "Remove",
              danger: true,
            });
            if (ok) cbs.onRemoveSpace(space, []);
            return;
          }

          const choice = await choiceDialog<"keep" | "kill">({
            title: `Remove "${space.name}"`,
            message: `This space has ${liveAddrs.length} live ${liveAddrs.length === 1 ? "session" : "sessions"} running.`,
            detail: "Choose whether to keep those terminals/agents running in hc or stop them cleanly.",
            choices: [
              { id: "keep", label: "Keep Running" },
              {
                id: "kill",
                label: `Kill ${liveAddrs.length} & Remove`,
                style: "danger",
              },
            ],
          });
          if (choice === "keep") cbs.onRemoveSpace(space, []);
          else if (choice === "kill") cbs.onRemoveSpace(space, liveAddrs);
        },
        "danger",
      );
    }

    document.body.appendChild(menu);
    const maxTop = Math.max(8, window.innerHeight - menu.offsetHeight - 8);
    menu.style.top = `${Math.min(y, maxTop)}px`;
    activeMenu = menu;
  };

  // --- Top header (40px, aligned with top View bar, draggable) ---
  const topHead = h("div", "rail-top-head");
  topHead.setAttribute("data-tauri-drag-region", "");
  const topTitle = h("span", "rail-title", { textContent: "Spaces" });
  const newSpaceBtn = h("button", "icon-btn section-add", {
    innerHTML: uiIcon("plus", 14),
    title: "New Space",
    onclick: () => cbs.onNewSpace(store.activeSpace().machine),
  });
  topHead.append(topTitle, newSpaceBtn);

  // --- Spaces grouped by machine ---
  const spacesScroll = h("div", "rail-spaces");

  // --- Footer ---
  const foot = h("div", "rail-bottom");
  const hostStatus = h("button", "rail-host-btn", { type: "button", title: "Switch machine or manage remote hosts" });

  const showMachineMenu = (anchor: HTMLElement) => {
    const alreadyOpen = activeMenu?.classList.contains("machine-menu");
    closeMenu();
    if (alreadyOpen) return;

    const rect = anchor.getBoundingClientRect();
    anchor.classList.add("open");
    const { el: menu, item, sep } = createMenu(closeMenu, {
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 235)),
      bottom: Math.max(8, window.innerHeight - rect.top + 8),
    }, "machine-menu");

    const activeMachine = store.activeSpace().machine ?? null;
    const hostList: Array<{ id: string | null; label: string; connected: boolean }> = [
      { id: null, label: "This computer", connected: true },
    ];
    const seen = new Set<string>();
    for (const m of store.state.machines) {
      if (seen.has(m.name)) continue;
      seen.add(m.name);
      hostList.push({
        id: m.name,
        label: m.name,
        connected: m.state === "connected" || m.state === "online",
      });
    }
    for (const sp of store.state.spaces) {
      if (sp.machine && !seen.has(sp.machine)) {
        seen.add(sp.machine);
        hostList.push({ id: sp.machine, label: sp.machine, connected: false });
      }
    }

    for (const host of hostList) {
      const isAct = host.id === activeMachine;
      item(
        {
          innerHTML: `
        <span class="ctx-icon">${uiIcon(host.id ? "server" : "monitor", 13)}</span>
        <span class="machine-menu-label">${escapeHtml(host.label)}</span>
        ${host.id && !host.connected ? `<span class="machine-dot" title="Offline"></span>` : ""}
        ${isAct ? `<span class="machine-menu-check">${uiIcon("check", 13)}</span>` : ""}
      `,
        },
        () => {
          const visible = store.spacesForHost(host.id);
          const target = visible[0] ?? store.state.spaces.find((s) => s.machine === host.id);
          if (target) store.selectSpace(target.id);
          else cbs.onNewSpace(host.id);
        },
        `ctx-row machine-menu-item${isAct ? " active" : ""}`,
      );
    }
    sep();
    const iconItem = (icon: "plus" | "settings", label: string, fn: () => void) =>
      item({ innerHTML: `<span class="ctx-icon">${uiIcon(icon, 13)}</span><span>${label}</span>` }, fn, "ctx-row");
    iconItem("plus", "Add machine", () => cbs.onOpenSettings("herdr", { focusAddMachine: true }));
    iconItem("settings", "Manage machines", () => cbs.onOpenSettings("herdr"));

    document.body.appendChild(menu);
    activeMenu = menu;
  };

  hostStatus.onclick = (e) => {
    e.stopPropagation();
    showMachineMenu(hostStatus);
  };

  const footActions = h("div", "pane-actions");

  const settingsBtn = h("button", "icon-btn", {
    innerHTML: uiIcon("settings", 14),
    title: "Settings (Ctrl+,)",
    onclick: () => cbs.onOpenSettings(),
  });

  const collapseBtn = h("button", "icon-btn", {
    innerHTML: uiIcon("chevronsLeft", 14),
    title: "Collapse sidebar (Ctrl+Shift+B)",
    onclick: () => store.toggleSidebar(),
  });

  footActions.append(settingsBtn, collapseBtn);
  foot.append(hostStatus, footActions);

  el.append(topHead, spacesScroll, foot);

  // Bottom sections (from extensions) are reordered by dragging their headers.
  const SECTION_ORDER_KEY = "workbench.railSectionOrder";
  const sections = new Map<string, HTMLElement>();
  const applySectionOrder = (order: string[]) => {
    const known = order.filter((id) => sections.has(id));
    for (const id of sections.keys()) if (!known.includes(id)) known.push(id);
    for (const id of known) el.insertBefore(sections.get(id)!, foot);
  };
  const applySavedOrder = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(SECTION_ORDER_KEY) ?? "[]");
      applySectionOrder(Array.isArray(saved) ? saved.map(String) : []);
    } catch {}
  };

  // A drag must not also toggle the section: swallow the click that follows the mouseup.
  let suppressHeadClickUntil = 0;
  el.addEventListener(
    "click",
    (e) => {
      if (Date.now() < suppressHeadClickUntil) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );

  const wireSection = (id: string, sec: HTMLElement) => {
    sec.dataset.section = id;
    const head = sec.firstElementChild as HTMLElement;
    head.title = "Click to collapse · drag to reorder";
    head.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || (ev.target as HTMLElement).closest("button")) return;
      const startY = ev.clientY;
      let dragging = false;
      let target: HTMLElement | null = null;
      let pos: "before" | "after" = "before";
      const clearMark = () => {
        for (const s of sections.values()) s.classList.remove("drop-before", "drop-after");
      };
      const onMove = (m: MouseEvent) => {
        if (!dragging) {
          if (Math.abs(m.clientY - startY) < 5) return;
          dragging = true;
          sec.classList.add("section-dragging");
          document.body.style.cursor = "grabbing";
        }
        target = null;
        let best = Infinity;
        for (const other of sections.values()) {
          const r = other.getBoundingClientRect();
          const mid = r.top + r.height / 2;
          if (Math.abs(m.clientY - mid) < best) {
            best = Math.abs(m.clientY - mid);
            target = other;
            pos = m.clientY < mid ? "before" : "after";
          }
        }
        clearMark();
        if (target === sec) target = null;
        target?.classList.add(pos === "before" ? "drop-before" : "drop-after");
      };
      const finish = (commit: boolean) => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onBlur);
        clearMark();
        sec.classList.remove("section-dragging");
        document.body.style.cursor = "";
        if (!dragging) return;
        suppressHeadClickUntil = Date.now() + 150;
        if (!commit || !target) return;
        const order = [...el.children]
          .map((c) => (c as HTMLElement).dataset.section)
          .filter((x): x is string => Boolean(x) && x !== id);
        const at = order.indexOf(target.dataset.section!);
        order.splice(pos === "before" ? at : at + 1, 0, id);
        applySectionOrder(order);
        localStorage.setItem(SECTION_ORDER_KEY, JSON.stringify(order));
      };
      const onUp = () => finish(true);
      const onBlur = () => finish(false);
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onBlur);
    });
  };

  // Extensions add and remove their sections while the app runs.
  const failedSections = new Set<string>();
  const syncExtSections = () => {
    const specs = new Map(listRailSections().map((s) => [s.id, s]));
    for (const id of failedSections) if (!specs.has(id)) failedSections.delete(id);
    for (const [id, inst] of extSections) {
      if (specs.has(id)) continue;
      inst.dispose();
      inst.el.remove();
      extSections.delete(id);
      sections.delete(id);
    }
    for (const [id, spec] of specs) {
      if (sections.has(id) || failedSections.has(id)) continue;
      let inst: RailSectionInstance;
      try {
        inst = spec.create({ onBeforeOpenPopover });
        if (!inst.el.firstElementChild) throw new Error("the section has no header element");
      } catch (e) {
        failedSections.add(id); // do not try again on every change
        console.error(`sidebar section ${id}`, e);
        continue;
      }
      extSections.set(id, inst);
      sections.set(id, inst.el);
      wireSection(id, inst.el);
    }
    applySavedOrder();
  };
  syncExtSections();
  subscribeRailSections(syncExtSections);

  const press = pressGuard(el);
  const render = () => press.run(draw);
  const draw = () => {
    const st = store.state;
    el.classList.toggle("collapsed", st.sidebarCollapsed);
    extSections.get("memory")?.el.classList.toggle("active", Boolean(st.spaces.find((s) => s.id === st.activeSpaceId)?.memory));

    const live = st.terminals.filter((t) => t.state === "live");
    const agents = live.filter(isAgentTerminal);

    // Which agents have news, before the Space rows show it.
    const activeView = store.activeView();

    let seenDirty = false;
    let actDirty = false;
    const now = Date.now();
    const activeViewAddrs = new Set<string>();
    if (activeView) {
      for (const p of Object.values(activeView.panes)) {
        if (p.type === "terminal" && p.address) activeViewAddrs.add(p.address);
      }
    }

    for (const term of agents) {
      const turn = term.turn ?? 0;
      const curSt = term.status === "error" ? "blocked" : (term.status ?? "idle");
      const prevSt = prevAgentStatus[term.address];
      const sig = `${curSt}:${turn}`;
      if (!agentActivity[term.address]) {
        agentActivity[term.address] = { sig, ts: now };
        actDirty = true;
      } else if (agentActivity[term.address].sig !== sig) {
        agentActivity[term.address] = { sig, ts: now };
        actDirty = true;
      }

      if (curSt === "working") {
        // Ensure once this working turn completes, it pops into Done!
        const want = Math.max(0, turn - 1);
        if (seenTurns[term.address] === undefined || seenTurns[term.address] >= turn) {
          seenTurns[term.address] = want;
          seenDirty = true;
        }
      } else if (activeViewAddrs.has(term.address)) {
        if (seenTurns[term.address] !== turn) {
          seenTurns[term.address] = turn;
          seenDirty = true;
        }
      } else if (seenTurns[term.address] === undefined) {
        // Seed pre-existing non-working sessions as already seen so only newly finished turns surface in Done
        seenTurns[term.address] = turn;
        seenDirty = true;
      }

      if (prevSt !== undefined && prevSt !== curSt && !document.hasFocus()) {
        const spName = store.matchSpaceForTerminal(term)?.name ?? term.name ?? term.address;
        if (curSt === "blocked") {
          if (settings.value.notifyOnAgentAttention) {
            api
              .notifyDesktop(`Agent needs you (${spName})`, cleanAgentTitle(term.title, agentShortName(term.agent)) || term.address)
              .catch(() => {});
          }
          if (settings.value.soundOnAgentAttention) playAttentionChime("blocked");
        } else if (curSt === "done" && !activeViewAddrs.has(term.address)) {
          if (settings.value.notifyOnAgentAttention) {
            api
              .notifyDesktop(`Agent finished (${spName})`, cleanAgentTitle(term.title, agentShortName(term.agent)) || term.address)
              .catch(() => {});
          }
          if (settings.value.soundOnAgentAttention) playAttentionChime("done");
        }
      }
      prevAgentStatus[term.address] = curSt;
    }
    if (seenDirty) saveJsonMap(SEEN_TURNS_KEY, seenTurns);
    if (actDirty) saveJsonMap(ACTIVITY_KEY, agentActivity);

    // An agent belongs to the Space of the View that shows it, else to the Space of its folder.
    const viewSpaceOf = new Map<string, string>();
    for (const v of st.views) {
      for (const p of Object.values(v.panes)) if (p.type === "terminal" && p.address) viewSpaceOf.set(p.address, v.spaceId);
    }
    agentsOfSpace = new Map();
    for (const a of agents) {
      const spaceId = viewSpaceOf.get(a.address) ?? store.matchSpaceForTerminal(a)?.id;
      if (spaceId) agentsOfSpace.set(spaceId, [...(agentsOfSpace.get(spaceId) ?? []), a]);
    }
    const newsOf = (sp: SpaceModel) =>
      spaceNews(agentsOfSpace.get(sp.id) ?? [], isUnseen, (t) => formatShortAge(agentActivity[t.address]?.ts));

    // 1. Group Spaces by machine: null ("This computer") first, then remote hc machines
    const machineOrder: Array<{ id: string | null; label: string; connected: boolean; why?: string | null; retrying?: boolean }> = [
      { id: null, label: "This computer", connected: true },
    ];
    const seenMachines = new Set<string>();
    for (const m of st.machines) {
      seenMachines.add(m.name);
      machineOrder.push({
        id: m.name,
        label: m.name,
        connected: m.state === "connected" || m.state === "online",
        why: m.why,
        retrying: m.state === "unreachable",
      });
    }
    for (const sp of st.spaces) {
      if (sp.machine && !seenMachines.has(sp.machine)) {
        seenMachines.add(sp.machine);
        machineOrder.push({ id: sp.machine, label: sp.machine, connected: false });
      }
    }

    if (!isDraggingSpace) {
      spacesScroll.innerHTML = "";
    }
    for (const host of isDraggingSpace ? [] : machineOrder) {
      const hostKey = host.id ?? "__local__";
      const isCollapsed = collapsedMachines.has(hostKey);
      const hostSpaces = store.spacesForHost(host.id);

      const grp = h("div", `machine-group${host.connected ? "" : " offline"}`);

      const mHead = h("div", "machine-head");

      if (isCollapsed) {
        // A folded machine still shows that one of its agents has news.
        mHead.classList.add("collapsed");
        const stages = hostSpaces.map((sp) => newsOf(sp)?.stage);
        const top = (["blocked", "working", "done"] as const).find((x) => stages.includes(x));
        if (top) mHead.append(h("span", `space-swatch ${top}`));
      }

      const mLeft = h("span", "machine-left", {
        innerHTML: `<span class="machine-ic">${uiIcon(host.id ? "server" : "monitor", 13)}</span><span class="machine-label">${escapeHtml(host.label)}</span>`,
      });
      if (host.id && !host.connected) {
        // Sash probes an unreachable machine again every 10 s; one that needs a login waits for the user.
        const state = st.machineAuthUrls[host.id] ? "login needed" : host.retrying ? "reconnecting…" : "offline";
        mLeft.appendChild(h("span", "machine-state", { textContent: state, title: host.why || "Disconnected" }));
      }

      const mAdd = h("button", "icon-btn section-add", {
        innerHTML: uiIcon("plus", 12),
        title: `New Space on ${host.label}`,
      });
      mAdd.onclick = (e) => {
        e.stopPropagation();
        cbs.onNewSpace(host.id);
      };

      const mChev = h("span", "machine-chev", { innerHTML: uiIcon(isCollapsed ? "chevronRight" : "chevronDown", 11) });

      if (host.id && !host.connected) {
        const authUrl = st.machineAuthUrls[host.id];
        const mAct = document.createElement("button");
        if (authUrl) {
          mAct.className = "machine-auth-pill";
          mAct.textContent = "Auth";
          mAct.title = `Open Tailscale SSH auth link for ${host.label}`;
        } else {
          mAct.className = "icon-btn machine-reconnect";
          mAct.innerHTML = uiIcon("refresh", 11);
          mAct.title = `${host.why || "Disconnected"} — Click to reconnect / authenticate`;
        }
        const hostId = host.id;
        mAct.onclick = (e) => {
          e.stopPropagation();
          cbs.onReconnectMachine?.(hostId);
        };
        mHead.append(mLeft, mAct, mAdd, mChev);
      } else {
        mHead.append(mLeft, mAdd, mChev);
      }
      mHead.onclick = () => {
        if (collapsedMachines.has(hostKey)) collapsedMachines.delete(hostKey);
        else collapsedMachines.add(hostKey);
        render();
      };
      grp.appendChild(mHead);

      if (!isCollapsed) {
        if (hostSpaces.length === 0) {
          const empty = h("div", "machine-empty", {
            textContent: "Pin a folder…",
            onclick: () => cbs.onNewSpace(host.id),
          });
          grp.appendChild(empty);
        } else {
          for (let i = 0; i < hostSpaces.length; i++) {
            const sp = hostSpaces[i];
            const isActive = sp.id === st.activeSpaceId;
            const repo = st.spaceStatus[sp.id];

            const news = newsOf(sp);
            // The second line is always there, so a row keeps its height when an agent starts.
            const quiet = repo?.missing ? "Folder missing" : repo?.branch || sp.cwd.replace(/^\/(home|Users)\/[^/]+(?=\/|$)/, "~");
            const row = h("div", `space-row two-line${isActive ? " active" : ""}${repo?.missing ? " missing" : ""}`);
            row.dataset.spaceId = sp.id;
            row.dataset.hostKey = hostKey;
            if (sp.pinned) row.dataset.pinned = "1";
            row.title = `${repo?.missing ? "Folder missing (moved or deleted). Right-click: Edit or Remove.\n" : ""}${sp.machine ?? "local"}:${sp.cwd}${repo?.branch ? ` (${repo.branch})` : ""}\nClick: switch · Drag: reorder · Right-click: pin & menu`;
            row.innerHTML = `
              <span class="space-swatch ${news?.stage ?? ""}"></span>
              <span class="label">${escapeHtml(sp.name)}<span class="space-news${news ? "" : " quiet"}">${escapeHtml(news?.text ?? quiet)}</span></span>
              ${news && news.count > 1 ? `<span class="space-ahead" title="${news.count} agents are working, waiting or finished">${news.count}</span>` : ""}
              ${repo?.ahead ? `<span class="space-ahead" title="${repo.ahead} commit${repo.ahead === 1 ? "" : "s"} not pushed yet">↑${repo.ahead}</span>` : ""}
              ${sp.pinned ? `<span class="space-pin" title="Pinned">${uiIcon("pin", 10)}</span>` : ""}
            `;
            row.onclick = () => {
              if (Date.now() < suppressSpaceClickUntil) return;
              store.selectSpace(sp.id);
              const waiting = (agentsOfSpace.get(sp.id) ?? []).find(
                (t) => !t.offline && (t.status === "blocked" || t.status === "error"),
              );
              if (waiting) goToAgent(waiting);
            };
            row.oncontextmenu = (e) => {
              e.preventDefault();
              showSpaceMenu(e.clientX, e.clientY, sp, row);
            };
            if (hostSpaces.length > 1) {
              row.addEventListener("mousedown", (ev) => {
                if (ev.button !== 0) return;
                const startY = ev.clientY;
                let dragging = false;
                let targetId: string | null = null;
                let targetPos: "before" | "after" = "before";
                let lastMarkEl: HTMLElement | null = null;

                const clearMark = () => {
                  lastMarkEl?.classList.remove("drop-before", "drop-after");
                  lastMarkEl = null;
                };

                const onMove = (m: MouseEvent) => {
                  if (!dragging) {
                    if (Math.abs(m.clientY - startY) < 5) return;
                    dragging = true;
                    isDraggingSpace = true;
                    row.classList.add("space-dragging");
                    document.body.classList.add("is-dragging-space");
                  }
                  const siblings = [
                    ...grp.querySelectorAll<HTMLElement>(`.space-row[data-host-key="${CSS.escape(hostKey)}"]`),
                  ];
                  let bestEl: HTMLElement | null = null;
                  let bestPos: "before" | "after" = "before";
                  let bestDist = Infinity;
                  for (const sib of siblings) {
                    const r = sib.getBoundingClientRect();
                    const mid = r.top + r.height / 2;
                    const dist = Math.abs(m.clientY - mid);
                    if (dist < bestDist) {
                      bestDist = dist;
                      bestEl = sib;
                      bestPos = m.clientY < mid ? "before" : "after";
                    }
                  }
                  clearMark();
                  if (bestEl && bestEl.dataset.spaceId && bestEl.dataset.spaceId !== sp.id) {
                    targetId = bestEl.dataset.spaceId;
                    targetPos = bestPos;
                    bestEl.classList.add(bestPos === "before" ? "drop-before" : "drop-after");
                    lastMarkEl = bestEl;
                  } else {
                    targetId = null;
                  }
                };

                const finish = (commit: boolean) => {
                  window.removeEventListener("mousemove", onMove);
                  window.removeEventListener("mouseup", onUp);
                  window.removeEventListener("blur", onBlur);
                  clearMark();
                  row.classList.remove("space-dragging");
                  document.body.classList.remove("is-dragging-space");
                  if (dragging) {
                    isDraggingSpace = false;
                    suppressSpaceClickUntil = Date.now() + 120;
                    if (commit && targetId) {
                      store.moveSpace(sp.id, targetId, targetPos);
                    } else {
                      render();
                    }
                  }
                };
                const onUp = () => finish(true);
                const onBlur = () => finish(false);

                window.addEventListener("mousemove", onMove);
                window.addEventListener("mouseup", onUp);
                window.addEventListener("blur", onBlur);
              });
            }
            grp.appendChild(row);
          }
        }
      }

      spacesScroll.appendChild(grp);
    }

    if (!isDraggingSpace) {
      const archivedSpaces = st.spaces.filter((s) => s.hidden);
      if (archivedSpaces.length > 0) {
        const hGrp = h("div", "machine-group hidden-spaces-group");

        const hHead = h("div", "machine-head");
        hHead.innerHTML = `
          <span class="machine-left">
            <span class="machine-label">Archived</span>
            <span class="ag-count">${archivedSpaces.length}</span>
          </span>
          <button class="archive-clear-btn" title="Remove all archived spaces from sidebar">Clear</button>
          <span class="machine-chev">${uiIcon(hiddenSpacesCollapsed ? "chevronRight" : "chevronDown", 11)}</span>
        `;
        const clearBtn = hHead.querySelector<HTMLButtonElement>(".archive-clear-btn")!;
        clearBtn.onclick = async (e) => {
          e.stopPropagation();
          const ok = await confirmDialog({
            title: "Clear Archived Spaces",
            message: `Remove ${archivedSpaces.length} archived space${archivedSpaces.length === 1 ? "" : "s"}?`,
            detail: "Your files on disk are never touched.",
            confirmLabel: "Clear",
            danger: true,
          });
          if (!ok) return;
          const removed = store.clearArchivedSpaces();
          if (removed.length > 0) {
            showToast(`Removed ${removed.length} archived space${removed.length === 1 ? "" : "s"}`);
          }
        };
        hHead.onclick = () => {
          hiddenSpacesCollapsed = !hiddenSpacesCollapsed;
          render();
        };
        hGrp.appendChild(hHead);

        if (!hiddenSpacesCollapsed) {
          for (let i = 0; i < archivedSpaces.length; i++) {
            const sp = archivedSpaces[i];
            const age = formatArchiveAge(sp.archivedAt);
            const row = h("div", "space-row hidden-space-row", {
              title: `Archived: ${sp.machine ?? "local"}:${sp.cwd}\nClick: restore & open · Right-click: menu`,
            });
            row.innerHTML = `
              <span class="space-swatch"></span>
              <span class="label">${escapeHtml(sp.name)}</span>
              ${sp.machine ? `<span class="space-host-tag">${escapeHtml(sp.machine)}</span>` : ""}
              ${age ? `<span class="space-age-tag">${escapeHtml(age)}</span>` : ""}
            `;
            row.onclick = () => store.selectSpace(sp.id);
            row.oncontextmenu = (e) => {
              e.preventDefault();
              showSpaceMenu(e.clientX, e.clientY, sp, row);
            };
            hGrp.appendChild(row);
          }
        }
        spacesScroll.appendChild(hGrp);
      }
    }

    // 2. Per-View Agents monitor grouped into Working / Done (unread) / Idle (+ Detached hc agents)
    // 2. Footer connection summary
    const sp = store.activeSpace();
    const mach = sp.machine;
    const machRec = mach ? st.machines.find((m) => m.name === mach) : null;
    const isConnected = !mach || machRec?.state === "connected" || machRec?.state === "online";
    hostStatus.innerHTML = `
      <span class="rail-host-ic">${uiIcon(mach ? "server" : "monitor", 13)}</span>
      <span class="rail-host-label">${escapeHtml(mach ?? "This computer")}</span>
      <span class="machine-dot${isConnected ? " online" : ""}"></span>
      <span class="rail-host-chev">${uiIcon("chevronDown", 11)}</span>
    `;
  };

  settings.subscribe(() => render());

  return { el, render, isUnseen };
}
