import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import type { HcTerminal } from "../api";
import { quietExtension } from "../extensions/builtins/quiet";
import { extensions } from "../extensions/sdk";
import { store } from "../store";
import { noteViews, quietViews, QUIET_MS } from "../ui/quiet_tabs";
import { registerRailSection } from "../ui/rail_sections";
import { createSidebar } from "../ui/sidebar";

describe("the Extensions row of the sidebar", () => {
  afterEach(() => document.body.replaceChildren());

  it("lists the extensions that can be opened, with what waits there", () => {
    const onOpenSettings = vi.fn();
    const bar = createSidebar({ onOpenSettings } as unknown as Parameters<typeof createSidebar>[0]);
    document.body.append(bar.el);
    const row = [...bar.el.querySelectorAll<HTMLElement>(".rail-bottom")].find((r) => r.textContent!.startsWith("Extensions"))!;
    bar.renderExtensions();
    expect(row.hidden).toBe(true);

    // Above the sections of other extensions, such as Quotas.
    const section = document.createElement("div");
    section.append(document.createElement("div"));
    const remove = registerRailSection({ id: "x", create: () => ({ el: section, dispose: () => section.remove() }) });
    expect(row.nextElementSibling).toBe(section);
    remove();

    store.state.views = [];
    store.state.spaces = [];
    const sp = store.addSpace("atlas", null, "/home/dev/atlas");
    store.openTerminalPane({ spaceId: sp.id, title: "x", address: "t1", machine: null, cwd: "/", isAgent: false });
    store.setHcData([{ address: "t1", state: "live", agent: "zsh", status: null } as HcTerminal], [], true);
    store.addSpace("birch", null, "/home/dev/birch");
    noteViews(Date.now() - QUIET_MS - 1000);
    extensions.register(quietExtension({ isUnseen: () => false, closeView: () => {} }));
    bar.renderExtensions();
    expect(row.hidden).toBe(false);
    expect(row.textContent).toBe("Extensions1");
    row.click();
    const items = () => [...document.querySelectorAll<HTMLElement>(".ctx-menu .ctx-item")];
    expect(items().map((i) => i.textContent)).toEqual(["Quiet tabs1", "Manage Extensions…"]);
    items()[0].click();
    expect(document.querySelectorAll(".quiet-row:not(.quiet-space)")).toHaveLength(1);
    row.click();
    items()[1].click();
    expect(onOpenSettings).toHaveBeenCalledWith("extensions");

    extensions.setEnabled("quiet", false);
    bar.renderExtensions();
    expect(row.hidden).toBe(true);
    expect(quietViews()).toEqual([]);
    extensions.setEnabled("quiet", true);
  });
});
