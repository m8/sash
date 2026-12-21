import type * as Monaco from "monaco-editor";

export interface ExtensionLanguageSpec {
  id: string;
  label: string;
  extensions?: string[]; // e.g. [".cu", ".cuh"]
  filenames?: string[]; // e.g. ["CMakeLists.txt", "Makefile"]
  configuration?: Monaco.languages.LanguageConfiguration;
  grammar?: Monaco.languages.IMonarchLanguage;
  themeRules?: Monaco.editor.ITokenThemeRule[];
}

interface RegisteredLangEntry {
  spec: ExtensionLanguageSpec;
  disposables: Monaco.IDisposable[];
}

// Core mappings only for grammars bundled in Sash's slim Monaco build.
const BUILTIN_LABELS: Record<string, string> = {
  cpp: "C++",
  c: "C",
  rust: "Rust",
  python: "Python",
  typescript: "TypeScript",
  javascript: "JavaScript",
  go: "Go",
  shell: "Shell",
  json: "JSON",
  yaml: "YAML",
  ini: "INI",
  markdown: "Markdown",
  dockerfile: "Dockerfile",
  protobuf: "Protobuf",
  systemverilog: "SystemVerilog",
  wgsl: "WGSL",
  lua: "Lua",
  sql: "SQL",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  html: "HTML",
  xml: "XML",
  plaintext: "Plain Text",
};

const BUILTIN_EXT_MAP: Record<string, string> = {
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  ipp: "cpp",
  tpp: "cpp",
  inl: "cpp",
  rs: "rust",
  go: "go",
  py: "python",
  pyi: "python",
  pyw: "python",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  json: "json",
  jsonc: "json",
  jsonl: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  dockerfile: "dockerfile",
  proto: "protobuf",
  sv: "systemverilog",
  svh: "systemverilog",
  v: "systemverilog",
  vh: "systemverilog",
  wgsl: "wgsl",
  lua: "lua",
  sql: "sql",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  plist: "xml",
};

const extLangs = new Map<string, RegisteredLangEntry>();
const registeredMonacoIds = new Set<string>();
const listeners = new Set<() => void>();
let boundMonaco: typeof Monaco | null = null;

function emitLanguagesChanged() {
  for (const fn of listeners) fn();
}

function attachToMonaco(monaco: typeof Monaco, entry: RegisteredLangEntry) {
  const { spec } = entry;
  if (!registeredMonacoIds.has(spec.id)) {
    monaco.languages.register({
      id: spec.id,
      extensions: spec.extensions,
      filenames: spec.filenames,
      aliases: [spec.label, spec.id],
    });
    registeredMonacoIds.add(spec.id);
  }
  if (spec.configuration) {
    entry.disposables.push(monaco.languages.setLanguageConfiguration(spec.id, spec.configuration));
  }
  if (spec.grammar) {
    entry.disposables.push(monaco.languages.setMonarchTokensProvider(spec.id, spec.grammar));
  }
}

/**
 * Called lazily once Monaco loads so startup has ZERO runtime dependency on monaco-editor.
 */
export function bindMonacoLanguages(monaco: typeof Monaco) {
  if (boundMonaco === monaco) return;
  boundMonaco = monaco;
  for (const entry of extLangs.values()) {
    for (const d of entry.disposables) {
      try {
        d.dispose();
      } catch {}
    }
    entry.disposables = [];
    attachToMonaco(monaco, entry);
  }
}

export function subscribeLanguages(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getExtensionThemeRules(): Monaco.editor.ITokenThemeRule[] {
  const rules: Monaco.editor.ITokenThemeRule[] = [];
  for (const entry of extLangs.values()) {
    if (entry.spec.themeRules) rules.push(...entry.spec.themeRules);
  }
  return rules;
}

export function registerExtensionLanguage(spec: ExtensionLanguageSpec): () => void {
  const existing = extLangs.get(spec.id);
  if (existing) {
    for (const d of existing.disposables) {
      try {
        d.dispose();
      } catch {}
    }
  }

  const entry: RegisteredLangEntry = { spec, disposables: [] };
  if (boundMonaco) {
    attachToMonaco(boundMonaco, entry);
  }

  extLangs.set(spec.id, entry);
  emitLanguagesChanged();

  return () => {
    if (extLangs.get(spec.id) !== entry) return;
    for (const d of entry.disposables) {
      try {
        d.dispose();
      } catch {}
    }
    extLangs.delete(spec.id);
    emitLanguagesChanged();
  };
}

export function languageLabel(langId: string): string {
  const ext = extLangs.get(langId);
  if (ext) return ext.spec.label;
  return BUILTIN_LABELS[langId] ?? langId.toUpperCase();
}

export function langForPath(path: string): string {
  const clean = path.replace(/\/+$/, "");
  const base = (clean.slice(clean.lastIndexOf("/") + 1) || clean).toLowerCase();
  const dot = base.lastIndexOf(".");
  const ext = dot > 0 ? base.slice(dot + 1) : "";
  const dotExt = ext ? `.${ext}` : "";

  // 1. Extension-provided languages take priority over core fallbacks
  for (const { spec } of extLangs.values()) {
    if (spec.filenames?.some((f) => f.toLowerCase() === base)) {
      return spec.id;
    }
    if (dotExt && spec.extensions?.some((e) => e.toLowerCase() === dotExt)) {
      return spec.id;
    }
  }

  // 2. Built-in Monaco filename & extension fallbacks
  if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "containerfile") {
    return "dockerfile";
  }
  if (
    base === ".bashrc" ||
    base === ".bash_profile" ||
    base === ".zshrc" ||
    base === ".zprofile" ||
    base === ".profile"
  ) {
    return "shell";
  }
  if (
    base === ".gitignore" ||
    base === ".gitmodules" ||
    base === ".gitattributes" ||
    base === ".gitconfig" ||
    base === ".editorconfig" ||
    base === ".env" ||
    base.startsWith(".env.")
  ) {
    return "ini";
  }

  return BUILTIN_EXT_MAP[ext] ?? "plaintext";
}
