import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import conf from "../../src-tauri/tauri.conf.json";
import { api } from "../api";
import { settings } from "../settings";
import { toggleSettingsModal } from "../ui/settings_modal";
import { availableUpdate, checkForUpdate, dailyUpdateCheck, isNewer, updateCommand, updateState } from "../updates";

// The build under test has version 0.0.0.
const answer = (status: number, body: unknown = {}) =>
  vi.fn(async (_url: string) => ({ status, ok: status === 200, json: async () => body }));
const flush = () => new Promise((r) => setTimeout(r, 0));
const rowOf = (label: string) =>
  [...document.querySelectorAll<HTMLElement>(".set-row")].find((r) => r.querySelector(".set-label")?.textContent === label);

describe("update check", () => {
  beforeEach(() => localStorage.removeItem("sash.updates.v1"));
  afterEach(() => {
    vi.unstubAllGlobals();
    settings.update({ checkUpdates: true });
  });

  it("compares versions as numbers", () => {
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("1.0.0", "1.0.0")).toBe(false);
    expect(isNewer("0.9.9", "0.10.0")).toBe(false);
  });

  it("asks once a day and names a release once", async () => {
    const fetch = answer(200, { tag_name: "v0.2.0" });
    vi.stubGlobal("fetch", fetch);
    const tell = vi.fn();
    await dailyUpdateCheck(tell);
    await dailyUpdateCheck(tell);
    expect(fetch).toHaveBeenCalledTimes(1);
    // The app may only talk to the address that the content security policy names.
    expect(conf.app.security.csp).toContain(` ${fetch.mock.calls[0][0]};`);
    localStorage.setItem("sash.updates.v1", JSON.stringify({ ...updateState(), checkedAt: 1 }));
    await dailyUpdateCheck(tell);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(tell.mock.calls).toEqual([["0.2.0"]]);
  });

  it("does not ask when the switch is off", async () => {
    const fetch = answer(200, { tag_name: "v0.2.0" });
    vi.stubGlobal("fetch", fetch);
    settings.update({ checkUpdates: false });
    await dailyUpdateCheck(vi.fn());
    expect(fetch).not.toHaveBeenCalled();
  });

  it("no release is an answer; an error or a strange version keeps the last state", async () => {
    vi.stubGlobal("fetch", answer(404));
    await checkForUpdate();
    expect(availableUpdate()).toBeNull();
    expect(updateState().checkedAt).toBeGreaterThan(0);
    vi.stubGlobal("fetch", answer(200, { tag_name: "v0.2.0" }));
    await checkForUpdate();
    for (const bad of [answer(500), answer(200, { tag_name: "1; rm -rf /" })]) {
      vi.stubGlobal("fetch", bad);
      await expect(checkForUpdate()).rejects.toThrow();
      expect(availableUpdate()).toBe("0.2.0");
    }
  });

  it("the command fits how Sash was installed", () => {
    expect(updateCommand("/usr/bin/sash")).toContain("sudo apt install /tmp/sash.deb");
    expect(updateCommand("/home/dev/it's/sash/src-tauri/target/release/sash")).toBe(
      `cd '/home/dev/it'\\''s/sash' && git pull && ./install.sh`,
    );
  });

  it("an AppImage is replaced only after the whole download", () => {
    const url = "https://github.com/m8/sash/releases/latest/download/sash_x86_64.AppImage";
    expect(updateCommand("/home/dev/it's/Sash.AppImage")).toBe(
      `wget -O '/home/dev/it'\\''s/Sash.AppImage'.new ${url} && chmod +x '/home/dev/it'\\''s/Sash.AppImage'.new && ` +
        `mv '/home/dev/it'\\''s/Sash.AppImage'.new '/home/dev/it'\\''s/Sash.AppImage'`,
    );
  });

  it("the Sash page shows the version, checks on demand and copies the command", async () => {
    vi.spyOn(api, "sashExePath").mockResolvedValue("/usr/bin/sash");
    const copy = vi.spyOn(api, "clipboardWrite").mockResolvedValue();
    vi.stubGlobal("fetch", answer(200, { tag_name: "v0.2.0" }));
    toggleSettingsModal("sash");
    await flush();
    expect(rowOf("Sash 0.0.0")).toBeTruthy();
    rowOf("Updates")!.querySelector("button")!.click();
    await flush();
    const row = rowOf("Sash 0.2.0 is available")!;
    [...row.querySelectorAll("button")].find((b) => b.textContent === "Copy command")!.click();
    expect(copy).toHaveBeenCalledWith(updateCommand("/usr/bin/sash"));
    toggleSettingsModal();
  });
});
