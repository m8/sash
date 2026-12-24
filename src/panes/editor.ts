import { monaco } from "./monaco_slim";
import { smoothDragSelect } from "./drag_select";
import { openDone, openStep } from "../open_timer";
import { coalesceWheel } from "./wheel_coalesce";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import { api } from "../api";
import { registerPane, type PaneContext, type PaneInstance, type PluginPaneInput } from "./registry";
import {
  bindMonacoLanguages,
  getExtensionThemeRules,
  langForPath,
  subscribeLanguages,
} from "./languages";
import { uiIcon } from "../ui/icons";
import { guardUnsaved } from "../ui/unsaved_guard";
import { completionOptions, installCompletions, setCompletionFile } from "./completions";
import { autoSave, inTurn, keepBom, mixedLineEnds, onSaveKey, saveChecked } from "./file_save";
import { syncWithDisk, updateModelText } from "./disk_sync";
import { attachChangeBars } from "./change_bars";
import { prefetchText, takeText } from "./text_prefetch";
import { markTab, trackDoc } from "./unsaved";
import { errorText, fileErrorText } from "../ui/error_text";
import { REPO_CHANGED } from "../store";
import { attachEditorAddons } from "./editor_addons";
import { THEME } from "../theme";
import { settings } from "../settings";
import { h } from "../ui/dom";
import { confirmDialog, promptDialog, showToast } from "../ui/dialogs";

export { langForPath };

/** VS Code's dark token colors that grammars use, and the same tokens in its light theme. */
const LIGHT_TOKENS: Record<string, string> = { c586c0: "af00db", "4ec9b0": "267f99", dcdcaa: "795e26" };

let monacoReady = false;

export function syncMonacoTheme() {
  monaco.editor.defineTheme("workbench", {
    base: THEME.light ? "vs" : "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword.directive", foreground: THEME.light ? "af00db" : "c586c0" },
      { token: "variable", foreground: THEME.light ? "001080" : "9cdcfe" },
      ...getExtensionThemeRules().map((r) => (THEME.light && r.foreground ? { ...r, foreground: LIGHT_TOKENS[r.foreground] ?? r.foreground } : r)),
    ],
    colors: {
      "editor.background": THEME.surface,
      "editorGutter.background": THEME.surface,
      "editorLineNumber.foreground": THEME.dim,
      "editorLineNumber.activeForeground": THEME.fg,
      "editor.selectionBackground": THEME.selection,
      "editor.lineHighlightBackground": THEME.lineHighlight,
      "diffEditor.insertedTextBackground": THEME.light ? "#aceebb66" : "#1c332688",
      "diffEditor.removedTextBackground": THEME.light ? "#ffcecb66" : "#381c2088",
    },
  });
  monaco.editor.setTheme("workbench");
}

export function ensureMonaco() {
  if (monacoReady) return;
  monacoReady = true;
  (self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
    getWorker() {
      return new EditorWorker();
    },
  };
  bindMonacoLanguages(monaco as unknown as typeof import("monaco-editor"));
  installCompletions(monaco);
  syncMonacoTheme();
  settings.subscribe(() => syncMonacoTheme());
  subscribeLanguages(() => syncMonacoTheme());
}

/** Builds, draws and drops one invisible editor: the first one takes several times longer than the rest. */
export function warmEditor() {
  ensureMonaco();
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:600px;height:400px;visibility:hidden;pointer-events:none;z-index:-1";
  document.body.appendChild(host);
  const model = monaco.editor.createModel("const a = 1;\n".repeat(30), "typescript");
  const s = settings.value;
  const editor = monaco.editor.create(host, {
    model,
    theme: "workbench",
    fontFamily: s.monoFont,
    fontSize: s.fontSize,
    fontWeight: s.fontWeight,
    fontLigatures: s.fontLigatures,
    lineHeight: 20,
    minimap: { enabled: false },
    readOnly: true,
  });
  window.setTimeout(() => {
    editor.dispose();
    model.dispose();
    host.remove();
  }, 100);
}

