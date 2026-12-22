import { afterEach, describe, expect, it, vi } from "vitest";
import { logger } from "../log";
import { openDone, openStarted, openStep } from "../open_timer";

describe("time to open a file", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("logs a slow open with its steps, and nothing for a fast one or an older click", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => (fn(), 1));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    openStarted("/a/fast.ts");
    now = 120;
    openDone("/a/fast.ts");
    openStarted("/a/old.ts");
    openStarted("/a/slow.pdf");
    now += 200;
    openStep("/a/slow.pdf", "read");
    now += 700;
    openDone("/a/old.ts");
    openDone("/a/slow.pdf");
    openDone("/a/slow.pdf");
    expect(warn.mock.calls.map((c) => c[1])).toEqual(["Slow to open a file (pdf): read 200, visible 900"]);
  });
});
