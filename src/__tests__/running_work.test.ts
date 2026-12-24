import { expect, it } from "vitest";
import type { HcTerminal } from "../api";
import { listWork, runningWork } from "../ui/running_work";

const t = (address: string, name?: string, more: Partial<HcTerminal> = {}): HcTerminal => ({ address, state: "live", foreground: name ? { name } : undefined, ...more });

// Regression: closing a pane stopped a program that had just been started in its shell.
it("names the programs and started agents that keep a shell alive, and nothing for an idle shell", () => {
  const all = [t("t1", "make"), t("t2", "-zsh"), t("t3"), t("t4", "claude", { parent: "t2", agent: "claude" }), t("t5", "vim"), t("t6", "ssh", { state: "exited" })];
  expect(runningWork(["t1", "t6"], all)).toEqual(["make"]);
  expect(runningWork(["t2"], all)).toEqual(["claude (started from here)"]);
  expect(runningWork(["t3"], all)).toEqual([]);
  expect(listWork(["make"])).toBe("make");
  expect(listWork(["make", "ssh", "vim"])).toBe("make, ssh and vim");
  expect(listWork(["a", "b", "c", "d"])).toBe("a, b and 2 more");
});
