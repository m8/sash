import { describe, expect, it } from "vitest";
import { getPanePlugin, registerPane, subscribePanes, unregisterPane } from "../panes/registry";
import { pdfExtension } from "../extensions/builtins/pdf";
import type { ExtensionContext } from "../extensions/sdk";

describe("PDF viewer extension", () => {
  it("adds the pdf pane when switched on and removes it when switched off", () => {
    expect(getPanePlugin("pdf")).toBeUndefined();
    const off = pdfExtension.activate({} as ExtensionContext);
    expect(getPanePlugin("pdf")?.label).toBe("PDF Viewer");
    expect(typeof off).toBe("function");
    (off as () => void)();
    expect(getPanePlugin("pdf")).toBeUndefined();
  });

  it("is on unless the user switches it off", () => {
    expect(pdfExtension.defaultEnabled).toBe(true);
  });

  it("open tabs hear when a pane type appears or disappears, not when it is replaced", () => {
    let calls = 0;
    const off = subscribePanes(() => calls++);
    const plugin = { type: "x-test", label: "X", mount: () => ({ dispose: () => {} }) };
    registerPane(plugin);
    registerPane({ ...plugin }); // the loaded viewer replaces its placeholder
    expect(calls).toBe(1);
    unregisterPane("x-test");
    unregisterPane("x-test");
    expect(calls).toBe(2);
    off();
  });
});
