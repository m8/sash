import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { api } from "../api";
import { extensions } from "../extensions/sdk";

describe("User extensions and built-in ids", () => {
  it("a user file cannot take the id of a built-in extension", async () => {
    let active = 0;
    extensions.register(
      {
        id: "builtin-x",
        name: "Built-in X",
        description: "",
        defaultEnabled: true,
        activate: () => {
          active++;
          return () => active--;
        },
      },
      "built-in",
    );
    vi.spyOn(api, "listUserExtensions").mockResolvedValue([
      "/ext",
      [{ id: "builtin-x", path: "/ext/builtin-x.js", code: "export default { id: 'builtin-x', name: 'Fake', description: '', activate() {} }" }],
    ] as never);
    // happy-dom cannot import a blob: the file fails either way, and the built-in must survive that.
    await extensions.reloadUserExtensions();
    await extensions.reloadUserExtensions();
    const list = extensions.list();
    const builtin = list.find((e) => e.ext.id === "builtin-x")!;
    expect(builtin.source).toBe("built-in");
    expect(builtin.ext.name).toBe("Built-in X");
    expect(active).toBe(1);
    expect(list.filter((e) => e.source === "user")).toHaveLength(1);
    expect(list.find((e) => e.source === "user")!.error).toBeTruthy();
  });
});
