import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { api, type DockerContainer, type HcTerminal } from "../api";
import { dockerExtension } from "../extensions/builtins/docker";
import { arrange, shortPorts } from "../extensions/builtins/docker_pane";
import { extensions } from "../extensions/sdk";
import { getPanePlugin, type PaneInstance } from "../panes/registry";
import { store } from "../store";
import { isAgentPane, paneName } from "../ui/view_label";

const box = (name: string, over: Partial<DockerContainer> = {}): DockerContainer => ({
  name, image: "alpine", state: "running", status: "Up 2 hours", ports: "", project: "", ...over,
});
const flush = () => vi.advanceTimersByTimeAsync(0);

describe("Docker extension", () => {
  let el: HTMLElement;
  let pane: PaneInstance;
  let ps: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
    ps = vi.spyOn(api, "dockerPs").mockResolvedValue([box("old", { state: "exited" }), box("web"), box("db")]);
    store.state.views = [];
    store.addSpace("atlas", "devbox", "/home/dev/atlas");
    extensions.register(dockerExtension);
    extensions.setEnabled("docker", true);
    extensions.listCommands().find((c) => c.id === "ext.docker.containers")!.run();
    const view = store.activeView()!;
    const model = Object.values(view.panes)[0];
    if (model.type !== "custom") throw new Error("no Docker pane");
    el = document.body.appendChild(document.createElement("div"));
    pane = getPanePlugin("docker")!.mount(el, { id: model.id, type: "docker", title: model.title, props: model.props }, { viewId: view.id, openPdf: () => {}, closeSelf: () => {} });
    await flush();
  });
  afterEach(() => {
    pane.dispose();
    el.remove();
    extensions.setEnabled("docker", false);
    vi.useRealTimers();
  });
  const names = () => [...el.querySelectorAll(".docker-name")].map((n) => n.textContent);
  const press = (label: string) => [...el.querySelectorAll<HTMLElement>(".chosen .docker-btn")].find((b) => b.textContent === label)!.click();

  it("its command is in Ctrl+P only while it is on, and it asks the Space's machine", () => {
    expect(ps).toHaveBeenCalledWith("devbox");
    expect(names()).toEqual(["db", "web", "old"]);
    extensions.setEnabled("docker", false);
    expect(extensions.listCommands()).toEqual([]);
  });

  it("asks nothing while it is hidden or closed", async () => {
    await vi.advanceTimersByTimeAsync(5000);
    expect(ps).toHaveBeenCalledTimes(2);
    pane.setVisible!(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ps).toHaveBeenCalledTimes(2);
    pane.setVisible!(true);
    await flush();
    expect(ps).toHaveBeenCalledTimes(3);
    pane.dispose();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ps).toHaveBeenCalledTimes(3);
  });

  it("typing a name and Enter opens a shell as a tab that keeps its program and name", async () => {
    const start = vi.spyOn(api, "hcNewTerminal").mockResolvedValue({ address: "devbox/t9" });
    const input = el.querySelector("input")!;
    input.value = "we";
    input.dispatchEvent(new Event("input"));
    expect(names()).toEqual(["web"]);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await flush();
    expect(start.mock.calls[0][0]).toMatchObject({ machine: "devbox", argv: ["docker", "exec", "-it", "web", "sh", "-c", expect.any(String)] });
    const view = store.activeView()!;
    const term = Object.values(view.panes).find((p) => p.type === "terminal")!;
    expect(view.root).toMatchObject({ kind: "leaf", paneId: term.id });
    // hc calls the program in front an agent; this one is not.
    const live = [{ address: "devbox/t9", state: "live", agent: "docker" } as HcTerminal];
    expect(isAgentPane(term, live)).toBe(false);
    expect(paneName(term, live)).toBe("web");
  });

  it("a second click on Logs finds the open tab", async () => {
    const start = vi.spyOn(api, "hcNewTerminal").mockResolvedValue({ address: "devbox/t10" });
    press("Logs");
    await flush();
    store.setHcData([{ address: "devbox/t10", state: "live" } as HcTerminal], [], true);
    press("Logs");
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    expect(Object.values(store.activeView()!.panes).filter((p) => p.type === "terminal")).toHaveLength(1);
  });

  it("asks before it stops a container that Docker then deletes", async () => {
    const act = vi.spyOn(api, "dockerAction").mockResolvedValue();
    const gone = vi.spyOn(api, "dockerGoneAfterStop").mockResolvedValue(true);
    press("Stop");
    await flush();
    expect(document.body.textContent).toContain("Docker deletes this container");
    expect(act).not.toHaveBeenCalled();
    [...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
    await flush();
    expect(act).not.toHaveBeenCalled();
    gone.mockResolvedValue(false);
    press("Stop");
    await flush();
    expect(act).toHaveBeenCalledWith("stop", "db", "devbox");
  });

  it("shortens ports and keeps a Compose project together", () => {
    expect(shortPorts("0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 9000/tcp, 127.0.0.1:53->53/udp")).toBe("8080→80 53→53/udp");
    const list = [box("solo"), box("p-db", { project: "p", state: "exited" }), box("p-web", { project: "p" }), box("q-x", { project: "q", state: "exited" })];
    expect(arrange(list, "").map((c) => c.name)).toEqual(["p-web", "p-db", "solo", "q-x"]);
  });
});
