// New Space / Edit Space dialog: pick a machine, walk to a folder, open it.
// One row with the machine and the path (type to filter or jump), one list (click enters, double-click
// opens), and one button that names the folder it will open. Recent folders show until the user browses.
import { api, basename, machineOf } from "../api";
import { sandboxName } from "../sandbox";
import { store, type SpaceModel } from "../store";
import { escapeHtml } from "./html";
import { fileTypeIcon, uiIcon } from "./icons";
import { showToast } from "./dialogs";
import { h } from "./dom";
import { createMenu } from "./menu";
import { openModal } from "./modal";

export interface SpaceModalOpts {
  homeDir: string;
  defaultMachine?: string | null;
  editSpace?: SpaceModel;
  onSubmit: (name: string, machine: string | null, cwd: string, inNewSandbox?: boolean) => void;
}

const MAX_RECENT = 4;
/** Folders made by the "Temporary folder" button. They stay out of the recent list. */
const TEMP_FOLDER = /\/tmp-[A-Za-z0-9]{6}$/;

const normPath = (p: string) => p.trim().replace(/\/+$/, "") || "/";
const joinPath = (dir: string, name: string) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";

export function openSpaceModal(opts: SpaceModalOpts) {
  const edit = opts.editSpace;
  let closed = false;
  // Not in the capture phase: Escape in the "New folder" field closes only that field.
  const { modal, close } = openModal("space-modal", edit ? `Edit Space · ${edit.name}` : "New Space", {
    onClose: () => {
      closed = true;
      closeHostMenu();
    },
    capture: false,
  });

  const hostBtn = h("button", "space-host");

  const form = h("div", "space-form");
  // Only Edit has a name field; a new Space takes its folder's name.
  const nameInput = h("input", "", { type: "text", placeholder: "Space name", value: edit?.name ?? "" });
  const pathInput = h("input", "", { type: "text", placeholder: "/path/to/folder", spellcheck: false });
  const recentRow = h("div", "space-recent");
  const where = h("div", "space-where");
  where.append(hostBtn, pathInput);
  if (edit) form.append(nameInput);
  form.append(where);

  const list = h("div", "modal-list");
  const scroll = h("div", "space-scroll");

  const foot = h("div", "modal-foot");
  const footMsg = h("span", "space-foot-msg");
  const openBtn = h("button", "btn primary");
  const tempBtn = h("button", "list-item space-temp", {
    innerHTML: `<span class="tree-icon">${uiIcon("timer", 14)}</span><span class="label">Temporary folder</span>`,
    title: "Make a new empty folder in the machine's temporary directory and open it. The system may delete it, for example at a restart.",
  });

  // Only for a folder on this computer, and only when bwrap works.
  const sandboxInput = h("input", "", { type: "checkbox" });
  const sandboxRow = h("label", "space-sandbox", { hidden: true });
  sandboxRow.append(
    sandboxInput,
    h("span", "space-sandbox-label", { textContent: "Only this folder" }),
    h("span", "space-sandbox-note", { textContent: "Agents cannot change the system or your other projects. Their own logins and history are shared." }),
  );
  foot.append(sandboxRow, openBtn);
  let canSandbox = false;
  const showSandboxRow = () => {
    sandboxRow.hidden = !canSandbox || machine !== null;
  };

  scroll.append(recentRow, list);
  if (!edit) scroll.append(tempBtn);
  modal.append(form, scroll, footMsg, foot);

  let machine: string | null = edit ? edit.machine : (opts.defaultMachine ?? null);
  let dir = "/"; // folder whose subfolders the list shows
  let subdirs: string[] = [];
  let creating = false; // "+ New folder" row is an input
  let loadGen = 0;
  let recentGen = 0;

  const startDirFor = (m: string | null) => {
    // Beside the current project: a new Space is rarely one of its own subfolders.
    const here = store.activeSpace();
    if (here && here.machine === m && here.cwd.startsWith("/") && here.cwd !== "/" && here.cwd !== opts.homeDir) return parentOf(normPath(here.cwd));
    const live = store.state.terminals.find((t) => t.state === "live" && machineOf(t.address) === m && t.cwd);
    return live?.cwd || (m ? "~" : opts.homeDir);
  };

  let startPath = normPath(edit ? edit.cwd : startDirFor(machine));

  /** The folder the button will open: the typed path. */
  const target = () => normPath(pathInput.value);

  const updateButton = () => {
    const name = basename(target()) || target();
    openBtn.textContent = edit ? `Save · ${name}` : `Open ${name}`;
  };

  const finish = (path: string) => {
    const norm = normPath(path);
    const typed = edit ? nameInput.value.trim() : "";
    const name = (edit && typed === edit.name ? store.nameInFolder(edit, norm) : typed) || basename(norm) || "space";
    if (!edit && machine === null && canSandbox && sandboxInput.checked) {
      void openInSandbox(name, norm);
      return;
    }
    close();
    opts.onSubmit(name, machine, norm);
  };

  // Closing the dialog does not stop this. The Space still appears, so no sandbox is left without one.
  let starting = false;
  const openInSandbox = async (name: string, path: string) => {
    if (starting) return;
    starting = true;
    openBtn.disabled = tempBtn.disabled = true;
    clearError();
    footMsg.textContent = "Starting the sandbox…";
    try {
      const box = await api.sandboxCreate(path);
      close();
      opts.onSubmit(name, box.machine, box.folder, true);
    } catch (err) {
      if (closed) showToast(`Could not start the sandbox: ${String(err)}`, "error");
      else showError(String(err));
    } finally {
      starting = false;
      openBtn.disabled = tempBtn.disabled = false;
    }
  };

  const showError = (text: string) => {
    footMsg.textContent = text;
    footMsg.classList.add("error");
  };
  const clearError = () => {
    footMsg.textContent = "";
    footMsg.classList.remove("error");
  };

  // A Space must point at a folder that exists. If the typed one does not, offer to create it.
  let submitGen = 0;
  const submit = async (path: string) => {
    const norm = normPath(path);
    const my = ++submitGen;
    let full = norm;
    try {
      await api.listDir(norm, machine);
      full = await api.fullFolder(norm, machine);
    } catch (err) {
      if (closed || my !== submitGen) return;
      if (folderMissing(String(err))) showCreatePrompt(norm);
      else showError(String(err));
      return;
    }
    if (!closed && my === submitGen) finish(full);
  };

  const showCreatePrompt = (norm: string) => {
    footMsg.innerHTML = "";
    footMsg.classList.remove("error");
    const txt = h("span", "", { textContent: `${norm} does not exist. ` });
    const yes = h("button", "btn", { textContent: "Create folder" });
    yes.onclick = async () => {
      try {
        await api.fsMkdir(norm, machine);
      } catch (err) {
        if (!closed) showError(`Could not create ${norm}: ${String(err)}`);
        return;
      }
      if (!closed) void submit(norm);
    };
    footMsg.append(txt, yes);
  };

  /** Recent and temporary folders belong to the first view; while browsing they are in the way. */
  const showStart = () => {
    const atStart = normPath(pathInput.value) === startPath;
    recentRow.hidden = tempBtn.hidden = !atStart;
  };

  // --- folder list ---------------------------------------------------------------------------
  const filterText = () => {
    const v = pathInput.value.trim();
    // Typing after the shown folder ("<dir>/pru") filters its subfolders.
    const prefix = dir === "/" ? "/" : `${dir}/`;
    return v.startsWith(prefix) ? v.slice(prefix.length).toLowerCase() : "";
  };

  const shownDirs = () => {
    const f = filterText();
    return subdirs.filter((x) => !f || x.toLowerCase().includes(f));
  };
  /** The part of a name was typed and one folder fits: go into it. False when it is not that clear. */
  const completeName = (): boolean => {
    const fits = shownDirs();
    const typed = filterText();
    if (!typed || fits.length !== 1 || fits[0].toLowerCase() === typed) return false;
    void loadDir(joinPath(dir, fits[0]));
    return true;
  };

  const renderList = () => {
    list.innerHTML = "";
    const row = (icon: string, label: string, meta = "") => {
      const el = h("div", "list-item", {
        innerHTML: `<span class="tree-icon">${icon}</span><span class="label">${escapeHtml(label)}</span>${meta ? `<span class="meta">${escapeHtml(meta)}</span>` : ""}`,
      });
      list.appendChild(el);
      return el;
    };
    if (dir !== "/") row(uiIcon("folderUp", 15), "..").onclick = () => void loadDir(parentOf(dir));
    for (const d of shownDirs()) {
      const full = joinPath(dir, d);
      const el = row(fileTypeIcon(d, true, false), d);
      el.onclick = () => void loadDir(full);
      el.ondblclick = () => void submit(full);
    }
    if (edit) return;
    if (creating) {
      const el = h("div", "list-item", {
        innerHTML: `<span class="tree-icon">${fileTypeIcon("folder", true, false)}</span>`,
      });
      const input = h("input", "tree-inline-input", { placeholder: "folder name, Enter to create" });
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          creating = false;
          renderList();
        } else if (e.key === "Enter") {
          e.preventDefault();
          void createFolder(input.value.trim());
        }
      };
      el.appendChild(input);
      list.appendChild(el);
      input.focus();
    } else {
      const el = row(uiIcon("plus", 13), "New folder");
      el.classList.add("space-new-folder");
      el.onclick = () => {
        creating = true;
        renderList();
      };
    }
  };

  // "+ New folder": create <dir>/<name> and enter it; the button then offers to open it.
  const createFolder = async (name: string) => {
    if (!isPlainFolderName(name)) {
      showError("A folder name has letters, digits, '.', '_' or '-', and no '/'.");
      return;
    }
    const full = joinPath(dir, name);
    try {
      await api.fsMkdir(full, machine);
    } catch (err) {
      if (!closed) showError(`Could not create ${full}: ${String(err)}`);
      return;
    }
    if (closed) return;
    creating = false;
    await loadDir(full);
  };

  /** `typed`: the user is still writing the path, so the field is left alone. */
  const loadDir = async (path: string, typed = false) => {
    const my = ++loadGen;
    const reqMachine = machine;
    const norm = normPath(path);
    clearError();
    try {
      const entries = await api.listDir(norm, reqMachine);
      if (closed || my !== loadGen) return;
      dir = norm;
      subdirs = entries
        .filter((e) => e.endsWith("/") && !e.startsWith("."))
        .map((e) => e.slice(0, -1))
        .sort((a, b) => a.localeCompare(b));
      if (!typed) pathInput.value = norm;
      updateButton();
      renderList();
      showStart();
    } catch (err) {
      if (closed || my !== loadGen) return;
      if (folderMissing(String(err))) showCreatePrompt(norm);
      else showError(String(err));
    }
  };

  // --- recent folders of the selected machine: existing only, not already a Space ---------------
  const renderRecent = async () => {
    recentRow.innerHTML = "";
    if (edit) return;
    const my = ++recentGen;
    const on = machine;
    const taken = new Set(store.state.spaces.filter((s) => s.machine === on).map((s) => normPath(s.cwd)));
    const home = normPath(opts.homeDir);
    const candidates = new Set<string>();
    const add = (cwd: string) => {
      const n = normPath(cwd);
      if (n === "/" || n === "~" || n === home || n.includes("/.") || TEMP_FOLDER.test(n) || taken.has(n)) return;
      candidates.add(n);
    };
    for (const h of store.getSpaceHistory()) if (h.machine === on) add(h.cwd);
    const frequent = await api.frequentDirs(on).catch(() => [] as string[]);
    if (Array.isArray(frequent)) frequent.forEach(add);
    // Drop folders that no longer exist (checked in parallel, a few more than shown).
    const checked = await Promise.all(
      [...candidates].slice(0, MAX_RECENT * 2).map((c) => api.listDir(c, on).then(() => c, () => null)),
    );
    if (closed || my !== recentGen) return;
    const shown = checked.filter((c) => c !== null).slice(0, MAX_RECENT);
    if (shown.length === 0) return;
    const lbl = h("div", "space-recent-label", { textContent: "Recent" });
    recentRow.appendChild(lbl);
    for (const c of shown) {
      // Same look as a folder row: name on the left, where it is on the right.
      const link = h("div", "list-item space-recent-item");
      const where = shortPath(c, opts.homeDir);
      link.innerHTML = `<span class="tree-icon">${fileTypeIcon(basename(c), true, false)}</span><span class="label">${escapeHtml(basename(c))}</span><span class="meta">${escapeHtml(where)}</span>`;
      link.title = `${c}\nClick: open as Space`;
      link.onclick = () => void submit(c);
      recentRow.appendChild(link);
    }
    recentRow.appendChild(h("div", "space-recent-label space-folders-label", { textContent: "Folders" }));
  };

  // --- machines --------------------------------------------------------------------------------
  const hosts: Array<{ id: string | null; label: string }> = [
    { id: null, label: "This computer" },
    // A sandbox shows one folder, which is already its Space.
    ...store.state.machines.filter((m) => !sandboxName(m) || m.name === machine).map((m) => ({ id: m.name, label: m.name })),
  ];
  let hostMenu: HTMLElement | null = null;
  function closeHostMenu() {
    hostMenu?.remove();
    hostMenu = null;
    window.removeEventListener("pointerdown", onOutside, true);
  }
  function onOutside(e: Event) {
    if (!hostMenu?.contains(e.target as Node) && !hostBtn.contains(e.target as Node)) closeHostMenu();
  }
  const renderHosts = () => {
    showSandboxRow();
    hostBtn.hidden = hosts.length < 2 && machine === null;
    const label = hosts.find((x) => x.id === machine)?.label ?? machine ?? "";
    hostBtn.innerHTML = `${uiIcon(machine ? "server" : "monitor", 13)}<span>${escapeHtml(label)}</span>${uiIcon("chevronDown", 11)}`;
  };
  const selectHost = (id: string | null) => {
    if (machine === id) return;
    machine = id;
    creating = false;
    renderHosts();
    startPath = normPath(startDirFor(id));
    void loadDir(startPath);
    void renderRecent();
  };
  hostBtn.onclick = () => {
    if (hostMenu) return closeHostMenu();
    const r = hostBtn.getBoundingClientRect();
    const { el, item } = createMenu(closeHostMenu, { left: r.left, top: r.bottom + 4 }, "over-modal space-host-menu");
    for (const x of hosts) {
      item(
        {
          innerHTML: `${uiIcon(x.id ? "server" : "monitor", 13)}<span>${escapeHtml(x.label)}</span>${x.id === machine ? uiIcon("check", 12) : ""}`,
        },
        () => selectHost(x.id),
      );
    }
    hostMenu = el;
    document.body.append(el);
    window.addEventListener("pointerdown", onOutside, true);
  };

  // --- keys ---
  pathInput.addEventListener("input", () => {
    clearError();
    updateButton();
    // Typing a new parent folder ("…/research/") jumps there; anything else filters.
    const v = pathInput.value.trim();
    if (v.endsWith("/") && normPath(v) !== dir) void loadDir(v, true);
    else renderList();
    showStart();
  });
  pathInput.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.shiftKey && completeName()) return e.preventDefault();
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!completeName()) void submit(pathInput.value);
  });
  nameInput.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    void submit(pathInput.value);
  });
  openBtn.onclick = () => void submit(pathInput.value);
  tempBtn.onclick = async () => {
    const on = machine;
    tempBtn.disabled = true;
    try {
      const path = await api.fsMktemp(on);
      if (closed) return;
      machine = on; // the folder exists there, whatever was selected meanwhile
      finish(path);
    } catch (err) {
      if (!closed) showError(`Could not make a temporary folder: ${String(err)}`);
    } finally {
      tempBtn.disabled = false;
    }
  };

  const start = startPath;
  pathInput.value = start;
  updateButton();
  renderHosts();
  if (!edit) {
    void api.sandboxAvailable().then(
      (ok) => {
        canSandbox = ok === true;
        showSandboxRow();
      },
      () => {},
    );
  }
  void renderRecent();
  void loadDir(start);
  (edit ? nameInput : pathInput).focus();
}

/** "/home/u/research/x" -> "~/research" (the parent folder, home shortened). */
function shortPath(path: string, homeDir: string): string {
  const parent = path.slice(0, path.lastIndexOf("/")) || "/";
  const home = homeDir.replace(/\/+$/, "");
  const userHome = /^\/home\/[^/]+/.exec(parent)?.[0];
  if (home && (parent === home || parent.startsWith(`${home}/`))) return `~${parent.slice(home.length)}`;
  if (userHome) return `~${parent.slice(userHome.length)}`;
  return parent;
}

/** True when a listing error means the folder is not there (not a connection problem). */
export function folderMissing(err: string): boolean {
  return /No such file or directory|Not a directory|os error 2\b/i.test(err);
}

/** A single folder name for "New folder": no path separators, no "." or "..". */
export function isPlainFolderName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name) && name !== "." && name !== "..";
}
