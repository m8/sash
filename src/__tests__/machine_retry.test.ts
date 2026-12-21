import { describe, expect, it } from "vitest";
import { MachineRetry, RETRY_GAP_MS } from "../ui/machine_retry";

const m = (state: string) => [{ name: "box", state }];

describe("MachineRetry", () => {
  it("probes an unreachable machine again after the first probe failed", () => {
    const r = new MachineRetry();
    expect(r.due(m("unreachable"), 0)).toEqual(["box"]);
    r.result("box", { status: "unreachable", detail: "Connection timed out" });
    expect(r.due(m("unreachable"), RETRY_GAP_MS - 1)).toEqual([]);
    expect(r.waiting()).toBe(true);
    expect(r.due(m("unreachable"), RETRY_GAP_MS)).toEqual(["box"]);
  });

  it("stops when the machine needs the user, and starts again after it was online", () => {
    for (const res of [
      { status: "auth_required" as const },
      { status: "unreachable" as const, detail: "box: Permission denied (publickey)." },
    ]) {
      const r = new MachineRetry();
      r.due(m("unreachable"), 0);
      r.result("box", res);
      expect(r.waiting()).toBe(false);
      expect(r.due(m("unreachable"), 10 * RETRY_GAP_MS)).toEqual([]);
      expect(r.due(m("connected"), 11 * RETRY_GAP_MS)).toEqual([]);
      expect(r.due(m("unreachable"), 12 * RETRY_GAP_MS)).toEqual(["box"]);
    }
  });

  it("forgets removed machines and leaves connecting ones alone", () => {
    const r = new MachineRetry();
    expect(r.due(m("connecting"), 0)).toEqual([]);
    r.due(m("unreachable"), 0);
    r.due([], 1);
    expect(r.waiting()).toBe(false);
  });
});
