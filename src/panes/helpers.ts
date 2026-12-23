import { agentShortName, isAgentTerminal, machineOf, type HcTerminal } from "../api";
import { store, type LayoutNode, type PaneModel, type ViewModel } from "../store";
import { h } from "../ui/dom";
import { getPanePlugin, registerPane, type PaneContext, type PaneInstance, type PluginPaneInput } from "./registry";

/**
 * The pane below an agent, with one tab for each agent that it started. hc says who started whom, so
 * the tabs follow `store.state.terminals`; only `props.parent` and `props.active` are stored.
 */
export const HELPERS_PANE = "helpers";

type HelpersPane = Extract<PaneModel, { type: "custom" }>;

export const isHelpersPane = (p: PaneModel): p is HelpersPane => p.type === "custom" && p.pluginType === HELPERS_PANE;

/** The live agents that `parent` started, and those that they started. One with a pane of its own is left out. */
export function helpersOf(parent: string, terminals: HcTerminal[], views: ViewModel[]): HcTerminal[] {
  const own = new Set(
    views.flatMap((v) => Object.values(v.panes)).flatMap((p) => (p.type === "terminal" && p.address ? [p.address] : [])),
  );
  const seen = new Set([parent]);
  const walk = (from: string): HcTerminal[] =>
    terminals.flatMap((t) => {
      if (t.parent !== from || seen.has(t.address) || own.has(t.address) || t.state !== "live" || !isAgentTerminal(t)) return [];
      seen.add(t.address);
      return [t, ...walk(t.address)];
    });
  return walk(parent);
}

/** The agents behind a pane: its own terminal, or all tabs of a helpers pane. */
export function paneAddresses(p: PaneModel, terminals: HcTerminal[], views: ViewModel[]): string[] {
  if (p.type === "terminal") return p.address ? [p.address] : [];
  return isHelpersPane(p) ? helpersOf(String(p.props.parent), terminals, views).map((t) => t.address) : [];
}

/** Folding works only where panes are stacked, and not in a zoomed pane. */
function isFolded(view: ViewModel, p: HelpersPane): boolean {
  const stacked = (n: LayoutNode | null): boolean =>
    n?.kind === "split" &&
    ((n.dir === "col" && [n.a, n.b].some((c) => c.kind === "leaf" && c.paneId === p.id)) || stacked(n.a) || stacked(n.b));
  return Boolean(p.folded) && view.zoomedPaneId !== p.id && stacked(view.root);
}

/** The tab in front: the chosen one, else the first. */
export function activeHelper(p: HelpersPane, helpers: HcTerminal[]): HcTerminal | undefined {
  return helpers.find((t) => t.address === p.props.active) ?? helpers[0];
}

export function registerHelpersPane() {
  registerPane({
    type: HELPERS_PANE,
    label: "Agents",
    mount(container: HTMLElement, pane: PluginPaneInput, ctx: PaneContext): PaneInstance {
      const tabs = h("div", "helper-tabs");
      (ctx.titleBar ?? container).append(tabs);
      const mounted = new Map<string, { slot: HTMLElement; inst: PaneInstance }>();
      let visible = true;
      let active = "";
      let wasOpen = false;
      let lastSig = "";

      const mountTerminal = (t: HcTerminal) => {
        const slot = h("div", "doc-slot");
        container.append(slot);
        const cwd = () => {
          const now = store.state.terminals.find((x) => x.address === t.address) ?? t;
          return now.foreground?.cwd || now.cwd || null;
        };
        const inst = getPanePlugin("terminal")!.mount(
          slot,
          {
            id: `${pane.id}_${t.address.replace(/[^A-Za-z0-9]/g, "_")}`,
            type: "terminal",
            title: t.name || t.address,
            props: { address: t.address, machine: machineOf(t.address), cwd: t.cwd ?? null, isAgent: true, agent: agentShortName(t.agent) },
          },
          { ...ctx, getCwd: cwd, closeSelf: () => {}, restartSelf: undefined },
        );
        const rec = { slot, inst };
        mounted.set(t.address, rec);
        return rec;
      };

      const sync = () => {
        const view = store.state.views.find((v) => v.id === ctx.viewId);
        const p = view?.panes[pane.id];
        if (!view || !p || !isHelpersPane(p)) return;
        const open = visible && !isFolded(view, p);
        const helpers = helpersOf(String(p.props.parent), store.state.terminals, store.state.views);
        const front = activeHelper(p, helpers);

        const rows = helpers.map((t) => ({
          address: t.address,
          name: t.name || t.address,
          stage: t.status === "error" ? "blocked" : (t.status ?? "idle"),
          title: [t.title, agentShortName(t.agent), t.address, t.status].filter(Boolean).join(" · "),
        }));
        // Only when they change: a rebuild between mouse press and release loses the click.
        const sig = JSON.stringify([front?.address, rows]);
        if (sig !== lastSig) {
          lastSig = sig;
          tabs.replaceChildren(
            ...rows.map((r) => {
              const tab = h("button", `helper-tab${r.address === front?.address ? " active" : ""}`, { type: "button", title: r.title });
              tab.append(h("span", `helper-dot ${r.stage}`), h("span", "helper-name", { textContent: r.name }));
              tab.onclick = (e) => {
                e.stopPropagation();
                store.selectHelper(ctx.viewId, pane.id, r.address);
              };
              return tab;
            }),
          );
        }

        for (const [address, rec] of mounted) {
          if (helpers.some((t) => t.address === address)) continue;
          mounted.delete(address);
          rec.inst.dispose();
          rec.slot.remove();
        }
        // A terminal is connected when its tab is first in front of the user.
        const rec = front && (mounted.get(front.address) ?? (open ? mountTerminal(front) : undefined));
        for (const m of mounted.values()) {
          m.slot.classList.toggle("active", m === rec);
          m.inst.setVisible?.(open && m === rec);
        }
        const changed = active !== (front?.address ?? "");
        const opened = open && !wasOpen;
        const first = active === "";
        active = front?.address ?? "";
        wasOpen = open;
        if (rec && open && (changed || opened)) {
          rec.inst.resize?.();
          if (!first && store.activeView()?.activePaneId === pane.id) rec.inst.focus?.();
        }
      };

      sync();
      const unsub = store.subscribe(sync);
      return {
        focus: () => mounted.get(active)?.inst.focus?.(),
        resize: () => mounted.get(active)?.inst.resize?.(),
        setVisible: (v) => {
          if (v === visible) return;
          visible = v;
          sync();
        },
        dispose: () => {
          unsub();
          for (const { inst, slot } of mounted.values()) {
            inst.dispose();
            slot.remove();
          }
          mounted.clear();
          tabs.remove();
        },
      };
    },
  });
}
