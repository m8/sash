import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { api } from "../api";
import { sandboxName, sandboxRemovedWith } from "../sandbox";
import { store } from "../store";
import { openSpaceModal } from "../ui/space_modal";

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const box = { name: "box-atlas", state: "connected", target: "/usr/bin/sash --sandbox box-atlas sh -c" };
const devbox = { name: "devbox", state: "connected", target: "dev@devbox" };

describe("sandbox", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    store.state.machines = [box, devbox];
    vi.spyOn(api, "listDir").mockResolvedValue([]);
    vi.spyOn(api, "frequentDirs").mockResolvedValue([]);
  });
  afterEach(() => {
    store.state.machines = [];
    vi.restoreAllMocks();
  });

  const row = () => document.querySelector<HTMLElement>(".space-sandbox")!;
  const check = () => row().querySelector("input")!;
  const openBtn = () => document.querySelector<HTMLButtonElement>(".modal-foot .btn.primary")!;

  it("knows its own sandboxes only", () => {
    expect(sandboxName(box)).toBe("box-atlas");
    expect(sandboxName(devbox)).toBeNull();
    expect(sandboxName({ target: "docker exec -i box-x sh -c" })).toBeNull();
  });

  it("deletes the sandbox only with the last Space on it", () => {
    const before = store.state.spaces;
    const sp = { id: "a", name: "a", machine: "box-atlas", cwd: "/a" };
    store.state.spaces = [sp, { ...sp, id: "b" }];
    expect(sandboxRemovedWith(sp)).toBeNull();
    store.state.spaces = [sp, { ...sp, id: "b", machine: null }];
    expect(sandboxRemovedWith(sp)).toBe("box-atlas");
    expect(sandboxRemovedWith({ id: "c", machine: "devbox" })).toBeNull();
    store.state.spaces = before;
  });

  it("offers the switch only when bwrap works and only for this computer", async () => {
    vi.spyOn(api, "sandboxAvailable").mockResolvedValueOnce(false).mockResolvedValue(true);
    openSpaceModal({ homeDir: "/home/test", onSubmit: vi.fn() });
    await flush();
    expect(row().hidden).toBe(true);
    document.body.innerHTML = "";
    openSpaceModal({ homeDir: "/home/test", onSubmit: vi.fn() });
    await flush();
    expect(row().hidden).toBe(false);
    document.querySelector<HTMLElement>(".space-host")!.click();
    const items = [...document.querySelectorAll<HTMLElement>(".ctx-item")];
    expect(items.map((b) => b.textContent!.trim())).toEqual(["This computer", "devbox"]);
    items[1].click();
    await flush();
    expect(row().hidden).toBe(true);
  });

  it("opens the Space in the sandbox, and stays open with the reason when that fails", async () => {
    vi.spyOn(api, "sandboxAvailable").mockResolvedValue(true);
    const create = vi
      .spyOn(api, "sandboxCreate")
      .mockRejectedValueOnce("no space left")
      .mockResolvedValue({ machine: "box-test", folder: "/data/test" });
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test", onSubmit });
    await flush();
    check().checked = true;
    openBtn().click();
    await flush();
    expect(document.querySelector(".space-foot-msg")!.textContent).toContain("no space left");
    expect(onSubmit).not.toHaveBeenCalled();
    openBtn().click();
    await flush();
    expect(create).toHaveBeenCalledTimes(2);
    expect(onSubmit).toHaveBeenCalledWith("test", "box-test", "/data/test", true);
    expect(document.querySelector(".space-modal")).toBeNull();
  });

  it("without the switch it opens the folder itself", async () => {
    vi.spyOn(api, "sandboxAvailable").mockResolvedValue(true);
    const create = vi.spyOn(api, "sandboxCreate");
    const onSubmit = vi.fn();
    openSpaceModal({ homeDir: "/home/test", onSubmit });
    await flush();
    openBtn().click();
    await flush();
    expect(create).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledWith("test", null, "/home/test");
  });
});
