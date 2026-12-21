import { agentShortName, machineOf, type HcTerminal } from "../api";
import { getPanePlugin } from "../panes/registry";
import { store, uid } from "../store";
import { escapeHtml } from "./html";
import { uiIcon } from "./icons";
import { cleanAgentTitle } from "./sidebar";
import { h } from "./dom";
import { openModal } from "./modal";

export interface PeekModalOpts {
  onKeep: (term: HcTerminal) => void;
  onInterrupt: (term: HcTerminal) => void;
  onKill: (term: HcTerminal) => void;
}

export function openPeekModal(term: HcTerminal, opts: PeekModalOpts) {
  const { modal, bar, closeBtn, close } = openModal("peek-modal", "", {
    onClose: () => {
      unsub();
      inst.dispose();
    },
  });
  bar.classList.add("peek-titlebar");
  closeBtn.title = "Close Peek (Esc)";

  const titleWrap = h("div", "peek-title-wrap");

  const statusPill = h("span", "ext-badge peek-status");

  const btnGroup = h("div", "set-pills");

  const keepBtn = h("button", "btn primary herdr-btn", {
    textContent: "↗ Keep as Tab",
    title: "Open in a permanent Space pane and enable crash recovery",
  });

  const intBtn = h("button", "btn herdr-btn", { textContent: "Interrupt", title: "Send Esc / Ctrl+C to interrupt" });

  const killBtn = h("button", "btn danger herdr-btn", { textContent: "Kill" });

  btnGroup.append(keepBtn, intBtn, killBtn, closeBtn);
  bar.replaceChildren(titleWrap, statusPill, btnGroup);

  const body = h("div", "peek-body");

  modal.append(body);

  const renderHeader = () => {
    const liveTerm = store.state.terminals.find((t) => t.address === term.address) ?? term;
    const provider = agentShortName(liveTerm.agent);
    const title =
      cleanAgentTitle(liveTerm.title || liveTerm.status_msg, provider) ||
      liveTerm.name ||
      liveTerm.template ||
      provider ||
      liveTerm.address;
    const st = liveTerm.status === "error" ? "blocked" : (liveTerm.status ?? "idle");
    const parentInfo = liveTerm.parent ? `from ${liveTerm.parent}` : "";
    titleWrap.innerHTML = `
      <span class="peek-ic">${uiIcon("agent", 14)}</span>
      <span class="peek-title">${escapeHtml(title)}</span>
      <span class="ext-ver">${escapeHtml(liveTerm.address)}</span>
      ${parentInfo ? `<span class="ext-badge">${escapeHtml(parentInfo)}</span>` : ""}
    `;
    statusPill.textContent = st;
  };
  renderHeader();

  const peekPaneId = `peek_${uid("p")}`;
  const plugin = getPanePlugin("terminal");
  const inst = plugin
    ? plugin.mount(
        body,
        {
          id: peekPaneId,
          type: "terminal",
          title: term.address,
          props: {
            address: term.address,
            machine: machineOf(term.address),
            cwd: term.cwd ?? undefined,
            isAgent: true,
          },
        },
        {
          viewId: "peek",
          openPdf: () => {},
          closeSelf: () => close(),
        },
      )
    : { dispose: () => {} };

  const unsub = store.subscribe(renderHeader);

  keepBtn.onclick = () => {
    close();
    opts.onKeep(term);
  };
  intBtn.onclick = () => opts.onInterrupt(term);
  killBtn.onclick = () => {
    close();
    opts.onKill(term);
  };

  window.requestAnimationFrame(() => {
    inst.resize?.();
    inst.focus?.();
  });
}
