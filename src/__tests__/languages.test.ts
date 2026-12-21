import { describe, expect, it, vi } from "vitest";

const disposeConfigSpy = vi.fn();
const disposeTokensSpy = vi.fn();
const registerSpy = vi.fn();
const setConfigSpy = vi.fn((..._args: unknown[]) => ({ dispose: disposeConfigSpy }));
const setTokensSpy = vi.fn((..._args: unknown[]) => ({ dispose: disposeTokensSpy }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => ({})),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("monaco-editor", () => ({
  languages: {
    register: (...args: unknown[]) => registerSpy(...args),
    setLanguageConfiguration: (...args: unknown[]) => setConfigSpy(...args),
    setMonarchTokensProvider: (...args: unknown[]) => setTokensSpy(...args),
  },
}));

import { registerExtraLanguages } from "../panes/language_grammars";
import {
  bindMonacoLanguages,
  getExtensionThemeRules,
  langForPath,
  languageLabel,
  subscribeLanguages,
} from "../panes/languages";

describe("Extra languages", () => {
  it("adds the grammars before Monaco loads, binds them lazily, and removes them cleanly", () => {
    // Core only maps built-in Monaco languages
    expect(langForPath("/work/src/main.cpp")).toBe("cpp");
    expect(langForPath("/work/src/lib.rs")).toBe("rust");
    expect(langForPath("/work/Dockerfile")).toBe("dockerfile");
    expect(langForPath("/work/rtl/alu.sv")).toBe("systemverilog");
    expect(langForPath("/work/kernels/gemm.cu")).toBe("plaintext");
    expect(langForPath("/work/CMakeLists.txt")).toBe("plaintext");

    const onLangChange = vi.fn();
    const unsub = subscribeLanguages(onLangChange);

    // Add the grammars BEFORE Monaco loads (zero Monaco calls yet!)
    let remove = registerExtraLanguages();
    expect(registerSpy).not.toHaveBeenCalled();

    // Once Monaco lazily loads, bindMonacoLanguages attaches all active extensions
    bindMonacoLanguages({
      languages: {
        register: (...args: unknown[]) => registerSpy(...args),
        setLanguageConfiguration: (...args: unknown[]) => setConfigSpy(...args),
        setMonarchTokensProvider: (...args: unknown[]) => setTokensSpy(...args),
      },
    } as unknown as typeof import("monaco-editor"));
    expect(registerSpy).toHaveBeenCalled();

    expect(langForPath("/work/kernels/gemm.cu")).toBe("cuda");
    expect(langForPath("/work/include/warp_ops.cuh")).toBe("cuda");
    expect(langForPath("/work/out/kernel.ptx")).toBe("asm");
    expect(langForPath("/work/CMakeLists.txt")).toBe("cmake");
    expect(langForPath("/work/cmake/FindCUDA.cmake")).toBe("cmake");
    expect(langForPath("/work/Makefile")).toBe("makefile");
    expect(langForPath("/work/Cargo.toml")).toBe("toml");
    expect(langForPath("/work/Cargo.lock")).toBe("toml");
    expect(langForPath("/work/paper/main.tex")).toBe("latex");
    expect(langForPath("/work/build.zig")).toBe("zig");
    expect(langForPath("/work/flake.nix")).toBe("nix");
    expect(langForPath("/work/fix.patch")).toBe("diff");
    expect(languageLabel("cuda")).toBe("CUDA");
    expect(getExtensionThemeRules().some((r) => r.token === "cuda.qualifier")).toBe(true);
    expect(onLangChange).toHaveBeenCalled();

    // Remove them -> Monaco providers disposed, theme rules removed, .cu reverts to plaintext
    const prevDisposed = disposeTokensSpy.mock.calls.length;
    remove();
    expect(disposeTokensSpy.mock.calls.length).toBeGreaterThan(prevDisposed);
    expect(langForPath("/work/kernels/gemm.cu")).toBe("plaintext");
    expect(getExtensionThemeRules().some((r) => r.token === "cuda.qualifier")).toBe(false);

    // Add them again cleanly
    remove = registerExtraLanguages();
    expect(langForPath("/work/kernels/gemm.cu")).toBe("cuda");

    // Clean up for isolation
    remove();
    unsub();
  });
});
