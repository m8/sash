import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({})),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

import { api } from "../api";
import { store } from "../store";
import { escapeHtml } from "../ui/html";
import { toggleQuickOpen } from "../ui/quick_open";
import { createSidebar } from "../ui/sidebar";
import { openSpaceModal } from "../ui/space_modal";

describe("XSS & HTML sanitization hardening", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("escapeHtml neutralizes HTML tags, quotes, and ampersands", () => {
    const payload = `<img src=x onerror="alert('xss')">&<b>hi</b>`;
    const out = escapeHtml(payload);
    expect(out).toBe("&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;&lt;b&gt;hi&lt;/b&gt;");
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<b");
  });

  it("sidebar escapes malicious space names, colors, machine names, and agent titles", () => {
    const xss = `<img src=x onerror="window.__pwn=1">`;
    const sp = store.state.spaces[0];
    const origName = sp.name;
    const origColor = sp.color;
    sp.name = xss;
    sp.color = `#fff" onmouseover="window.__pwn=1`;

    store.setHcData(
      [
        {
          address: `dev/${xss}`,
          name: xss,
          state: "live",
          cwd: `/tmp/${xss}`,
          agent: "claude",
          status: "working",
          turn: 1,
        },
      ],
      [{ name: xss, state: "connected" }],
    );

    const sidebar = createSidebar({
      onNewSpace: vi.fn(),
      onEditSpace: vi.fn(),
      onRemoveSpace: vi.fn(),
      onPinSessionSpace: vi.fn(),
      onNewTerminal: vi.fn(),
      onNewAgent: vi.fn(),
      onOpenAgent: vi.fn(),
      onKillSession: vi.fn(),
      onInterruptAgent: vi.fn(),
      onOpenSettings: vi.fn(),
    });
    document.body.appendChild(sidebar.el);
    sidebar.render();

    expect(sidebar.el.querySelectorAll("img").length).toBe(0);
    expect(sidebar.el.querySelectorAll("script").length).toBe(0);
    expect(sidebar.el.innerHTML).not.toContain('onmouseover="window.__pwn');
    expect(sidebar.el.textContent).toContain(xss);

    // Per-View Agents grouping: attach 2 agents to the same view -> renders 1 robot row for that view
    const view = store.viewsInSpace(sp.id)[0];
    store.openTerminalPane({
      spaceId: sp.id,
      title: "Agent 1",
      address: "dev/ag1",
      machine: "dev",
      cwd: "/tmp/p",
      isAgent: true,
      agent: "agy",
    });
    store.openTerminalPane({
      spaceId: sp.id,
      title: "Agent 2",
      address: "dev/ag2",
      machine: "dev",
      cwd: "/tmp/p",
      isAgent: true,
      agent: "claude",
    });
    store.setHcData(
      [
        { address: "dev/ag1", name: "a1", state: "live", cwd: "/tmp/p", agent: "agy", status: "working", turn: 1 },
        { address: "dev/ag2", name: "a2", state: "live", cwd: "/tmp/p", agent: "claude", status: "done", turn: 1 },
      ],
      [{ name: "dev", state: "connected" }],
    );
    sidebar.render();
    const agentRows = sidebar.el.querySelectorAll(".rail-agents-list .agent-row");
    expect(agentRows.length).toBe(1);
    expect(agentRows[0].querySelector(".agent-dot.working")).not.toBeNull(); // state dot, no robot icon
    expect(sidebar.el.querySelector(".agent-group-head")).toBeNull(); // no Working/Finished/Idle headers
    expect(agentRows[0].querySelector(".agent-count-pill")?.textContent).toBe("1/2");

    // Clean up test panes & restore baseline space state
    for (const pid of Object.keys(view.panes)) store.closePane(view.id, pid);
    sp.name = origName;
    sp.color = origColor;
    store.setHcData([], []);
  });

  it("Quick Open escapes malicious filenames returned by findFiles", async () => {
    const xssPath = `dir/<img src=x onerror=alert(1)>.ts`;
    const findSpy = vi.spyOn(api, "findFiles").mockResolvedValue([xssPath]);
    toggleQuickOpen("", {
      homeDir: "/tmp",
      onOpenFile: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenShortcutsHelp: vi.fn(),
      onNewSpace: vi.fn(),
      onEditSpace: vi.fn(),
      onNewView: vi.fn(),
      onCloseView: vi.fn(),
      onUndoClose: vi.fn(),
      onClosePane: vi.fn(),
      onSplitPane: vi.fn(),
      onLaunchAgent: vi.fn(),
      onRefreshHc: vi.fn(),
      onSyncHerdr: vi.fn(),
      onOpenAgent: vi.fn(),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelectorAll("img, script").length).toBe(0);
    expect(document.body.textContent).toContain("<img src=x onerror=alert(1)>.ts");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    findSpy.mockRestore();
  });

  it("space modal escapes malicious filenames returned by listDir", async () => {
    const xssFile = `<img src=x onerror=alert(1)>.pdf`;
    const xssDir = `<script>alert(1)</script>/`;
    const listSpy = vi.spyOn(api, "listDir").mockResolvedValue([xssFile, xssDir]);

    openSpaceModal({
      homeDir: "/tmp",
      onSubmit: vi.fn(),
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(document.querySelectorAll("img, script").length).toBe(0);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    listSpy.mockRestore();
  });
});
