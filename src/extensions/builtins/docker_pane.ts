import type { DockerContainer } from "../../api";
import type { PaneContext, PaneInstance, PluginPaneInput } from "../../panes/registry";
import { confirmDialog } from "../../ui/dialogs";
import { h } from "../../ui/dom";
import { errorText } from "../../ui/error_text";
import type { ExtensionContext } from "../sdk";

const REFRESH_MS = 5000;
type Action = "start" | "stop" | "restart";
const DOING: Record<Action, string> = { start: "Starting…", stop: "Stopping…", restart: "Restarting…" };

/** bash where the image has it, else sh. */
const SHELL = "command -v bash >/dev/null && exec bash; exec sh";

/** "0.0.0.0:8080->80/tcp, [::]:8080->80/tcp" as "8080→80". A port that is not published is left out. */
export function shortPorts(ports: string): string {
  const pairs = ports.split(", ").flatMap((p) => {
    const m = /:([\d-]+)->([\d-]+)\/(\w+)$/.exec(p);
    return m ? [`${m[1]}→${m[2]}${m[3] === "tcp" ? "" : `/${m[3]}`}`] : [];
  });
  return [...new Set(pairs)].join(" ");
}

const isUp = (c: DockerContainer) => c.state === "running";

/** The matches: those of one Compose project together, projects with a running container first. */
export function arrange(list: DockerContainer[], query: string): DockerContainer[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const live = new Set(list.filter(isUp).map((c) => c.project));
  const rank = (c: DockerContainer) => (c.project ? (live.has(c.project) ? 0 : 2) : isUp(c) ? 1 : 3);
  return list
    .filter((c) => words.every((w) => `${c.name} ${c.image} ${c.project}`.toLowerCase().includes(w)))
    .sort(
      (a, b) =>
        rank(a) - rank(b) || a.project.localeCompare(b.project) || Number(isUp(b)) - Number(isUp(a)) || a.name.localeCompare(b.name),
    );
}

