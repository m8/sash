import { expect, it } from "vitest";
import { pasteSafe } from "../panes/paste_safe";
import type { HcTerminal } from "../api";
import { listWork, startedFrom } from "../ui/running_work";

const t = (address: string, name?: string, more: Partial<HcTerminal> = {}): HcTerminal => ({ address, state: "live", foreground: name ? { name } : undefined, ...more });

it("names the agents that were started from a terminal", () => {
  const all = [t("t2", "-zsh"), t("t4", "claude", { parent: "t2", agent: "claude" }), t("t6", "ssh", { state: "exited", parent: "t2" })];
  expect(startedFrom("t2", all)).toEqual(["claude (started from here)"]);
  expect(startedFrom("t4", all)).toEqual([]);
  expect(listWork(["make"])).toBe("make");
  expect(listWork(["make", "ssh", "vim"])).toBe("make, ssh and vim");
  expect(listWork(["a", "b", "c", "d"])).toBe("a, b and 2 more");
});

// Regression: a copied text could end the paste early, and the rest ran as a command.
it("removes control characters from pasted text, but keeps lines and tabs", () => {
  expect(pasteSafe("a\x1b[201~\nrm x\r\n\tb\x9b201~é")).toBe("a[201~\nrm x\r\n\tb201~é");
});