export function registerEditorPane() {
  ensureMonaco();

  registerPane({
    type: "editor",
    label: "Editor",
    mount(container: HTMLElement, pane: PluginPaneInput, _ctx: PaneContext): PaneInstance {
      const path = String(pane.props.path ?? "");
      const machine = (pane.props.machine as string | null) ?? null;
      const initialLine = Number(pane.props.line ?? 0);
      openStep(path, "start");
      prefetchText(path, machine); // read while the editor is being built

      const wrap = h("div", "editor-pane");

      // The tab shows the name, the path and unsaved text. This row appears only with a message.
      const bar = h("div", "editor-toolbar", { hidden: true });

      const status = h("span", "editor-status");

      const spacer = document.createElement("div");
      spacer.style.flex = "1";

      const saveBtn = h("button", "icon-btn", { textContent: "Save", title: "Save (Ctrl+S)", hidden: true });

      const langId = langForPath(path);

      const reloadBtn = h("button", "icon-btn", { innerHTML: uiIcon("refresh", 14), title: "Reload from disk" });

      bar.append(status, spacer, saveBtn, reloadBtn);

      const host = h("div", "editor-host");

      wrap.append(bar, host);
      container.appendChild(wrap);

      const s0 = settings.value;
      const isDocFile = path.endsWith(".tex") || path.endsWith(".md");
      const model = monaco.editor.createModel("", langId);
      const editor = monaco.editor.create(host, {
        model,
        theme: "workbench",
        fontFamily: s0.monoFont,
        fontSize: s0.fontSize,
        fontWeight: s0.fontWeight,
        fontLigatures: s0.fontLigatures,
        lineHeight: 20,
        minimap: { enabled: false },
        glyphMargin: false, // Sash has no breakpoints: an empty column before the numbers
        lineNumbersMinChars: 3, // grows with the file
        lineDecorationsWidth: 4, // the change bar; Monaco adds 16 px for the fold arrows
        // Off, as in VS Code: on a wheel Monaco would animate each step for 125 ms, and the text trails the hand.
        smoothScrolling: false,
        scrollBeyondLastLine: false,
        dragAndDrop: false, // Sash does not load Monaco's drag and drop: a drag inside a selection would do nothing
        automaticLayout: false,
        readOnly: true, // until the file is loaded: text typed over a failed load would replace the file
        renderWhitespace: "none",
        wordWrap: isDocFile && s0.wordWrapDocs ? "on" : "off",
        tabSize: s0.tabSize,
        padding: { top: 2, bottom: 12 },
        ...completionOptions(langId),
      });
      setCompletionFile(model, path, machine);

      const stopWheel = coalesceWheel(editor);
      const stopDrag = smoothDragSelect(editor);
      const unsubSettings = settings.subscribe((s) => {
        editor.updateOptions({
          fontFamily: s.monoFont,
          fontSize: s.fontSize,
          fontWeight: s.fontWeight,
          fontLigatures: s.fontLigatures,
          wordWrap: isDocFile && s.wordWrapDocs ? "on" : "off",
          tabSize: s.tabSize,
        });
      });

      let savedText = "";
      /** Exact file content at load or save time (Monaco may unify line endings in savedText). */
      let diskText = "";
      let loaded = false;
      /** True while a load sets the text, which must not count as an edit (an edit pins a preview tab). */
      let filling = false;
      let dirty = false;
      /** The file was deleted: the text here is the last copy, so it counts as unsaved. */
      let gone = false;
      let saving = false;
      let loading = false;
      let loadFailed = false;
      let disposed = false;

      const updateDirty = () => {
        if (filling) return;
        const was = dirty;
        dirty = gone || model.getValue() !== savedText;
        if (dirty !== was) markTab(pane.id, dirty);
        if (dirty) _ctx.pinSelf?.();
        saveBtn.disabled = saving;
        saveBtn.hidden = !dirty;
      };

      const say = (text: string, color = "", tip = "") => {
        status.textContent = text;
        status.title = tip;
        status.style.color = color;
        bar.hidden = !text;
      };

      const loadFile = async () => {
        if (loading) return; // a second answer would replace what was typed after the first
        loading = true;
        // Only for a slow read, so that the text does not jump. A retry keeps the reason until it works.
        const slow = loadFailed ? 0 : window.setTimeout(() => !disposed && say("Loading…"), 400);
        editor.updateOptions({ readOnly: true });
        try {
          const text = await (loaded ? api.fileReadText(path, machine) : takeText(path, machine));
          if (disposed) return;
          openStep(path, "read");
          diskText = text;
          gone = false;
          filling = true;
          model.setValue(text);
          filling = false;
          openDone(path);
          savedText = model.getValue();
          loaded = true;
          say("");
          loadFailed = false;
          updateDirty();
          if (initialLine > 0) {
            editor.revealLineInCenter(initialLine);
            editor.setPosition({ lineNumber: initialLine, column: 1 });
          }
        } catch (err) {
          if (!disposed) {
            loadFailed = true;
            say(fileErrorText(err), "var(--red)", errorText(err));
          }
        } finally {
          window.clearTimeout(slow);
          loading = false;
          if (!disposed) editor.updateOptions({ readOnly: !loaded });
        }
      };

      const disk = syncWithDisk({
        path,
        machine,
        base: () => (loaded && !loading && !saving ? diskText : null),
        isDirty: () => dirty,
        apply: (text) => {
          filling = true;
          updateModelText(model, text);
          filling = false;
          diskText = text;
          savedText = model.getValue();
          updateDirty();
        },
        conflict: (on) => {
          say(on ? "Changed on disk. Your unsaved text is kept; saving will ask first." : "", "var(--yellow)");
        },
        missing: (on) => {
          gone = on;
          updateDirty();
          say(on ? "Deleted on disk. The text here is kept; Ctrl+S writes the file again." : "", "var(--yellow)");
        },
        retry: () => {
          if (machine && loadFailed && !loading) void loadFile();
        },
      });

      const doSave = inTurn(async (quiet) => {
        if (!dirty) return true;
        if (!loaded || saving || disposed) return false;
        saving = true;
        updateDirty();
        try {
          const shownText = model.getValue();
          const text = keepBom(diskText, shownText);
          if (quiet && mixedLineEnds(diskText)) {
            say("Not saved: this file has several kinds of line ends. Ctrl+S saves it with one kind.", "var(--yellow)");
            return false;
          }
          if (!(await saveChecked(path, machine, diskText, text, quiet))) return false;
          if (disposed) return true;
          savedText = shownText;
          diskText = text;
          gone = false;
          bars.refresh();
          say("");
          return true;
        } catch (err) {
          if (!disposed) {
            say(`Not saved: ${fileErrorText(err)}`, "var(--red)", errorText(err));
          }
          return false;
        } finally {
          saving = false;
          if (!disposed) updateDirty();
        }
      });
      const auto = autoSave(wrap, () => dirty, doSave);

      const unsubLangs = subscribeLanguages(() => {
        if (disposed) return;
        const nextLang = langForPath(path);
        if (model.getLanguageId() !== nextLang) {
          monaco.editor.setModelLanguage(model, nextLang);
          editor.updateOptions(completionOptions(nextLang));
        }
      });

      const changeDisp = model.onDidChangeContent(() => {
        updateDirty();
        auto.changed();
      });
      const bars = attachChangeBars(editor, model, path, machine);
      let shown = true;
      const onRepoChanged = () => {
        if (shown) bars.refresh();
      };
      window.addEventListener(REPO_CHANGED, onRepoChanged);

      /** Commits only the change under the selection (or the cursor line), and pushes it. */
      const commitSelection = async (push: boolean) => {
        const sel = editor.getSelection();
        if (!sel || !loaded) return;
        const from = sel.startLineNumber;
        // A selection that ends at the start of a line does not include that line.
        const to = Math.max(from, sel.endColumn === 1 && sel.endLineNumber > from ? sel.endLineNumber - 1 : sel.endLineNumber);
        const cut = path.lastIndexOf("/");
        const name = path.slice(cut + 1);
        const message = await promptDialog({
          title: push ? "Commit and push this change" : "Commit this change",
          label: `${name}, ${from === to ? `line ${from}` : `lines ${from} to ${to}`}${machine ? ` on ${machine}` : ""}. Other changes stay uncommitted.`,
          placeholder: "Commit message",
          confirmLabel: push ? "Commit and push" : "Commit",
        });
        if (!message?.trim() || disposed) return;
        if (!(await doSave())) return;
        try {
          showToast(await api.repoCommitLines(path.slice(0, cut) || "/", name, from, to, message.trim(), push, machine));
        } catch (err) {
          const text = String(err);
          const dir = path.slice(0, cut) || "/";
          // The commit exists; only the branch is unknown to the remote. Creating it there is a choice.
          if (
            text.includes("has no upstream branch") &&
            (await confirmDialog({
              title: "Push as a new branch?",
              message: text,
              detail: "This creates the branch on the remote and pushes all its commits.",
              confirmLabel: "Push new branch",
            }))
          ) {
            await api.repoSync(dir, "push-new", machine).then(
              () => showToast("Pushed as a new branch"),
              (e) => showToast(String(e), "error"),
            );
          } else showToast(text, "error");
        }
        bars.refresh();
      };
      const actions = [
        editor.addAction?.({ id: "sash.reload", label: "Reload from Disk", contextMenuGroupId: "9_sash", contextMenuOrder: 3, run: () => reload() }),
        editor.addAction?.({
          id: "sash.commitPushLines",
          label: "Commit and Push This Change…",
          contextMenuGroupId: "9_sash",
          contextMenuOrder: 1,
          run: () => void commitSelection(true),
        }),
        editor.addAction?.({
          id: "sash.commitLines",
          label: "Commit This Change…",
          contextMenuGroupId: "9_sash",
          contextMenuOrder: 2,
          run: () => void commitSelection(false),
        }),
      ];
      const removeSaveKey = onSaveKey(wrap, () => void doSave());
      saveBtn.onclick = () => doSave();
      const reload = () => void guardUnsaved([pane.id], () => void loadFile());
      reloadBtn.onclick = reload;
      const untrack = trackDoc(pane.id, { title: path.split("/").pop() || path, isDirty: () => dirty, save: doSave });
      const detachAddons = attachEditorAddons({ editor, el: wrap, save: doSave, close: () => _ctx.closeSelf() });

      let layoutTimer: number | null = null;
      const ro = new ResizeObserver(() => {
        if (disposed || document.body.classList.contains("is-resizing")) return;
        if (layoutTimer) window.clearTimeout(layoutTimer);
        layoutTimer = window.setTimeout(() => {
          if (!disposed && !document.body.classList.contains("is-resizing")) editor.layout();
        }, 40);
      });
      ro.observe(host);

      loadFile();
      openStep(path, "editor");

      return {
        focus: () => editor.focus(),
        resize: () => editor.layout(),
        setVisible: (visible: boolean) => {
          disk.setVisible(visible);
          if (visible) bars.refresh(); // a commit may have happened meanwhile
          shown = visible;
        },
        revealLine: (line: number) => {
          if (disposed || line <= 0) return;
          editor.revealLineInCenter(line);
          editor.setPosition({ lineNumber: line, column: 1 });
          editor.focus();
        },
        dispose: () => {
          disposed = true;
          disk.dispose();
          window.removeEventListener(REPO_CHANGED, onRepoChanged);
          bars.dispose();
          actions.forEach((a) => a?.dispose());
          untrack();
          removeSaveKey();
          auto.dispose();
          detachAddons();
          unsubSettings();
          stopWheel();
          stopDrag();
          unsubLangs();
          if (layoutTimer) window.clearTimeout(layoutTimer);
          ro.disconnect();
          changeDisp.dispose();
          editor.dispose();
          model.dispose();
        },
      };
    },
  });
}