export function createDockerPane(el: HTMLElement, pane: PluginPaneInput, ctx: PaneContext, ext: ExtensionContext): PaneInstance {
  const machine = (pane.props.machine as string | null | undefined) ?? null;
  const filter = h("input", "docker-filter", { type: "text", placeholder: "Filter · Enter opens a shell", spellcheck: false });
  const rows = h("div", "docker-rows");
  const root = h("div", "docker-pane");
  root.append(filter, rows);
  el.append(root);

  let list: DockerContainer[] | null = null;
  let error = "";
  let chosen = "";
  const doing = new Map<string, Action>();
  let visible = true;
  let disposed = false;
  let asking = false;
  let askAgain = false;
  let timer = 0;
  let lastSig = "";

  const open = (c: DockerContainer, view: boolean) =>
    void ext.openTerminal({
      title: view ? `${c.name} logs` : c.name,
      argv: view ? ["docker", "logs", "--follow", "--tail", "1000", c.name] : ["docker", "exec", "-it", c.name, "sh", "-c", SHELL],
      machine,
      view,
      viewId: ctx.viewId,
      paneId: pane.id,
    });

  const act = async (c: DockerContainer, action: Action) => {
    if (doing.has(c.name)) return;
    doing.set(c.name, action);
    draw();
    try {
      const gone = action === "stop" && (await ext.api.dockerGoneAfterStop(c.name, machine));
      const go =
        !gone ||
        (await confirmDialog({
          title: `Stop "${c.name}"`,
          message: "Docker deletes this container when it stops.",
          detail: "It was started with --rm. Files that are only inside the container are lost.",
          confirmLabel: "Stop and Delete",
          danger: true,
        }));
      if (go) await ext.api.dockerAction(action, c.name, machine);
    } catch (err) {
      ext.toast(`Could not ${action} ${c.name}: ${errorText(err)}`, "error");
    }
    doing.delete(c.name);
    if (disposed) return;
    draw();
    void refresh();
  };

  const rowOf = (c: DockerContainer) => {
    const row = h("div", "docker-row");
    row.classList.toggle("chosen", c.name === chosen);
    const now = doing.get(c.name);
    const button = (label: string, run: () => void) => {
      const b = h("button", "docker-btn", { textContent: label });
      b.onclick = (e) => {
        e.stopPropagation();
        run();
      };
      return b;
    };
    const buttons = h("span", "docker-actions");
    if (isUp(c)) buttons.append(button("Shell", () => open(c, false)));
    buttons.append(button("Logs", () => open(c, true)));
    if (isUp(c)) buttons.append(button("Restart", () => void act(c, "restart")), button("Stop", () => void act(c, "stop")));
    else if (c.state !== "paused") buttons.append(button("Start", () => void act(c, "start")));
    const ports = shortPorts(c.ports);
    row.title = [c.image, c.ports].filter(Boolean).join("\n");
    row.append(
      h("span", `docker-dot ${isUp(c) ? "up" : ""}`),
      h("span", "docker-name", { textContent: c.name }),
      h("span", "docker-meta", { textContent: [ports, now ? DOING[now] : c.status].filter(Boolean).join(" · ") }),
    );
    if (!now) row.append(buttons);
    row.onclick = () => {
      chosen = c.name;
      draw();
    };
    row.ondblclick = () => isUp(c) && open(c, false);
    return row;
  };

  const shown = () => arrange(list ?? [], filter.value);

  function draw() {
    const cs = shown();
    if (!cs.some((c) => c.name === chosen)) chosen = (cs.find(isUp) ?? cs[0])?.name ?? "";
    // Only when something changed: a rebuild between mouse press and release loses the click.
    const sig = JSON.stringify([cs, chosen, error, [...doing], list === null, filter.value !== ""]);
    if (sig === lastSig) return;
    lastSig = sig;
    const top = rows.scrollTop;
    const out: HTMLElement[] = [];
    if (error) out.push(h("div", "docker-note", { textContent: error }));
    else if (list === null) out.push(h("div", "docker-note", { textContent: "Loading containers…" }));
    else if (cs.length === 0) out.push(h("div", "docker-note", { textContent: list.length ? "No container matches." : "No containers here." }));
    let group = "";
    for (const c of error ? [] : cs) {
      if (c.project !== group && (c.project || group)) out.push(h("div", "docker-group", { textContent: c.project || "Other containers" }));
      group = c.project;
      out.push(rowOf(c));
    }
    rows.replaceChildren(...out);
    rows.scrollTop = top;
  }

  async function refresh() {
    window.clearTimeout(timer);
    if (disposed || !visible) return;
    if (asking) {
      askAgain = true;
      return;
    }
    asking = true;
    try {
      list = await ext.api.dockerPs(machine);
      error = "";
    } catch (err) {
      const text = errorText(err);
      error = /no such file|not found/i.test(text) && !/docker\.sock/.test(text) ? "Docker is not installed here." : text;
    }
    asking = false;
    if (disposed) return;
    draw();
    if (askAgain) {
      askAgain = false;
      void refresh();
    } else if (visible) timer = window.setTimeout(() => void refresh(), REFRESH_MS);
  }

  filter.oninput = () => {
    chosen = "";
    draw();
  };
  filter.onkeydown = (e) => {
    const cs = shown();
    const at = cs.findIndex((c) => c.name === chosen);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      chosen = cs[Math.max(0, Math.min(cs.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]?.name ?? "";
      draw();
      rows.querySelector(".chosen")?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Enter" && !e.isComposing && cs[at]) {
      e.preventDefault();
      if (isUp(cs[at])) open(cs[at], false);
      else ext.toast(`${cs[at].name} is not running`);
    } else if (e.key === "Escape" && filter.value) {
      e.preventDefault();
      filter.value = "";
      draw();
    }
  };

  draw();
  void refresh();
  return {
    focus: () => filter.focus({ preventScroll: true }),
    setVisible: (v) => {
      if (v === visible) return;
      visible = v;
      if (v) void refresh();
      else window.clearTimeout(timer);
    },
    dispose: () => {
      disposed = true;
      window.clearTimeout(timer);
      root.remove();
    },
  };
}
