import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => ({})) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { tailscaleExtension, tailscaleLoginOn } from "../extensions/builtins/tailscale";
import { extensions } from "../extensions/sdk";
import { store } from "../store";

describe("Tailscale login extension", () => {
  it("is on by default, and switching it off forgets the login links", () => {
    extensions.register(tailscaleExtension, "built-in");
    expect(tailscaleLoginOn()).toBe(true);
    store.setMachineAuthUrl("devbox", "https://login.tailscale.com/a/test");
    extensions.setEnabled("tailscale", false);
    expect(tailscaleLoginOn()).toBe(false);
    expect(store.state.machineAuthUrls.devbox).toBeUndefined();
    extensions.setEnabled("tailscale", true);
    expect(tailscaleLoginOn()).toBe(true);
  });
});
